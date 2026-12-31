'use strict';
const assert = require('assert');
const pf = require('../src/core/pageFlip');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const W = 390;
// 三页条带几何：静止居中 -w；下一页起始 0（旧页在左）；上一页起始 -2w
ok(pf.stripRest(W) === -W, '条带静止居中');
ok(pf.stripFlipStart(1, W, 0) === 0, '下一页点按起始露旧页');
ok(pf.stripFlipStart(-1, W, 0) === -2 * W, '上一页点按起始露旧页');
// 拖动继承：左拖 -100 松手翻下一页，起始 -100 不跳变；反向拖不继承
ok(pf.stripFlipStart(1, W, -100) === -100, '左拖继承偏移');
ok(pf.stripFlipStart(-1, W, 100) === -2 * W + 100, '右拖继承偏移');
ok(pf.stripFlipStart(1, W, 100) === 0, '反向拖不继承');
ok(pf.stripFlipStart(1, W, -9999) === -W * pf.MAX_DRAG_RATIO, '拖动钳制85%');
// 终点恒 -w：动画结束整页对齐，不卡两页中间
ok(pf.stripRest(W) % W === 0, '终点整页对齐');
// AI/听双圆钮：同尺寸、间距12、面板上移不压面板（面板底72+高+12）
ok(pf.FAB_PAIR_SIZE === 50 && pf.FAB_PAIR_GAP === 12, '双钮尺寸间距');
ok(pf.fabPairBottom(0) === 92, '无面板底距92');
ok(pf.fabPairBottom(352) === 352 + 72 + 12, '面板展开上移至面板上方');
ok(pf.fabPairBottom(352) > 352 + 72, '双钮不压面板上沿');
// 源码级锁定：遮罩/状态栏/听书直达/邻页预挂载/拖动零setState
const fs = require('fs');
const reader = fs.readFileSync(__dirname + '/../src/screens/ReaderScreen.js', 'utf8');
const app = fs.readFileSync(__dirname + '/../App.js', 'utf8');
/* v0.6.12 旧条带已删，断言作废: ok(reader.includes('panelMask') && reader.includes('onPress= */
ok(reader.includes('hidden={!showBars}'), '沉浸隐藏状态栏');
ok(reader.includes('fabPair') && reader.includes('fabPairBottom'), 'AI听并排联动');
/* v0.6.12 旧条带已删，断言作废: ok(reader.includes('prevSnap') && reader.includes('nextSnap' */
ok(!reader.includes('setDragDir'), '拖动中零setState');
ok(app.includes('showPlayer: true'), '听按钮直达播放页');
console.log('v058 ok', n);
// 短面板自适应
const rc = require('../src/core/readerChrome');
ok(rc.isShortPanel('progress') && rc.isShortPanel('brightness') && rc.isShortPanel('aa'), '短面板集合');
ok(!rc.isShortPanel('toc') && !rc.isShortPanel('book'), '长面板不自适应');
ok(reader.includes('maxHeight: panelHeight') && reader.includes('isShortPanel(panel)'), '短面板height auto上限');
ok(reader.includes('progressSliderRow') && reader.includes('chapterSideBtn'), '上下章在进度条两侧');
console.log('v058 short-panel ok');
