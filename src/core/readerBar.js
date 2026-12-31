'use strict';
/**
 * 知阅 AI — v0.6.7 第三批纯逻辑（可 node 测试）
 * 「我的」页账号/备份状态、每日目标环；阅读栏：进度刻度与拖动预览、
 * Aa 预设、左侧亮度手势判定、翻页方式、自动翻页档位、定时关闭、
 * 目录章元信息。UI 只接线，判定全在这里。
 */

/* ---------------- Aa 排版预设（字号/行距/边距组合） ---------------- */
const AA_PRESETS = [
  { key: 'compact', label: '紧凑', fontSize: 17, lineHeight: 1.6, marginH: 18 },
  { key: 'comfort', label: '舒适', fontSize: 19, lineHeight: 1.75, marginH: 22 },
  { key: 'large', label: '大字', fontSize: 22, lineHeight: 1.9, marginH: 26 },
];
const AA_KEYS = ['fontSize', 'lineHeight', 'marginH'];

function presetValues(p) {
  return { fontSize: p.fontSize, lineHeight: p.lineHeight, marginH: p.marginH };
}
function matchesPreset(settings, p) {
  if (!settings || !p) return false;
  return AA_KEYS.every(k => Number(settings[k]) === Number(p[k]));
}
/**
 * 当前排版属于哪套预设：固定三套 key / 'mine'（用户保存的预设）/ 'custom'。
 * 固定套优先于我的预设（数值相同不重复标识）。
 */
function matchAaPreset(settings, customPreset) {
  const hit = AA_PRESETS.find(p => matchesPreset(settings, p));
  if (hit) return hit.key;
  if (customPreset && matchesPreset(settings, customPreset)) return 'mine';
  return 'custom';
}
/** 保存当前为预设：只留三键数值，非法回落舒适套数值 */
function snapshotAaPreset(settings) {
  const s = settings || {};
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  return {
    fontSize: num(s.fontSize, 19),
    lineHeight: num(s.lineHeight, 1.75),
    marginH: num(s.marginH, 22),
  };
}

/* ---------------- 翻页方式 ----------------
 * sim=仿真（条带 rotateY）/ slide=滑动（条带平移）/ none=无动画（整页
 * 直接落定）/ scroll=上下滚动（现有滚动模式）。命名与实现一一对应。 */
const FLIP_MODES = [
  { key: 'sim', label: '仿真', desc: '翻页带透视倾斜' },
  { key: 'slide', label: '滑动', desc: '整页左右平移' },
  { key: 'none', label: '无动画', desc: '整页直接切换' },
  { key: 'scroll', label: '上下滚动', desc: '连续上下滚动阅读' },
  { key: 'native', label: '原生分页（原型）', desc: '系统原生分页滚动，与滑动模式对比手感；原型暂不支持划线选区' },
];
function flipModeOf(settings) {
  const s = settings || {};
  if (s.readMode === 'scroll') return 'scroll';
  if (s.pageFlipStyle === 'sim') return 'sim';
  if (s.pageFlipStyle === 'none') return 'none';
  if (s.pageFlipStyle === 'native') return 'native';
  return 'slide';
}
function settingsForFlipMode(mode) {
  if (mode === 'scroll') return { readMode: 'scroll' };
  if (mode === 'sim') return { readMode: 'page', pageFlipStyle: 'sim' };
  if (mode === 'none') return { readMode: 'page', pageFlipStyle: 'none' };
  if (mode === 'native') return { readMode: 'page', pageFlipStyle: 'native' };
  return { readMode: 'page', pageFlipStyle: 'slide' };
}

/* ---------------- 左侧上下滑调亮度 ----------------
 * 热区 x0 ∈ (28, 56]：28 以内让给左边缘右滑返回；垂直位移须明显
 * 大于水平（防误判翻页）；选区进行中/工具栏面板打开/跟随系统/开关
 * 关闭时不接管。亮度是页内遮罩透明度，不改系统亮度（UI 如实标注）。 */
const BRIGHTNESS_ZONE = { minX: 28, maxX: 56, minDy: 24 };
function classifyBrightnessGesture(g) {
  const { x0, dx, dy, enabled, followSystem, barsOpen, selecting } = g || {};
  if (!enabled || followSystem || barsOpen || selecting) return 'none';
  if (!(x0 > BRIGHTNESS_ZONE.minX && x0 <= BRIGHTNESS_ZONE.maxX)) return 'none';
  if (Math.abs(dy || 0) < BRIGHTNESS_ZONE.minDy) return 'none';
  if (Math.abs(dy) <= Math.abs(dx || 0) * 1.5) return 'none';
  return 'brightness';
}
/** 拖动位移 -> 亮度：上滑变亮、下滑变暗，滑满 60% 屏高走完 0.3~1 全程 */
function brightnessFromDrag(startBrightness, dy, screenH) {
  const start = Math.min(1, Math.max(0.3,
    Number.isFinite(Number(startBrightness)) ? Number(startBrightness) : 1));
  const span = Math.max(200, (screenH || 700) * 0.6);
  const next = start - (dy || 0) / span * 0.7;
  return Math.round(Math.min(1, Math.max(0.3, next)) * 100) / 100;
}

/* ---------------- 自动翻页档位 ---------------- */
const AUTO_FLIP_SPEEDS = [0, 5, 10, 15, 30, 60]; // 秒/页，0=关闭
function autoFlipLabel(sec) {
  return sec ? sec + '秒/页' : '关闭';
}

/* ---------------- 定时关闭（阅读与听书共用 settings.sleepTimer） ---------------- */
const SLEEP_OPTIONS = [
  { value: 'off', label: '关闭' },
  { value: '15', label: '15分钟' },
  { value: '30', label: '30分钟' },
  { value: '60', label: '60分钟' },
];
/** 定时分钟数：off/chapter/非法 -> 0（阅读侧只认时长档） */
function sleepMinutes(mode) {
  const n = Number(mode);
  return [15, 30, 60].includes(n) ? n : 0;
}

/* ---------------- 进度条章节刻度 + 拖动预览 ---------------- */
/** 刻度比例数组：章少逐章一刻，章多均匀采样（含首尾），上限 maxTicks */
function chapterTicks(chapterCount, maxTicks) {
  const n = Math.floor(chapterCount || 0);
  if (n <= 1) return n === 1 ? [0] : [];
  const max = Math.max(2, maxTicks || 40);
  if (n <= max) return Array.from({ length: n }, (_, i) => i / (n - 1));
  const out = [];
  for (let i = 0; i < max; i++) out.push(i / (max - 1));
  return out;
}
/**
 * 拖动预览：比例 -> 目标章 + 按字数累计的全书百分比（章首位置）。
 * chapterChars 为每章字数数组；无字数时按章数比例。
 */
function chapterPreview(chapterChars, ratio) {
  const chars = Array.isArray(chapterChars) ? chapterChars : [];
  const n = chars.length;
  if (!n) return { index: 0, percent: 0 };
  const r = Math.min(1, Math.max(0, ratio || 0));
  const index = n > 1 ? Math.min(n - 1, Math.round(r * (n - 1))) : 0;
  const total = chars.reduce((a, b) => a + (b || 0), 0);
  if (!total) return { index, percent: n > 1 ? Math.round(index / (n - 1) * 100) : 0 };
  let before = 0;
  for (let i = 0; i < index; i++) before += chars[i] || 0;
  return { index, percent: Math.round(before / total * 100) };
}

/* ---------------- 目录章元信息 ---------------- */
/** 每章笔记/划线数：notes 按 chapter 计数（划线与笔记同在 notes） */
function chapterNoteCounts(notes, chapterCount) {
  const out = new Array(Math.max(0, chapterCount || 0)).fill(0);
  (notes || []).forEach(nt => {
    const c = nt && nt.chapter;
    if (Number.isInteger(c) && c >= 0 && c < out.length) out[c]++;
  });
  return out;
}
/** 章预计阅读分钟（400 字/分默读中位，与 formatRemaining 同口径） */
function chapterMinutes(chars) {
  if (!chars) return 0;
  return Math.max(1, Math.ceil(chars / 400));
}
function formatChapterMeta(chars, noteCount) {
  const parts = [];
  if (chars) {
    parts.push(chars >= 10000 ? (chars / 10000).toFixed(1) + ' 万字' : chars + ' 字');
    parts.push('约 ' + chapterMinutes(chars) + ' 分钟');
  }
  if (noteCount) parts.push('笔记划线 ' + noteCount + ' 条');
  return parts.join(' · ');
}
/** 目录行状态：current 当前 / read 已读（当前章之前）/ unread */
function tocRowState(index, chapter) {
  if (index === chapter) return 'current';
  return index < chapter ? 'read' : 'unread';
}

/* ---------------- 「我的」页：每日目标环 ---------------- */
function goalRingModel(todaySeconds, goalMin) {
  const goal = Math.max(1, Number(goalMin) || 30) * 60;
  const today = Math.max(0, todaySeconds || 0);
  const ratio = Math.min(1, today / goal);
  return {
    ratio,
    percent: Math.round(ratio * 100),
    reached: today >= goal,
    remainingMin: Math.max(0, Math.ceil((goal - today) / 60)),
  };
}

/* ---------------- 「我的」页：账号/同步/备份状态文案 ---------------- */
function formatStamp(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' +
    String(d.getHours()).padStart(2, '0') + ':' +
    String(d.getMinutes()).padStart(2, '0');
}
/**
 * 账号卡状态：全部取真实数据，无数据如实显示未登录/未同步/未备份。
 * 入参 { email, lastSyncAt, driveConnected, lastBackupAt }
 */
function mineStatusModel(input) {
  const { email, lastSyncAt, driveConnected, lastBackupAt } = input || {};
  const loggedIn = !!(email && String(email).trim());
  return {
    loggedIn,
    title: loggedIn ? String(email).trim() : '点击登录',
    avatarText: loggedIn ? String(email).trim().charAt(0).toUpperCase() : '',
    syncText: !loggedIn ? '未登录 · 数据只存本机'
      : lastSyncAt ? '上次同步 ' + formatStamp(lastSyncAt)
      : '已登录 · 尚未同步',
    backupText: lastBackupAt ? '上次备份 ' + formatStamp(lastBackupAt)
      : driveConnected ? 'Drive 已连接 · 尚未备份'
      : '尚未备份',
  };
}

module.exports = {
  AA_PRESETS, AA_KEYS, presetValues, matchesPreset, matchAaPreset, snapshotAaPreset,
  FLIP_MODES, flipModeOf, settingsForFlipMode,
  BRIGHTNESS_ZONE, classifyBrightnessGesture, brightnessFromDrag,
  AUTO_FLIP_SPEEDS, autoFlipLabel,
  SLEEP_OPTIONS, sleepMinutes,
  chapterTicks, chapterPreview,
  chapterNoteCounts, chapterMinutes, formatChapterMeta, tocRowState,
  goalRingModel, formatStamp, mineStatusModel,
};
