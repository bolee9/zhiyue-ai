'use strict';
/**
 * 翻页过渡纯逻辑（v0.5.6）。
 * 根因回顾：旧版只渲染单页，点按翻页时 pageAnim 从 0 动画到 0，
 * 页面内容瞬间跳变、无任何过渡；横滑松手也是先换页再回正偏移。
 * 新模型：旧页快照层滑出 + 新页视差滑入，本模块只算几何与时长，
 * 供 ReaderScreen 驱动 Animated，并可单测锁定。
 */
const FLIP_MS = 280; // 点按翻页总时长
const PARALLAX = 0.22; // 新页初始视差偏移占屏宽比例
const MAX_DRAG_RATIO = 0.85; // 横滑跟手上限（不整页拖走，留吸附感）

/** 横滑跟手偏移：1:1 跟手，钳制在 ±85% 屏宽。 */
function dragOffset(dx, width) {
  if (!width || !isFinite(dx)) return 0;
  const max = width * MAX_DRAG_RATIO;
  return Math.max(-max, Math.min(max, dx));
}

/** 拖动方向对应的窥视页：左拖露出下一页(1)，右拖露出上一页(-1)。 */
function peekDir(dx) {
  if (dx < -8) return 1;
  if (dx > 8) return -1;
  return 0;
}

/**
 * 翻页动画计划。
 * dir=1 下一页（旧页向左滑出），dir=-1 上一页（旧页向右滑出）。
 * drag 为松手时旧页已跟手的偏移（点按为 0）：同向才继承，
 * 已拖过的比例折算剩余时长，保证松手吸附不跳变、不拖沓。
 */
function flipPlan(dir, width, drag = 0) {
  const w = width || 0;
  const sameSign = (dir > 0 && drag < 0) || (dir < 0 && drag > 0);
  const startOut = sameSign ? dragOffset(drag, w) : 0;
  const progress = w ? Math.min(MAX_DRAG_RATIO, Math.abs(startOut) / w) : 0;
  return {
    dir,
    startOut,
    endOut: -dir * w,
    startIn: dir * w * PARALLAX * (1 - progress),
    duration: Math.max(120, Math.min(FLIP_MS, Math.round(FLIP_MS * (1 - progress)))),
  };
}

module.exports = { FLIP_MS, PARALLAX, MAX_DRAG_RATIO, dragOffset, peekDir, flipPlan };
