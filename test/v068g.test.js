// v0.6.8 紧急修复：滑动翻页卡住不动+文字重叠错位（条带停中间/队列死锁）
// 状态序列单测：用 pageFlip 纯决策函数（ReaderScreen 实际调用的同一批）
// 驱动条带状态机，覆盖慢拖/快滑连翻/中途反向/跨章/中断翻页/看门狗/
// 孤儿队列，断言偏移不变量：落定偏移恒为页宽整数倍、槽位区间不重叠、
// 静止时恰好一页对齐视口、队列必释放。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  dragOffset, stripFlipRange, createFlipQueue, crossChapterPage,
  stripSlotLeft, stripSlotsDisjoint, isStripAligned,
  flipLandDecision, flipWatchdogMs, queueOrphaned, releaseStripDecision,
} = require('../src/core/pageFlip');
const { classifyPageGesture } = require('../src/core/pagination');

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.strictEqual(a, b, m); n++; };

const W = 414; // iPhone 11 逻辑宽（录屏设备）

// ---- 槽位几何：步长与槽宽同源、区间不重叠、落定恰一页对齐 ----
for (const slots of [[0, 1, 2], [-1, 0, 1, 2], [0, 1, 2, 3]]) {
  ok(stripSlotsDisjoint(slots, W), '槽位区间不重叠 ' + slots.join(','));
  for (const s of slots) eq(stripSlotLeft(s, W), s * W, '槽位 left=序号*页宽');
}
for (const off of [-2 * W, -W, 0]) ok(isStripAligned(off, W), '落定偏移整页 ' + off);
for (const off of [-W - 180, -W + 90, -100, 30]) {
  ok(!isStripAligned(off, W), '中间偏移非整页（拖动中才允许） ' + off);
}
// 翻页终点：目标槽恰好覆盖视口 [0,W)
for (const dir of [1, -1]) {
  const plan = stripFlipRange(dir, W, dir > 0 ? -180 : 180);
  eq(plan.start, -W + (dir > 0 ? -180 : 180), '慢拖继承偏移不跳变 dir=' + dir);
  const targetSlot = dir > 0 ? 2 : 0;
  eq(stripSlotLeft(targetSlot, W) + plan.end, 0, '终点目标页左缘对齐视口 dir=' + dir);
  ok(isStripAligned(plan.end, W), '终点偏移整页 dir=' + dir);
  ok(flipWatchdogMs(plan.duration) > plan.duration, '看门狗在动画时长之后');
}

// ---- 条带状态机（镜像 ReaderScreen 接线决策） ----
function makeSim(chapterPages) {
  const sim = {
    chapterPages, chapter: 0, page: 0, offset: -W, drag: 0,
    queue: createFlipQueue(4), flipActive: false, flipKey: 0,
    pending: null, plan: null, deferredAdvance: false, commits: 0,
  };
  const pagesHere = () => sim.chapterPages[sim.chapter];
  sim.execute = dir => {
    const target = sim.page + dir;
    if (target >= 0 && target < pagesHere()) {
      sim.pending = () => { sim.page = target; };
    } else if (dir > 0 && sim.chapter < chapterPages.length - 1) {
      sim.pending = () => {
        sim.page = crossChapterPage(1, 1, false); sim.chapter += 1;
      };
      sim.pending.crossChapter = true;
    } else if (dir < 0 && sim.chapter > 0) {
      const prevPages = chapterPages[sim.chapter - 1];
      sim.pending = () => {
        sim.page = crossChapterPage(-1, prevPages, false); sim.chapter -= 1;
      };
      sim.pending.crossChapter = true;
    } else { // 边界：吸附+推进队列
      sim.pending = null; sim.snapBack(); sim.advance(); return;
    }
    sim.plan = stripFlipRange(dir, W, sim.drag,
      require('../src/core/pageFlip').flipDurationForQueue(sim.queue.snapshot().queued.length));
    sim.drag = 0;
    sim.flipKey += 1; sim.flipActive = true; sim.offset = sim.plan.start;
  };
  sim.advance = () => {
    sim.deferredAdvance = false;
    const next = sim.queue.finish();
    if (next !== null) sim.execute(next);
  };
  sim.land = (finished = true, key = sim.flipKey) => {
    const decision = flipLandDecision({ key, currentKey: sim.flipKey, finished });
    if (decision === 'ignore-superseded') return decision;
    // land / recover-land 同收尾（ReaderScreen landFlip）
    sim.flipActive = false;
    const apply = sim.pending; sim.pending = null;
    if (apply) apply();
    sim.offset = -W; sim.drag = 0;
    if (sim.queue.snapshot().queued.length > 0) {
      if (apply && apply.crossChapter) sim.deferredAdvance = true; // 等新章渲染一帧
      else sim.advance();
    } else { sim.queue.finish(); sim.commits += 1; } // 空队列也释放 active（真根因）
    return decision;
  };
  sim.turn = dir => {
    if (!sim.deferredAdvance && queueOrphaned(sim.queue.snapshot(), sim.flipActive)) {
      sim.queue.reset(); sim.pending = null; // 队列自愈
    }
    const status = sim.queue.request(dir);
    if (status === 'start') sim.execute(dir);
    return status;
  };
  sim.snapBack = () => {
    if (sim.flipActive) return false; // resetPageAnim 守卫
    sim.offset = -W; sim.drag = 0; return true;
  };
  sim.dragTo = dx => {
    if (sim.flipActive) return; // 动画中不拖页
    sim.drag = dragOffset(dx, W); sim.offset = -W + sim.drag;
  };
  sim.release = gesture => {
    const action = classifyPageGesture({ width: W, ...gesture });
    const decision = releaseStripDecision({ flipActive: sim.flipActive, action });
    if (decision === 'turn') {
      const status = sim.turn(action === 'next' ? 1 : -1);
      if (status === 'dropped' && !sim.flipActive) sim.snapBack();
      return status;
    }
    if (decision === 'snap-back') sim.snapBack();
    return decision; // ignore-while-flipping：不 reset，落定收尾
  };
  sim.assertSettled = label => {
    ok(isStripAligned(sim.offset, W), label + ': 落定偏移整页 ' + sim.offset);
    eq(sim.offset, -W, label + ': 静止恰当前页对齐');
    ok(!queueOrphaned(sim.queue.snapshot(), sim.flipActive),
      label + ': 队列非孤儿 ' + JSON.stringify(sim.queue.snapshot()));
    // 静止时恰一个槽位覆盖视口
    const covering = [0, 1, 2].filter(s =>
      stripSlotLeft(s, W) + sim.offset <= 0 &&
      stripSlotLeft(s, W) + sim.offset + W >= W);
    eq(covering.length, 1, label + ': 恰一页覆盖视口');
    eq(covering[0], 1, label + ': 覆盖视口的是当前槽');
  };
  return sim;
}

// ---- 慢拖跨章（录屏场景：1 页章 -> 下一章）不卡中间 ----
{
  const sim = makeSim([1, 3, 2]);
  sim.dragTo(-180);
  eq(sim.offset, -W - 180, '慢拖跟手');
  eq(sim.release({ dx: -180, dy: 4, vx: -0.1, x0: 300 }), 'start', '松手吸附翻页');
  eq(sim.plan.start, -W - 180, '吸附继承拖动偏移无跳变');
  eq(sim.plan.end, -2 * W, '吸附终点整页');
  sim.land();
  eq(sim.chapter, 1, '跨章落定到下一章'); eq(sim.page, 0, '跨章落点第 1 页');
  sim.assertSettled('慢拖跨章');
  // 反向慢拖跨回上一章末页
  sim.dragTo(200);
  sim.release({ dx: 200, dy: 2, vx: 0.1, x0: 120 });
  eq(sim.plan.end, 0, '反向吸附终点 0');
  sim.land();
  eq(sim.chapter, 0, '跨回上一章'); eq(sim.page, 0, '上一章末页');
  sim.assertSettled('慢拖跨章返回');
}

// ---- 慢拖不足阈值：吸附回静止，不停中间 ----
{
  const sim = makeSim([5]);
  sim.page = 2;
  sim.dragTo(-30);
  eq(sim.release({ dx: -30, dy: 3, vx: 0, x0: 300 }), 'snap-back', '小位移吸附');
  eq(sim.page, 2, '未翻页'); sim.assertSettled('慢拖不足');
  sim.dragTo(25);
  sim.release({ dx: 25, dy: 40, vx: 0, x0: 200 });
  sim.assertSettled('纵向为主吸附');
}

// ---- 快滑连续滑动 + 中途反向：排队串行、逐翻落定对齐、队列释放 ----
{
  const sim = makeSim([10]);
  sim.page = 3;
  eq(sim.release({ dx: -120, dy: 0, vx: -1.2, x0: 320 }), 'start', '快滑起翻');
  eq(sim.release({ dx: -120, dy: 0, vx: -1.2, x0: 320 }), 'queued', '连续滑动入队');
  eq(sim.release({ dx: 130, dy: 0, vx: 1.1, x0: 90 }), 'queued', '中途反向入队');
  // 翻页中点按中央/小位移松手：绝不 reset 打断落定（死锁链入口）
  eq(sim.release({ dx: 2, dy: 1, vx: 0, x0: 207 }), 'ignore-while-flipping',
    '翻页中松手不 reset');
  ok(sim.flipActive, '动画未被打断');
  sim.land(); eq(sim.page, 4, '第一翻落定'); ok(sim.flipActive, '队列立即推进第二翻');
  ok(isStripAligned(sim.plan.end, W), '第二翻终点整页');
  sim.land(); eq(sim.page, 5, '第二翻落定');
  sim.land(); eq(sim.page, 4, '反向翻回落定');
  eq(sim.queue.snapshot().active, null, '队列完全释放');
  eq(sim.commits, 1, '连翻只提交一次进度');
  sim.assertSettled('连翻+中途反向');
  // 释放后立刻能再滑（不堵）
  eq(sim.turn(1), 'start', '队列释放后新滑动立即执行');
  sim.land(); sim.assertSettled('释放后再翻');
}

// ---- 中断翻页：外部 timing 停掉动画（finished=false）恢复落定不死锁 ----
{
  const sim = makeSim([10]);
  sim.page = 1;
  sim.turn(1); sim.turn(1); // 一翻执行 + 一翻排队
  eq(sim.land(false), 'recover-land', '被停动画恢复落定而非早退');
  eq(sim.page, 2, 'pendingTurn 已执行不丢页');
  ok(sim.flipActive, '排队翻页已推进');
  sim.land();
  eq(sim.page, 3, '队列排空');
  eq(sim.queue.snapshot().active, null, '中断后队列释放');
  sim.assertSettled('中断翻页');
  eq(sim.turn(-1), 'start', '中断后滑动不堵');
  sim.land(); sim.assertSettled('中断后再翻');
  // 被更新一翻取代的旧回调忽略，不误落定
  sim.turn(1);
  const staleKey = sim.flipKey;
  sim.flipKey += 1; // 新翻取代
  eq(sim.land(false, staleKey), 'ignore-superseded', '旧 key 回调忽略');
  ok(sim.flipActive, '当前翻不受旧回调影响');
  sim.land(); sim.assertSettled('取代后落定');
}

// ---- 看门狗：回调丢失时强制落定（land 同路径）释放队列 ----
{
  const sim = makeSim([10]);
  sim.turn(1); sim.turn(-1);
  ok(flipWatchdogMs(sim.plan.duration) >= sim.plan.duration + 500, '看门狗余量');
  sim.land(true); // 看门狗触发 landFlip
  ok(sim.flipActive, '看门狗落定后推进排队反向翻');
  sim.land();
  eq(sim.page, 0, '看门狗路径页码正确');
  sim.assertSettled('看门狗');
}

// ---- 孤儿队列自愈 + 队列满丢弃吸附 ----
{
  const sim = makeSim([10]);
  sim.queue.request(1); // active 但无动画（落定丢失的死锁态）
  ok(queueOrphaned(sim.queue.snapshot(), sim.flipActive), '孤儿判定');
  eq(sim.turn(1), 'start', '自愈后本次滑动立即执行而非排队等死');
  sim.land(); eq(sim.page, 1, '自愈翻页落定');
  sim.assertSettled('孤儿自愈');

  const full = makeSim([20]);
  full.turn(1);
  for (let i = 0; i < 4; i++) eq(full.turn(1), 'queued', '排队 ' + i);
  eq(full.turn(1), 'dropped', '队列满丢弃有界');
  ok(full.flipActive, '丢弃时动画仍在跑、条带由落定收尾');
  while (full.flipActive) full.land();
  eq(full.page, 5, '积压排空页数正确');
  full.assertSettled('队列满排空');
}

// ---- 跨章排队翻页：落定后延一帧再按新章页数算目标 ----
{
  const sim = makeSim([1, 2]);
  sim.turn(1); // 跨章到第 2 章第 1 页
  sim.turn(1); // 排队：应翻到第 2 章第 2 页（旧章只有 1 页，按旧闭包会误判跨章）
  sim.land();
  eq(sim.chapter, 1, '跨章落定');
  ok(sim.deferredAdvance, '跨章后排队推进延一帧等新章渲染');
  ok(!queueOrphaned(sim.queue.snapshot(), sim.flipActive) || sim.deferredAdvance,
    '延帧期间不误判孤儿');
  sim.advance(); // 新章渲染后推进
  ok(sim.flipActive, '延帧后排队翻执行');
  sim.land();
  eq(sim.chapter, 1, '仍在第 2 章'); eq(sim.page, 1, '按新章页数落到第 2 页');
  sim.assertSettled('跨章排队');
}

// ---- 边界：书首/书尾滑动吸附+队列推进不卡 ----
{
  const sim = makeSim([2]);
  sim.dragTo(160);
  sim.release({ dx: 160, dy: 0, vx: 0.8, x0: 100 }); // 书首上一页
  sim.assertSettled('书首边界');
  eq(sim.queue.snapshot().active, null, '边界队列释放');
  sim.page = 1;
  sim.turn(1); // 书尾下一章不存在
  sim.assertSettled('书尾边界');
  eq(sim.queue.snapshot().active, null, '书尾队列释放');
}

// ---- 源码守卫：ReaderScreen 接线（防回归到死锁链） ----
const reader = fs.readFileSync(path.join(__dirname, '..', 'src/screens/ReaderScreen.js'), 'utf8');
ok(reader.includes('if (flipRef.current) return false;'),
  'resetPageAnim 翻页中守卫（不打断落定）');
ok(reader.includes('flipLandDecision({ key, currentKey: flipKeyRef.current, finished })'),
  '落定走决策函数（finished=false 恢复落定不早退）');
ok(reader.includes('flipWatchdogRef.current = setTimeout(landFlip, flipWatchdogMs(plan.duration))'),
  '落定看门狗已接');
ok(reader.includes('queueOrphaned(flipQueueRef.current.snapshot(), flipRef.current)'),
  'turnPage 孤儿队列自愈已接');
ok(reader.includes("releaseStripDecision({ flipActive: flipRef.current, action })"),
  '松手处置走决策函数');
ok(reader.includes("if (status === 'dropped' && !flipRef.current) resetPageAnim(200);"),
  '丢弃且无动画时吸附回静止');
ok(reader.includes('advanceFlipQueueDeferred'), '跨章排队推进延一帧');
ok(reader.includes('pendingTurnRef.current.crossChapter = true'), '跨章落定标记');
ok(reader.includes('left: stripSlotLeft(flip.dir > 0 ? 3 : -1, layout.w || SCREEN_W)'),
  '远邻预挂槽位走单一几何来源');
ok((reader.match(/stripSlotLeft\(/g) || []).length >= 6, '条带宽+四槽位同源');
ok(!reader.includes('setNeighborsReady(false)'), '邻页常驻不回退（v0.6.7）');
ok(reader.includes('extraSnap'), '远邻预挂保留');
ok(reader.includes('renderPageBody(stripCur, interactiveReady)'),
  '图片稳定挂载统一 PageBody 不回退（v0.6.6）');
ok((reader.match(/flipQueueRef\.current\.finish\(\);/g) || []).length >= 2,
  '落定空队列也 finish 释放 active（动画+无动画两路，真根因防回归）');
ok(reader.includes('const dragInherit = dragOffsetRef.current;'),
  '慢拖偏移先捕获再停旧动画（不被旧回调清掉）');
ok(reader.includes('if (!finished || pageAnimRef.current !== anim) return;'),
  '被停的回正动画回调不写条带');

console.log('v068g ok ' + n);
