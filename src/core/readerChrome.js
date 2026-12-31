'use strict';
/**
 * 知阅 AI — 阅读页微信读书式 chrome 纯逻辑（v0.5.7，可 node 测试）
 * 面板高度、滑杆映射、进度估算、目录层级、纸张纹理、单书排版合并。
 */

/** 底部半屏面板高度：默认 44% 屏高（露出上半屏正文），上拉展开 78% */
const PANEL_RATIO = 0.44;
const PANEL_EXPANDED_RATIO = 0.78;
/** 短面板（进度/亮度/A排版）：高度自适应内容、去多余空白，上限 44% 屏高 */
const SHORT_PANELS = ['progress', 'brightness', 'aa'];
function isShortPanel(key) { return SHORT_PANELS.includes(key); }
function panelHeight(screenH, expanded) {
  const h = Math.max(0, screenH || 0);
  return Math.round(h * (expanded ? PANEL_EXPANDED_RATIO : PANEL_RATIO));
}

/** 底部 5 图标栏（图标+短文字）：目录 / 书籍 / 进度 / 亮度 / 字体 */
const READER_TABS = [
  { key: 'toc', icon: 'list-outline', label: '目录', shortLabel: '目录' },
  { key: 'book', icon: 'compass-outline', label: '书籍详情与笔记', shortLabel: '书籍' },
  { key: 'progress', icon: 'locate-outline', label: '进度', shortLabel: '进度' },
  { key: 'brightness', icon: 'sunny-outline', label: '亮度与主题', shortLabel: '亮度' },
  { key: 'aa', icon: 'text-outline', label: '排版设置', shortLabel: '字体' },
];

/** 滑杆：触点比例 -> 值（clamp + step 取整，浮点步长防 1.7500001） */
function sliderValue(ratio, min, max, step) {
  const r = Math.min(1, Math.max(0, ratio || 0));
  const raw = min + r * (max - min);
  const s = step || 1;
  const v = Math.round(raw / s) * s;
  return Math.min(max, Math.max(min, Math.round(v * 1000) / 1000));
}
function sliderRatio(value, min, max) {
  if (max <= min) return 0;
  return Math.min(1, Math.max(0, ((value == null ? min : value) - min) / (max - min)));
}

/** 剩余阅读时长估算：剩余字数 / 每分钟字数（默认 400 字/分，中文默读中位） */
function remainingMinutes(totalChars, percent, charsPerMin) {
  const remain = Math.max(0, (totalChars || 0) * (1 - Math.min(1, Math.max(0, percent || 0))));
  return Math.ceil(remain / (charsPerMin || 400));
}
function formatRemaining(totalChars, percent) {
  const m = remainingMinutes(totalChars, percent);
  if (m <= 0) return '已读完';
  if (m < 60) return '约 ' + m + ' 分钟读完';
  const h = Math.floor(m / 60);
  return '约 ' + h + ' 小时' + (m % 60 ? ' ' + (m % 60) + ' 分' : '') + '读完';
}

/**
 * 目录层级：按标题形态推断 0=卷/部 1=章 2=节/讲/小节。
 * 用于目录列表缩进展示；无法识别按章（1）处理不误缩。
 */
function tocLevel(title) {
  const t = String(title || '').trim();
  if (/^第[0-9一二三四五六七八九十百千]+[卷部篇]/.test(t)) return 0;
  if (/^(卷|部|篇)[一二三四五六七八九十0-9]/.test(t)) return 0;
  if (/^第[0-9一二三四五六七八九十百千]+[节讲]/.test(t)) return 2;
  if (/^[一二三四五六七八九十]+、/.test(t)) return 2;
  if (/^\d+\.\d+/.test(t)) return 2;
  if (/^[（(][一二三四五六七八九十0-9]+[）)]/.test(t)) return 2;
  return 1;
}

/** 纸张纹理/纯色背景预设：点选即生效（bgCustom 覆盖 + 纹理线叠加） */
const PAPER_TEXTURES = [
  { key: 'none', label: '纯色', bg: '', line: null },
  { key: 'rice', label: '米纸', bg: '#F7F3EA', line: 'rgba(160,140,100,0.10)' },
  { key: 'parchment', label: '羊皮纸', bg: '#F3E9D2', line: 'rgba(150,120,70,0.12)' },
  { key: 'green', label: '护眼纸', bg: '#DCE8D4', line: 'rgba(80,120,80,0.10)' },
  { key: 'blue', label: '浅蓝纸', bg: '#E3EAF2', line: 'rgba(90,120,160,0.10)' },
  { key: 'night', label: '夜幕', bg: '#14181A', line: 'rgba(200,220,220,0.06)' },
];
function paperTexture(key) {
  return PAPER_TEXTURES.find(t => t.key === key) || PAPER_TEXTURES[0];
}

/** 「仅应用到当前书籍」覆盖的排版键：其余设置（主题/亮度/功能开关）仍全局 */
const PER_BOOK_KEYS = [
  'fontSize', 'lineHeight', 'marginH', 'paraSpacing', 'fontFamily',
  'fontWeight', 'firstLineIndent', 'readMode', 'pageFlipStyle',
];

/** 有效设置 = 全局 + 单书覆盖（开关开且有覆盖时） */
function effectiveSettings(settings, bookId) {
  const s = settings || {};
  if (!s.readerPerBook || !bookId) return s;
  const over = (s.bookReaderSettings || {})[bookId];
  return over ? { ...s, ...over } : s;
}

/**
 * 把一次设置变更（next 为改后的有效设置全量）拆回全局存储：
 * 单书模式下排版键的变更只写入该书覆盖，其余键写全局；
 * 全局模式下排版键写全局并同步清掉该书同键覆盖（避免旧覆盖遮住新全局值）。
 * 返回新的全局 settings 对象（不改入参）。
 */
function applyReaderSettings(settings, bookId, next) {
  const s = settings || {};
  const out = { ...s };
  const over = { ...((s.bookReaderSettings || {})[bookId] || {}) };
  let overChanged = false;
  for (const k of Object.keys(next || {})) {
    if (k === 'bookReaderSettings') continue;
    const changed = JSON.stringify(next[k]) !== JSON.stringify(
      effectiveSettings(s, bookId)[k]);
    if (!changed) continue;
    if (PER_BOOK_KEYS.includes(k) && s.readerPerBook && bookId) {
      over[k] = next[k]; overChanged = true;
    } else {
      out[k] = next[k];
      if (PER_BOOK_KEYS.includes(k) && bookId && k in over) {
        delete over[k]; overChanged = true;
      }
    }
  }
  if (bookId && overChanged) {
    out.bookReaderSettings = { ...(s.bookReaderSettings || {}), [bookId]: over };
  }
  return out;
}

/** 进度滑杆比例 -> 章节索引（拖动预览用，clamp 不越界） */
function chapterAtRatio(ratio, chapterCount) {
  if (!chapterCount || chapterCount <= 0) return 0;
  const r = Math.min(1, Math.max(0, ratio || 0));
  return Math.min(chapterCount - 1, Math.round(r * (chapterCount - 1)));
}

module.exports = {
  PANEL_RATIO, PANEL_EXPANDED_RATIO, panelHeight, READER_TABS, SHORT_PANELS, isShortPanel,
  sliderValue, sliderRatio, remainingMinutes, formatRemaining,
  tocLevel, PAPER_TEXTURES, paperTexture,
  PER_BOOK_KEYS, effectiveSettings, applyReaderSettings, chapterAtRatio,
};
