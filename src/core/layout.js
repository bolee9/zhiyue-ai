'use strict';
/**
 * 全局屏幕几何单一来源（v0.6.13 安卓安全区根因修复）。
 * 根因：v0.6.7 假设安卓 RN 容器已在状态栏之下，把顶距收小到 14/16；
 * 但 Expo SDK52/RN0.76 安卓 edge-to-edge，窗口实际铺满到状态栏与
 * 导航手势区之下，内容被顶进状态栏/挖孔、底栏被手势区切。
 * 修复：安卓 insets 由原生实测（状态栏+挖孔+导航栏，见
 * modules/now-playing getSafeInsets）经 components/screenGeo 单一
 * 注入；拿不到实测时用保守兜底（顶 28/底 24），绝不回退小边距。
 * iOS 保持原值不变（不回归）。阅读页几何见 pagination.readerGeometry，
 * 同样注入同一份 insets。
 */
const ANDROID_FALLBACK_INSETS = { top: 28, bottom: 24 };

function normalizeInsets(insets) {
  const top = Number(insets && insets.top);
  const bottom = Number(insets && insets.bottom);
  return {
    top: Number.isFinite(top) && top > 0 ? top : ANDROID_FALLBACK_INSETS.top,
    bottom: Number.isFinite(bottom) && bottom > 0
      ? bottom : ANDROID_FALLBACK_INSETS.bottom,
  };
}

function screenGeometry(platform, insets) {
  if (platform === 'android') {
    const ins = normalizeInsets(insets);
    return {
      insets: ins,
      rootTopPad: ins.top + 10,    // Tab 根容器：状态栏/挖孔之下再留 10
      headerTopPad: ins.top + 8,   // 二级页页眉
      overlayTopPad: ins.top + 10, // 全屏覆盖层
      detailTopPad: ins.top + 8,   // 听书详情/历史头
      bannerTop: ins.top + 6,      // 公告条
      tabBarBottomPad: ins.bottom + 8, // TabBar：手势/导航区之上
      sheetBottomPad: ins.bottom + 14, // 底部弹层内容底距
    };
  }
  return {
    insets: { top: 0, bottom: 0 },
    rootTopPad: 50,
    headerTopPad: 54,
    overlayTopPad: 50,
    detailTopPad: 48,
    bannerTop: 48,
    tabBarBottomPad: 26,
    sheetBottomPad: 30,
  };
}

/**
 * 阅读容器布局变化是否接受为新几何（v0.6.7 快速翻页卡顿修复之一）。
 * 安卓状态栏显隐会让容器高变化约一个状态栏高；高差 <=48 忽略，
 * 宽变化（旋转/分屏）或大高差才接受，防翻页帧重分页。
 */
function shouldAcceptLayout(prev, next) {
  if (!next || !next.w || !next.h) return false;
  if (!prev || !prev.w || !prev.h) return true;
  if (Math.abs(next.w - prev.w) > 1) return true;
  return Math.abs(next.h - prev.h) > 48;
}

module.exports = { screenGeometry, shouldAcceptLayout, normalizeInsets, ANDROID_FALLBACK_INSETS };
