'use strict';
/**
 * 边缘手势与系统返回纯逻辑（v0.6.7 安卓左右边缘划退出 App 修复）。
 * 根因：App 从未注册 BackHandler，安卓手势导航（左右边缘划）与
 * 返回键在任何页面都走系统默认——直接退出 App；应用内左边缘热区
 * 又与系统手势区重叠，时灵时不灵。修复分两层：
 * 1 应用内手势 classifyEdgeGesture：仅阅读页左边缘右划=返回、
 *   右边缘左划=下一页、非阅读页边缘划一律 ignore（不退出）；
 * 2 系统返回 decideBack：BackHandler 逐级 pop（面板→阅读→二级页
 *   →书架 Tab），根部单次只提示、二次才退出，永不一划退 App。
 */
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
  return x0 <= EDGE_WIDTH && dx > 12 && dx > Math.abs(dy) * 1.2;
}

/**
 * 边缘手势分类：'back' | 'next' | 'ignore'。
 * screen 非 reader 一律 ignore；阅读页右边缘左划是翻下一页不是退出；
 * 横向须占优（|dx|>|dy|*1.2）防纵向滚动误判。
 */
function classifyEdgeGesture(g) {
  const { screen, x0 = 999, dx = 0, dy = 0, vx = 0, width = 0 } = g || {};
  if (screen !== 'reader') return 'ignore';
  if (Math.abs(dx) <= Math.abs(dy) * 1.2) return 'ignore';
  if (isEdgeSwipeBack({ x0, dx, dy, vx })) return 'back';
  if (width > 0 && x0 >= width - EDGE_WIDTH &&
      (dx < -70 || (dx < -36 && vx < -0.45))) return 'next';
  return 'ignore';
}

/**
 * 安卓系统返回（手势导航/返回键）决策，逐级 pop 不越过根：
 * closeAi > closeOverlay（脑洞/圆桌/AI生成/全屏播放）> exitReader
 * > popSecondary（我的子页/书源）> goShelf（非书架 Tab）>
 * exitHint（根部首次，只提示）> exit（根部二次确认退出）。
 */
function decideBack(s) {
  const st = s || {};
  if (st.aiVisible) return 'closeAi';
  if (st.showBrain || st.showRoundtable || st.podcastGen ||
      st.showPlayer || st.showPodcastPlayer) return 'closeOverlay';
  if (st.inReader) return 'exitReader';
  if (st.minePage || st.showSources) return 'popSecondary';
  if (st.tab && st.tab !== 'shelf') return 'goShelf';
  return st.exitArmed ? 'exit' : 'exitHint';
}

module.exports = { EDGE_WIDTH, isEdgeSwipeBack, shouldCaptureEdge,
  classifyEdgeGesture, decideBack };
