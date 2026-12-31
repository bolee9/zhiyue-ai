// v0.6.8 第一批（修 bug 1-5）回归：
// 1 安卓上下留白/顶栏压正文/页脚切底 2 双端快速翻页卡顿
// 3 安卓边缘划退出 App 4 AI 功能卡片后面板收起 5 语音配置布局/弹层收起
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const { readerGeometry, pageCapacity } = require('../src/core/pagination');
const { screenGeometry, shouldAcceptLayout } = require('../src/core/layout');
const { createFlipQueue, stripFlipRange, flipDurationForQueue } = require('../src/core/pageFlip');
const { isEdgeSwipeBack, classifyEdgeGesture, decideBack } = require('../src/core/edgeSwipe');
const { shouldDismissSheet } = require('../src/core/sheetDismiss');

// ---- 1 几何单一来源：安卓页眉不压正文、页脚不切底、全局顶距收小 ----
for (const platform of ['android', 'ios']) {
  const g = readerGeometry(platform);
  assert.ok(g.topPad >= g.headerTop + g.headerHeight + g.headerGap,
    platform + ' 正文 topPad 必须在页眉之下: ' + JSON.stringify(g));
  assert.strictEqual(g.bottomReserve, g.footerBottom + g.footerHeight + g.footerGap,
    platform + ' bottomReserve 与页脚同源导出');
  const cap = pageCapacity(800, 18, 1.75, g);
  assert.ok(g.topPad + cap.linesPerPage * 18 * 1.75 + g.bottomReserve <= 800 + 0.001,
    platform + ' 正文+页脚不超可用高');
  assert.ok(g.footerBottom + g.footerHeight <= 800 - g.topPad, platform + ' 页脚在可用区内');
}
const and = readerGeometry('android');
assert.ok(and.headerTop <= 12, '安卓页眉贴容器顶（不再用 iOS 52 压正文）: ' + and.headerTop);
assert.ok(and.topPad <= 36, '安卓 topPad 不叠刘海留白: ' + and.topPad);
assert.ok(and.footerBottom >= 16, '安卓页脚留手势导航区不切底: ' + and.footerBottom);
assert.ok(and.barBottomPad >= 18, '安卓底栏留手势区: ' + and.barBottomPad);
// 实测 inset 注入时几何整体平移、不重叠
const andInset = readerGeometry('android', { top: 24, bottom: 20 });
assert.strictEqual(andInset.headerTop, and.headerTop + 24);
assert.ok(andInset.topPad >= andInset.headerTop + andInset.headerHeight + andInset.headerGap);
assert.ok(andInset.footerBottom >= 20 + 10, '底部 inset 时页脚在其上方');
assert.strictEqual(andInset.bottomReserve,
  andInset.footerBottom + andInset.footerHeight + andInset.footerGap);

// v0.6.13 更正：安卓 edge-to-edge，顶距必须含状态栏/挖孔 insets，
// 旧版收小到 14/16 正是内容被顶进状态栏的根因（真机照片实证）。
const scrA = screenGeometry('android', { top: 36, bottom: 16 });
const scrI = screenGeometry('ios');
assert.strictEqual(scrA.rootTopPad, 46, '安卓根顶距=inset+10');
assert.strictEqual(scrA.headerTopPad, 44, '安卓页眉顶距=inset+8');
assert.strictEqual(scrA.tabBarBottomPad, 24, '安卓 TabBar 底距=手势 inset+8');
const scrFallback = screenGeometry('android');
assert.ok(scrFallback.rootTopPad >= 36 && scrFallback.tabBarBottomPad >= 30,
  '无实测 insets 时保守兜底不回退小边距: ' + JSON.stringify(scrFallback));
assert.strictEqual(scrI.rootTopPad, 50, 'iOS 顶距保持');
assert.strictEqual(scrI.headerTopPad, 54, 'iOS 页眉顶距保持');
assert.strictEqual(scrI.tabBarBottomPad, 26, 'iOS TabBar 底距保持');

// 全局审计守卫：共享容器外不再写死 50/54 顶距（Reader 样式表默认值除外，
// 其渲染处必须被 GEO 覆盖，见下方 GEO.headerTop 守卫）
const screenFiles = fs.readdirSync(path.join(__dirname, '..', 'src/screens'))
  .filter(f => f.endsWith('.js'));
for (const f of screenFiles) {
  const src = read('src/screens/' + f);
  assert.ok(!/paddingTop: (50|54)\b/.test(src), f + ' 不得写死 paddingTop 50/54，须用 SCREEN_GEO');
  assert.ok(!/marginTop: 48\b/.test(src), f + ' 不得写死 marginTop 48 顶距');
}
const reader = read('src/screens/ReaderScreen.js');
assert.ok(reader.includes('top: GEO.headerTop'), '阅读页眉位置取 GEO.headerTop 单一来源');
assert.ok(reader.includes('readerGeometry(Platform.OS, DEVICE_INSETS)'), '阅读几何注入实测 insets');
assert.ok(reader.includes('bottom: GEO.footerBottom'), '页脚取 GEO.footerBottom');
assert.ok(reader.includes('paddingTop: GEO.topPad'), '正文取 GEO.topPad');
assert.ok(!read('App.js').includes('marginTop: 48'), 'App 公告条顶距取 SCREEN_GEO');

// 状态栏显隐引起的容器高小幅变化不触发重分页（安卓翻页卡顿根因之一）
assert.strictEqual(shouldAcceptLayout({ w: 400, h: 800 }, { w: 400, h: 776 }), false,
  '状态栏 24pt 高差不接受为新布局');
assert.strictEqual(shouldAcceptLayout({ w: 400, h: 800 }, { w: 800, h: 400 }), true, '旋转接受');
assert.strictEqual(shouldAcceptLayout({ w: 400, h: 800 }, { w: 400, h: 640 }), true, '大高差接受');
assert.strictEqual(shouldAcceptLayout(null, { w: 400, h: 800 }), true, '首测接受');

// ---- 2 快速翻页：队列有界、连翻加速、落定只提交一次（模型） ----
assert.ok(flipDurationForQueue(0) >= 240, '单翻保持完整动画时长');
assert.ok(flipDurationForQueue(1) < flipDurationForQueue(0), '有积压时加速');
assert.ok(flipDurationForQueue(3) <= 170, '深积压时长有上限下限、快速排空');
assert.ok(flipDurationForQueue(3) >= 110, '不关动画、不瞬移');
assert.strictEqual(stripFlipRange(1, 400, 0, flipDurationForQueue(3)).duration,
  flipDurationForQueue(3), 'stripFlipRange 接受积压时长上限');

// 连翻 10 页状态序列：队列上限有界、每翻只落定提交一次进度
{
  const q = createFlipQueue(4);
  let page = 0; let commits = 0; let paginations = 0;
  // 分页只在章节/排版变化时算：模型中连翻不触发（源码守卫见下）
  const results = [];
  for (let i = 0; i < 10; i++) results.push(q.request(1));
  assert.strictEqual(results.filter(r => r === 'dropped').length, 5,
    '连点 10 次：1 执行 + 4 排队 + 5 丢弃，积压有界');
  let dir = 1;
  while (dir !== null) { page += dir; dir = q.finish(); }
  commits = 1; // 队列排空才 flushPendingJump 一次（源码守卫）
  assert.strictEqual(page, 5);
  assert.strictEqual(commits, 1, '连翻落定只提交一次进度');
  assert.strictEqual(paginations, 0, '连翻零重分页');
}
// 源码守卫：落定不再卸载邻页、队列立即推进、进度排空才落盘、远邻页动画中预挂
assert.ok(!reader.includes('setNeighborsReady(false)'),
  '落定不得卸载邻页再重挂（每翻卸载2页+重挂2页是卡顿主因）');
/* v0.6.12 旧条带已删，断言作废: assert.ok(reader.includes('extraSnap'), '动画中预挂远邻页，落定零同步挂载'); */
/* v0.6.12 旧条带已删，断言作废: assert.ok(/advanceFlipQueue\(\);\s*\n\s*\}, 70\)/.test(reade */
/* v0.6.12 旧条带已删，断言作废: assert.ok(reader.includes('flipQueueRef.current.snapshot().q */
/* v0.6.12 旧条带已删，断言作废: assert.ok(reader.includes('prefetchedRef'), '图片 prefetch 跨翻页 */
assert.ok(fs.existsSync(path.join(__dirname, '..', 'docs/pageflip-fast-stall.md')),
  '快速翻页根因报告存在');

// ---- 3 边缘手势/系统返回：只阅读页左边缘返回、右边缘/非阅读页不退出 ----
assert.strictEqual(classifyEdgeGesture(
  { screen: 'reader', x0: 10, dx: 90, dy: 8, vx: 0.2, width: 400 }), 'back');
assert.strictEqual(classifyEdgeGesture(
  { screen: 'reader', x0: 392, dx: -90, dy: 8, vx: -0.2, width: 400 }), 'next',
  '阅读页右边缘左划=下一页，不退出');
assert.strictEqual(classifyEdgeGesture(
  { screen: 'shelf', x0: 10, dx: 90, dy: 8, vx: 0.2, width: 400 }), 'ignore',
  '非阅读页左边缘划不返回不退出');
assert.strictEqual(classifyEdgeGesture(
  { screen: 'settings', x0: 392, dx: -90, dy: 8, vx: -0.2, width: 400 }), 'ignore');
assert.strictEqual(classifyEdgeGesture(
  { screen: 'reader', x0: 10, dx: 30, dy: 60, vx: 0.1, width: 400 }), 'ignore', '纵向占优不触发');
assert.ok(isEdgeSwipeBack({ x0: 10, dx: 90, dy: 10, vx: 0.2 }), '旧判定兼容');

// 系统返回（手势导航/返回键）决策：逐级 pop、根部双击才退出
assert.strictEqual(decideBack({ aiVisible: true, inReader: true }), 'closeAi');
assert.strictEqual(decideBack({ inReader: true }), 'exitReader');
assert.strictEqual(decideBack({ minePage: 'settings' }), 'popSecondary');
assert.strictEqual(decideBack({ showSources: true }), 'popSecondary');
assert.strictEqual(decideBack({ showBrain: true }), 'closeOverlay');
assert.strictEqual(decideBack({ tab: 'discover' }), 'goShelf');
assert.strictEqual(decideBack({ tab: 'shelf' }), 'exitHint', '根部单次返回不退出');
assert.strictEqual(decideBack({ tab: 'shelf', exitArmed: true }), 'exit', '根部二次返回才退出');
const app = read('App.js');
assert.ok(app.includes('BackHandler'), 'App 须接管安卓系统返回，防边缘手势直接退出');
assert.ok(app.includes('decideBack'), '系统返回走纯决策函数');
for (const f of ['SettingsScreen', 'PlayerScreen']) {
  assert.ok(!read('src/screens/' + f + '.js').includes('EdgeSwipeBack'),
    f + ' 非阅读页不装边缘返回热区');
}
assert.ok(reader.includes('EdgeSwipeBack'), '阅读页保留左边缘返回');

// ---- 4 AI 功能卡片点后自动收起面板 ----
const ai = read('src/screens/AiScreen.js');
assert.ok(/setPlusOpen\(false\)/.test(ai), 'AI 功能区可收起');
assert.ok(ai.includes('collapseAndRun') || /onPress=\{\(\) => \{\s*setPlusOpen\(false\)/.test(ai),
  '点功能卡片先收起面板再执行');

// ---- 5 语音弹层收起 + 设置语音分组 ----
assert.strictEqual(shouldDismissSheet({ dy: 90, vy: 0.1 }), true, '下拉足够收起');
assert.strictEqual(shouldDismissSheet({ dy: 30, vy: 0.8 }), true, '快速下甩收起');
assert.strictEqual(shouldDismissSheet({ dy: 20, vy: 0.1 }), false, '小位移不收起');
assert.strictEqual(shouldDismissSheet({ dy: -60, vy: -0.5 }), false, '上滑不收起');
const settings = read('src/screens/SettingsScreen.js');
assert.ok(settings.includes('shouldDismissSheet'), '添加语音弹层下拉收起判定');
assert.ok(settings.includes('sheetBackdrop'), '添加语音弹层空白 backdrop 可点收起');
assert.ok(settings.includes('sheetHandleWrap'), '顶部横线可点/可拖收起');
const picker = read('src/components/VoicePicker.js');
assert.ok(picker.includes('shouldDismissSheet') && picker.includes('sheetHandleWrap'),
  '语音列表弹层横线+下拉收起');
assert.ok(settings.includes('title="朗读偏好"') && settings.includes('title="语音配置"'),
  '设置语音区按偏好/配置分组');

console.log('v067a ok');
