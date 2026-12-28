'use strict';
/** 左边缘右滑返回纯逻辑：热区 28px，右滑位移/速度达标且横向占优才触发 */
const EDGE_WIDTH = 28;

function isEdgeSwipeBack(g) {
  const { x0 = 999, dx = 0, dy = 0, vx = 0 } = g || {};
  if (x0 > EDGE_WIDTH) return false;
  if (Math.abs(dx) <= Math.abs(dy) * 1.2) return false;
  return dx > 70 || (dx > 36 && vx > 0.45);
}

/** 移动中是否应抢占手势（供 PanResponder capture，避免被翻页/ScrollView 拦截） */
function shouldCaptureEdge(g) {
  const { x0 = 999, dx = 0, dy = 0 } = g || {};
  return x0 <= EDGE_WIDTH && dx > 12 && dx > Math.abs(dy);
}

module.exports = { EDGE_WIDTH, isEdgeSwipeBack, shouldCaptureEdge };
