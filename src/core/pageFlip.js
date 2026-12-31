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

/**
 * v0.5.8 三页条带（prev/current/next 预挂载，邻页纯文本）：
 * 条带宽 3w，静止时 translateX=-w（当前页居中）。
 * 翻页后旧页成为邻页：dir=1 旧页在左，起始 0+drag；dir=-1 旧页在右，
 * 起始 -2w+drag；终点恒 -w。目标页在动画前已挂载，动画中零挂载零掉帧。
 */
function stripFlipStart(dir, width, drag = 0) {
  const w = width || 0;
  const sameSign = (dir > 0 && drag < 0) || (dir < 0 && drag > 0);
  const d = sameSign ? dragOffset(drag, w) : 0;
  return (dir > 0 ? 0 : -2 * w) + d;
}
function stripRest(width) { return -(width || 0); }

/**
 * v0.6.3 交接无帧丢失：拖动与翻页动画共用同一 Animated.Value（stripAnim）。
 * 静止 -w；拖动中 JS 只 setValue(-w+off)；松手直接对同一值起 native timing
 * 到 -2w（下一页）/0（上一页），不切换 transform 数据源、不重建 interpolate，
 * 手势与动画交接帧零 JS 重活。时长按剩余距离折算（已拖一半只剩一半路程）。
 */
function stripFlipRange(dir, width, drag = 0, maxMs = FLIP_MS) {
  const w = width || 0;
  const sameSign = (dir > 0 && drag < 0) || (dir < 0 && drag > 0);
  const d = sameSign ? dragOffset(drag, w) : 0;
  const progress = w ? Math.min(MAX_DRAG_RATIO, Math.abs(d) / w) : 0;
  const cap = Math.max(110, Math.min(FLIP_MS, maxMs || FLIP_MS));
  return {
    start: -w + d,
    end: dir > 0 ? -2 * w : 0,
    duration: Math.max(110, Math.min(cap, Math.round(cap * (1 - progress)))),
  };
}

/**
 * v0.6.7 快速连翻加速：队列有积压时逐级缩短单翻时长排空积压
 * （单翻 280ms 完整动画不变；积压 1→210、2→170、>=3→140），
 * 不关动画、不瞬移。旧版每翻恒 280ms+落定后等 70ms idle 才推进
 * 队列，连点积压以 ~350ms/页缓慢排空，手感即「快速翻页卡顿」。
 */
function flipDurationForQueue(queued) {
  if (!queued || queued <= 0) return FLIP_MS;
  if (queued === 1) return 210;
  if (queued === 2) return 170;
  return 140;
}

/**
 * v0.6.3 快照身份缓存：同一章同一页的快照对象跨翻页保持同一引用
 * （翻页前 nextSnap === 落定后 curSnap、旧 curSnap === 落定后 prevSnap），
 * PlainPage memo 据此跳过重渲染；items/paragraphs 引用变化（重分页）自动失效。
 */
function createSnapshotCache(max = 24) {
  const map = new Map();
  return {
    get(key, make) {
      const snap = make();
      const hit = map.get(key);
      if (hit && hit.items === snap.items && hit.dualItems === snap.dualItems &&
          hit.paragraphs === snap.paragraphs && hit.total === snap.total) return hit;
      if (map.size >= max) map.clear();
      map.set(key, snap);
      return snap;
    },
  };
}
function snapKey(chapterIdx, page, dual) {
  return chapterIdx + ':' + page + (dual ? ':d' : '');
}

/** AI/听双圆钮底距：无面板 92；面板展开时移到面板上沿上方 12，不压面板。 */
const FAB_PAIR_SIZE = 50;
const FAB_PAIR_GAP = 12;
function fabPairBottom(panelH, baseBottom) {
  const base = baseBottom > 0 ? baseBottom : 72;
  return panelH ? panelH + base + 12 : base + 20;
}

/**
 * v0.5.9 翻页动画锁+队列（串行化）：
 * 旧版快速连翻每次点按都新建一条 Animated.timing 写同一 flipAnim，多动画并行竞争。
 * 本队列保证同一时刻只有一翻在执行：空闲请求立即开始；动画中请求入队（上限 max，
 * 超出丢弃防连点爆页）；finish() 推进下一翻并返回其方向，无下一翻返回 null 并回空闲。
 * 边界翻页（书首/书尾无目标）也必须调用 finish() 推进，否则队列卡死。
 */
function createFlipQueue(max = 4) {
  let active = null; // 正在执行的方向 1|-1
  const queue = [];
  return {
    request(dir) {
      if (dir !== 1 && dir !== -1) return 'dropped';
      if (active === null) { active = dir; return 'start'; }
      if (queue.length >= max) return 'dropped';
      queue.push(dir);
      return 'queued';
    },
    finish() {
      active = queue.length ? queue.shift() : null;
      return active;
    },
    reset() { active = null; queue.length = 0; },
    snapshot() { return { active, queued: [...queue] }; },
  };
}

/**
 * v0.5.9 页脚显示模型（单层渲染的唯一数据源）：
 * 左=全书进度（按段落），右=本章页码（跨章从 1 开始是本章口径，文案明说"本章"），
 * 两者标签区分，不再混淆。页码钳制在 [1,total]，total 至少 1。
 */
function footerModel({ clock, chapterPage, chapterPages, bookPercent }) {
  const total = Math.max(1, chapterPages || 1);
  const page = Math.min(total, Math.max(1, (chapterPage || 0) + 1));
  const pct = Math.min(100, Math.max(0, Math.round(bookPercent || 0)));
  return {
    left: '全书 ' + pct + '%',
    right: (clock ? clock + ' · ' : '') + '本章 ' + page + '/' + total + ' 页',
    page, total, percent: pct,
  };
}

/**
 * v0.6.8 条带槽位几何单一来源：槽位序号 -1=远邻预挂(上一方向)、
 * 0=prev、1=cur、2=next、3=远邻预挂(下一方向)。槽位 left 与翻页
 * 步长必须同用页宽 w（实测容器宽），区间 [i*w,(i+1)*w) 两两不重叠；
 * 静止偏移恒 -w，落定偏移恒为 w 的整数倍（-2w/-w/0）。
 */
function stripSlotLeft(slot, width) { return slot * (width || 0); }
function stripSlotsDisjoint(slots, width) {
  const w = width || 0;
  if (!w) return false;
  const iv = slots.map(s => [stripSlotLeft(s, w), stripSlotLeft(s, w) + w])
    .sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < iv.length; i++) if (iv[i][0] < iv[i - 1][1]) return false;
  return true;
}
function isStripAligned(offset, width) {
  const w = width || 0;
  if (!w || !isFinite(offset)) return false;
  const k = offset / w;
  return Math.abs(k - Math.round(k)) < 1e-9 && k >= -2 && k <= 0;
}

/**
 * v0.6.8 翻页落定决策（防队列死锁）：动画回调 finished=false 且
 * key 仍是当前翻（被 resetPageAnim/手势 terminate 等外部 timing
 * 停掉）时必须恢复落定——旧版一律早退，pendingTurn 不执行、
 * flipRef 永真、队列 active 永不释放，后续滑动全堵、松手条带
 * 停在拖动中间值。只有被更新一翻取代（key 不符）才忽略。
 */
function flipLandDecision({ key, currentKey, finished } = {}) {
  if (key !== currentKey) return 'ignore-superseded';
  return finished ? 'land' : 'recover-land';
}
/** 落定看门狗：native 回调丢失/被停无回调时，时长+500ms 强制落定释放队列。 */
function flipWatchdogMs(duration) {
  return Math.max(110, duration || FLIP_MS) + 500;
}
/**
 * 队列孤儿判定：队列有 active 但没有翻页动画在跑（落定回调丢失/
 * 推进时异常）即死锁，后续请求只会排队/丢弃、条带停中间。
 * turnPage 入口据此重置队列自愈，不等用户杀 App。
 */
function queueOrphaned(snapshot, flipActive) {
  return !!(snapshot && snapshot.active !== null && !flipActive);
}
/**
 * 松手条带处置：翻页动画中松手只允许把 next/prev 入队，
 * 其余动作（点按呼栏/小位移/terminate/选区）绝不许 reset 条带
 * ——reset 的 timing 会停掉翻页动画并触发上面的死锁链。
 * 非翻页中：next/prev 走翻页队列，其余一律吸附回静止位。
 */
function releaseStripDecision({ flipActive, action } = {}) {
  if (action === 'next' || action === 'prev') return 'turn';
  return flipActive ? 'ignore-while-flipping' : 'snap-back';
}

/** 跨章目标页：下一章第 0 页；上一章末页（双页模式对齐到偶数起始页）。 */
function crossChapterPage(dir, targetChapterPages, dualPage) {
  if (dir > 0) return 0;
  const last = Math.max(0, (targetChapterPages || 1) - 1);
  return dualPage ? Math.max(0, last - (last % 2)) : last;
}

module.exports = { FLIP_MS, PARALLAX, MAX_DRAG_RATIO, dragOffset, peekDir, flipPlan,
  stripFlipStart, stripRest, FAB_PAIR_SIZE, FAB_PAIR_GAP, fabPairBottom,
  createFlipQueue, footerModel, crossChapterPage, stripFlipRange,
  createSnapshotCache, snapKey, flipDurationForQueue,
  stripSlotLeft, stripSlotsDisjoint, isStripAligned,
  flipLandDecision, flipWatchdogMs, queueOrphaned, releaseStripDecision };
