// v0.6.6 三项真机反馈回归：
// 1 播客连点重音 2 安卓阅读上下留白/页码重叠 3 图片页翻页闪烁
const assert = require('assert');
const fs = require('fs');
const { createSerialQueue, decidePodcastTap } = require('../src/core/audioGate');
const { readerGeometry, pageCapacity, paginateChapter } = require('../src/core/pagination');
const { readerImageKey, snapshotImageUris } = require('../src/core/readerImage');

(async () => {
  // ---- 1 连点序列：同节目连点 3 次只建 1 个实例（播→停→播）----
  assert.strictEqual(decidePodcastTap(null, false, 'a'), 'load');
  assert.strictEqual(decidePodcastTap('a', true, 'a'), 'pause');
  assert.strictEqual(decidePodcastTap('a', false, 'a'), 'resume');
  assert.strictEqual(decidePodcastTap('a', true, 'b'), 'load');

  const q = createSerialQueue();
  let now = null; let playing = false; let created = 0; const order = [];
  const tap = id => q.run(async () => {
    const act = decidePodcastTap(now, playing, id);
    order.push(act + ':' + id);
    if (act === 'load') {
      await new Promise(r => setTimeout(r, 15)); // 模拟 createAsync 慢加载
      created++; now = id; playing = true;
    } else if (act === 'pause') playing = false;
    else playing = true;
  });
  await Promise.all([tap('a'), tap('a'), tap('a')]); // 加载未完成时连点
  assert.strictEqual(created, 1, '连点同节目只能创建一个 Sound');
  assert.deepStrictEqual(order, ['load:a', 'pause:a', 'resume:a']);
  assert.strictEqual(playing, true);

  // 快速切不同节目：串行执行，后点的不被先点覆盖，最终只剩最后一期
  const q2 = createSerialQueue();
  let now2 = null; const unloaded = [];
  const load = id => q2.run(async () => {
    if (now2) unloaded.push(now2);
    await new Promise(r => setTimeout(r, id === 'x' ? 20 : 1)); // 先点慢、后点快
    now2 = id;
  });
  await Promise.all([load('x'), load('y')]);
  assert.strictEqual(now2, 'y');
  assert.deepStrictEqual(unloaded, ['x'], '切换先卸载旧实例');

  // 加载中点暂停：排队在加载后执行，不会被加载完成反超成播放
  const q3 = createSerialQueue();
  let playing3 = false;
  const p1 = q3.run(async () => { await new Promise(r => setTimeout(r, 15)); playing3 = true; });
  const p2 = q3.run(async () => { playing3 = false; });
  await Promise.all([p1, p2]);
  assert.strictEqual(playing3, false);

  // 队列中一项抛错不堵死后续
  const q4 = createSerialQueue();
  await assert.rejects(q4.run(async () => { throw new Error('boom'); }));
  assert.strictEqual(await q4.run(async () => 42), 42);

  // App/TTS 源码守卫：播客走串行队列、TTS createAsync 后复查 token
  const app = fs.readFileSync('App.js', 'utf8');
  assert.ok(app.includes('createSerialQueue'), 'App 播客操作须串行化');
  assert.ok(app.includes('decidePodcastTap'), 'App 须按最新 ref 决策连点');
  const tts = fs.readFileSync('src/core/tts.js', 'utf8');
  assert.ok(/createAsync[\s\S]{0,400}token !== playToken/.test(tts),
    'TTS 加载完成须复查 token，作废实例立即卸载防重音');

  // ---- 2 安卓几何：容器已在系统栏内，上下留白收小；页脚与正文同源 ----
  const ios = readerGeometry('ios');
  const and = readerGeometry('android');
  assert.ok(and.topPad <= 36, '安卓 topPad 不再叠加 iOS 刘海区留白: ' + and.topPad); // v0.6.8 页眉进几何后 32
  assert.ok(and.footerBottom >= 16, '安卓页脚留手势区不切底(v0.6.8 推翻 v0.6.6 的 10): ' + and.footerBottom);
  assert.ok(ios.topPad >= 70, 'iOS 保持刘海区留白');
  for (const g of [ios, and]) {
    assert.strictEqual(g.bottomReserve, g.footerBottom + g.footerHeight + g.footerGap,
      'bottomReserve 必须由页脚几何导出，正文末行与页码留间隙');
    assert.ok(g.footerGap >= 8, '末行与页码间隙 >=8');
  }
  // 分页容量按几何算且留安全行：正文高度不侵入页脚区
  const cap = pageCapacity(800, 18, 1.75, and);
  const linePx = 18 * 1.75;
  assert.ok(cap.linesPerPage * linePx <= 800 - and.topPad - and.bottomReserve + 0.001);
  assert.ok(Number.isInteger(cap.linesPerPage), '容量取整行，分数行不压页脚');

  // 标题段实际占高（大字号+1.25 行高+marginTop18）计入分页，不再溢出压页码
  const paras = ['第一章 标题', ...Array.from({ length: 30 }, (_, i) => '正文段落' + i + '。'.repeat(20))];
  const pages = paginateChapter(paras, {
    charsPerLine: 18, linesPerPage: 10, firstPageLines: 10,
    paraGapLines: 14 / linePx, linePx,
  });
  const first = pages[0].items;
  assert.ok(first.length < 10, '标题占高计入后首页不再塞满溢出');

  // ---- 3 图片稳定 key + 邻页预取清单 ----
  assert.strictEqual(readerImageKey(5, 'a.jpg'), readerImageKey(5, 'a.jpg'));
  assert.notStrictEqual(readerImageKey(5, 'a.jpg'), readerImageKey(6, 'a.jpg'));
  const snap = { items: [{ para: 1, text: '\u0001IMG:x.jpg' }, { para: 2, text: '字' }],
    dualItems: [{ para: 3, text: '\u0001IMG:y.jpg' }] };
  assert.deepStrictEqual(snapshotImageUris([snap, snap], 'file:///img/'),
    ['file:///img/x.jpg', 'file:///img/y.jpg'], '邻页图片预取去重');
  const reader = fs.readFileSync('src/screens/ReaderScreen.js', 'utf8');
  assert.ok(reader.includes('fadeDuration={0}'), '阅读图片关安卓默认淡入');
  assert.ok(reader.includes('Image.prefetch'), '邻页图片提前预加载');
  assert.ok(reader.includes('readerGeometry'), '阅读页用平台几何单一来源');

  // 版本
  const appJson = JSON.parse(fs.readFileSync('app.json', 'utf8'));
  assert.strictEqual(appJson.expo.version, '0.6.11');
  assert.strictEqual(appJson.expo.android.versionCode, 71);
  assert.strictEqual(appJson.expo.ios.buildNumber, '71');
  console.log('v066 ok');
})().catch(e => { console.error(e); process.exit(1); });
