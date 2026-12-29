'use strict';
const assert = require('assert');
const pf = require('../src/core/pageFlip');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const W = 390;

// 点按翻页：旧页从 0 滑出整屏，新页视差滑入，时长 250~300ms
const tapNext = pf.flipPlan(1, W, 0);
ok(tapNext.startOut === 0 && tapNext.endOut === -W, '点按下一页旧页左滑整屏');
ok(tapNext.startIn > 0 && tapNext.startIn < W * 0.3, '新页右侧视差待入');
ok(tapNext.duration >= 250 && tapNext.duration <= 300, '点按时长250-300ms');
const tapPrev = pf.flipPlan(-1, W, 0);
ok(tapPrev.endOut === W && tapPrev.startIn < 0, '点按上一页旧页右滑、新页左侧待入');

// 横滑松手吸附：继承已拖偏移，剩余时长缩短但不低于120ms
const swipe = pf.flipPlan(1, W, -150);
ok(swipe.startOut === -150, '吸附继承拖动偏移不跳变');
ok(swipe.duration < tapNext.duration && swipe.duration >= 120, '已拖部分折算时长');
ok(Math.abs(swipe.startIn) < Math.abs(tapNext.startIn), '视差随进度减小');
// 反向残留偏移不继承（防快速连翻串向）
ok(pf.flipPlan(1, W, 80).startOut === 0, '反向偏移不继承');
ok(pf.flipPlan(-1, W, -80).startOut === 0, '反向偏移不继承(上一页)');

// 跟手钳制与窥视方向
ok(pf.dragOffset(-100, W) === -100, '跟手1:1');
ok(pf.dragOffset(-9999, W) === -W * 0.85, '跟手钳制85%');
ok(pf.dragOffset(9999, W) === W * 0.85, '跟手钳制85%(右)');
ok(pf.peekDir(-30) === 1 && pf.peekDir(30) === -1 && pf.peekDir(3) === 0, '窥视方向判定');
// 极端拖满松手：时长下限保护，不瞬间消失
ok(pf.flipPlan(1, W, -W).duration === 120, '拖满吸附时长下限120ms');

// AI 悬浮球：贴边吸附/位置记忆/点按判定
const fab = require('../src/core/aiFab');
ok(fab.snapFab(30, 400, W, 800).side === 'left', '拖左半贴左');
ok(fab.snapFab(320, 400, W, 800).side === 'right', '拖右半贴右');
ok(fab.snapFab(320, 400, W, 800).x === W - fab.FAB_SIZE - fab.EDGE_GAP, '贴右边距');
ok(fab.clampFab(-50, -50, W, 800).y >= 70, '不拖进状态栏');
ok(fab.clampFab(0, 9999, W, 800).y <= 800 - fab.FAB_SIZE - 90, '不拖进底部工具栏区');
const restored = fab.fabFromSaved({ side: 'left', yRatio: 0.5 }, W, 800);
ok(restored.side === 'left' && Math.abs(restored.y - 400) < 1, '位置记忆还原');
ok(fab.fabFromSaved(null, W, 800).side === 'right', '无记忆默认右下');
ok(fab.isTap(3, 4) && !fab.isTap(30, 0), '点按与拖动区分');

// 夜间主题对比度：任意主题×自定义组合可读
const colors = require('../src/core/colors');
const NIGHT = { bg: '#14181A', text: '#D7DEE0', sub: '#9AA5A8', bar: '#232A2E',
  accent: '#8FD0B4', onAccent: '#10201A', line: '#3A4347' };
const PAPER = { bg: '#F7F3EA', text: '#2B2620', sub: '#8A8378', bar: '#FFFDF7',
  accent: '#1A3C34', onAccent: '#FFFFFF', line: '#E9E2D2' };
ok(colors.contrastRatio(NIGHT.bg, NIGHT.text) >= 4.5, '夜间正文对比度');
ok(colors.contrastRatio(NIGHT.bar, NIGHT.text) >= 4.5, '夜间面板文字对比度');
ok(colors.contrastRatio(NIGHT.accent, NIGHT.onAccent) >= 4.5, '夜间选中态对比度');
// 录屏根因组合：夜间 + 自定义浅绿背景 → 自动派生深色字
const bad = colors.applyCustomColors(NIGHT, { bgCustom: '#E8EFE3' });
ok(colors.contrastRatio(bad.bg, bad.text) >= 4.5, '夜间+浅绿自定义派生可读字');
ok(colors.contrastRatio(bad.bar, bad.sub) >= 3, '派生次级文字可读');
ok(colors.contrastRatio(bad.bg, bad.accent) >= 3, '派生强调色可读');
// 米白 + 自定义纯黑背景 → 派生浅色字
const dark = colors.applyCustomColors(PAPER, { bgCustom: '#14181A' });
ok(colors.contrastRatio(dark.bg, dark.text) >= 4.5, '米白+纯黑自定义派生浅字');
// 低对比文字自定义被忽略，不产生看不见的正文
const low = colors.applyCustomColors(NIGHT, { textCustom: '#1A3C34' });
ok(colors.contrastRatio(low.bg, low.text) >= 4.5, '低对比文字自定义忽略');

console.log('v056 ok', n);
