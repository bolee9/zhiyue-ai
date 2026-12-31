'use strict';
/**
 * 知阅 AI — 播放器 UI 设计规范与布局逻辑（纯逻辑，可 node 测试）
 *
 * 规范（v0.4.8 统一重构）：
 * - 页面左右边距 24，顶部/底部安全区按机型高度分档，不写死单值
 * - 图标统一 24 容器、2 描边、同一套几何绘制（playerUi.js），禁止 Emoji/字形图标
 * - 点击热区统一 48（核心控制 56，播放钮 84 为视觉中心）
 * - 核心控制五键严格对称：上一章 / 后退15秒 / 播放 / 前进15秒 / 下一章，
 *   播放钮居中且明显更大，两侧键位等宽镜像
 * - 封面居中、原比例、统一圆角 16，尺寸随屏宽分档且不压缩变形
 * - 进度条可拖动/点按，拖动中只预览时间、松手才跳转（时间不跳动）
 */
const PLAYER_UI = {
  pagePaddingH: 24,
  headerHeight: 52,
  iconSize: 24,
  iconStroke: 2,
  touchSize: 48,
  coreTouchSize: 56,
  playButtonSize: 84,
  coverRadius: 16,
  coverMaxWidth: 240,
  progressTrackHeight: 4,
  progressThumbSize: 14,
  sectionGap: 18,
  functionRowHeight: 64,
  sheetRadius: 24,
  colors: {
    bg: '#1F3D33', fg: '#FFFFFF', sub: 'rgba(255,255,255,0.68)',
    faint: 'rgba(255,255,255,0.45)', accent: '#E8C87E',
    track: 'rgba(255,255,255,0.28)', playBg: 'rgba(255,255,255,0.20)',
  },
};

/** 安全区内边距：安卓用实测 insets（状态栏+挖孔+手势区，v0.6.13），
 * 无实测时保守兜底； iOS 刘海屏（高>=780）与小屏分档保持原值。 */
function safeInsets(width, height, platform, insets) {
  const tall = height >= 780;
  if (platform === 'android') {
    const top = insets && insets.top > 0 ? insets.top : 28;
    const bottom = insets && insets.bottom > 0 ? insets.bottom : 24;
    return { top: top + 8, bottom: bottom + 10 };
  }
  return tall ? { top: 54, bottom: 34 } : { top: 36, bottom: 24 };
}

/** 封面尺寸：居中、原比例（书封 0.72 / 播客方形），随屏宽分档不拉伸 */
function coverSize(screenW, kind) {
  const avail = Math.max(240, (screenW || 390) - PLAYER_UI.pagePaddingH * 2);
  if (kind === 'podcast') {
    const w = Math.min(PLAYER_UI.coverMaxWidth, Math.round(avail * 0.58));
    return { width: w, height: w, radius: PLAYER_UI.coverRadius };
  }
  const w = Math.min(190, Math.round(avail * 0.46));
  return { width: w, height: Math.round(w / 0.72), radius: PLAYER_UI.coverRadius };
}

/**
 * 核心控制五键布局（相对内容区宽度的中心 x）：
 * 播放钮严格居中，两侧键位镜像对称，间距相等。
 */
function coreControlCenters(contentW) {
  const w = contentW || 342;
  const play = w / 2;
  const gap = Math.max(64, Math.min(76, w / 5));
  return {
    prevChapter: play - gap * 2,
    seekBack: play - gap,
    play,
    seekForward: play + gap,
    nextChapter: play + gap * 2,
    gap,
    symmetric: true,
  };
}

/** 进度条触摸 x -> 比例（钳制 0~1，拖动/点按共用） */
function progressRatioFromTouch(x, trackWidth) {
  if (!trackWidth || trackWidth <= 0) return 0;
  return Math.max(0, Math.min(1, x / trackWidth));
}

/** 播放时间格式化：宽度稳定（分:秒 / 时:分:秒），拖动预览不跳动 */
function formatPlayerTime(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? h + ':' + String(m).padStart(2, '0') + ':' + ss : m + ':' + ss;
}

/**
 * 听书快退/快进约 N 秒：按语速估算字数跨段/跨章定位目标段落。
 * 云端/系统语音无段内 seek，以段落为最小单位（与朗读队列一致）。
 * content: {chapters:[{paragraphs:[]}]}，rateCharsPerSec 默认 4.5*语速。
 */
function seekBySeconds(content, position, deltaSec, rateCharsPerSec) {
  const chapters = (content && content.chapters) || [];
  if (!chapters.length) return { chapter: 0, paragraph: 0 };
  const rate = rateCharsPerSec > 0 ? rateCharsPerSec : 4.5;
  let remain = Math.round(Math.abs(deltaSec) * rate);
  let { chapter, paragraph } = position || { chapter: 0, paragraph: 0 };
  chapter = Math.max(0, Math.min(chapters.length - 1, chapter));
  paragraph = Math.max(0, Math.min((chapters[chapter].paragraphs || []).length - 1, paragraph));
  if (deltaSec >= 0) {
    while (remain > 0) {
      const text = String(chapters[chapter].paragraphs[paragraph] || '');
      if (remain < text.length) break;
      remain -= text.length;
      paragraph++;
      if (paragraph >= chapters[chapter].paragraphs.length) {
        if (chapter >= chapters.length - 1) {
          paragraph = chapters[chapter].paragraphs.length - 1;
          break;
        }
        chapter++; paragraph = 0;
      }
    }
  } else {
    while (remain > 0) {
      if (paragraph === 0 && chapter === 0) break;
      paragraph--;
      if (paragraph < 0) {
        chapter--;
        paragraph = chapters[chapter].paragraphs.length - 1;
      }
      remain -= String(chapters[chapter].paragraphs[paragraph] || '').length;
    }
  }
  return { chapter, paragraph };
}

/** 全书比例 -> 目标段落（进度条拖动/点按跳转） */
function positionFromRatio(content, ratio) {
  const chapters = (content && content.chapters) || [];
  const total = chapters.reduce((n, c) => n + (c.paragraphs || []).length, 0);
  if (!total) return { chapter: 0, paragraph: 0 };
  let target = Math.floor(Math.max(0, Math.min(1, ratio)) * total);
  for (let ci = 0; ci < chapters.length; ci++) {
    const len = (chapters[ci].paragraphs || []).length;
    if (target < len) return { chapter: ci, paragraph: target };
    target -= len;
  }
  const last = chapters.length - 1;
  return { chapter: last, paragraph: Math.max(0, chapters[last].paragraphs.length - 1) };
}

module.exports = {
  PLAYER_UI, safeInsets, coverSize, coreControlCenters,
  progressRatioFromTouch, formatPlayerTime, seekBySeconds, positionFromRatio,
};
