'use strict';
/** AI 悬浮球纯逻辑（v0.5.6）：拖动钳制、贴边吸附、点按/拖动判定。 */
const FAB_SIZE = 48;
const EDGE_GAP = 10;
const TAP_SLOP = 6; // 位移小于此视为点按

function clampFab(x, y, w, h) {
  return {
    x: Math.max(EDGE_GAP, Math.min(Math.max(EDGE_GAP, w - FAB_SIZE - EDGE_GAP), x)),
    y: Math.max(70, Math.min(Math.max(70, h - FAB_SIZE - 90), y)),
  };
}
/** 松手贴边：吸附到最近左右边缘，y 钳制；返回可持久化的 {side, yRatio}。 */
function snapFab(x, y, w, h) {
  const c = clampFab(x, y, w, h);
  const side = c.x + FAB_SIZE / 2 < w / 2 ? 'left' : 'right';
  return {
    side,
    x: side === 'left' ? EDGE_GAP : Math.max(EDGE_GAP, w - FAB_SIZE - EDGE_GAP),
    y: c.y,
    yRatio: h ? c.y / h : 0.75,
  };
}
/** 从持久化 {side,yRatio} 还原坐标；无记录默认右下（避开页脚与工具栏）。 */
function fabFromSaved(saved, w, h) {
  if (saved && (saved.side === 'left' || saved.side === 'right') && isFinite(saved.yRatio)) {
    return snapFab(saved.side === 'left' ? 0 : w, saved.yRatio * h, w, h);
  }
  return snapFab(w, h * 0.78, w, h);
}
function isTap(dx, dy) { return Math.abs(dx) < TAP_SLOP && Math.abs(dy) < TAP_SLOP; }

module.exports = { FAB_SIZE, EDGE_GAP, TAP_SLOP, clampFab, snapFab, fabFromSaved, isTap };
