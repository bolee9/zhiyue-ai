'use strict';
/** v0.6.8 f 组回归：导航返回一次到位 / 转场不透明无叠影 / 订阅封面不闪空白。
 * 背景（真机录屏）：播放历史点返回一次先回「AI 生成」页、第二次才回正常界面；
 * 页面转场两页半透明叠加；返回播客页订阅封面短暂空白。
 * 注：AI 生成 0 期经用户确认是其自行清空，非数据丢失，本组只保留旧节目
 * 归一兼容与进详情/切视图 reload 的小改进，不做防空覆盖。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const gen = require('../src/core/podcastGen');

let n = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); n++; };
const eq = (a, b, msg) => { assert.strictEqual(a, b, msg); n++; };
const readSrc = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const listenSrc = readSrc('src/screens/ListenScreen.js');
const podSrc = readSrc('src/screens/PodcastCenter.js');
const coverSrc = readSrc('src/components/BookCover.js');

/* ---------- 1 导航：nonce 只消费一次，返回一次到位 ---------- */
{
  const gate = gen.createOnceNonceGate();
  eq(gate(null), false, '空 nonce 不触发');
  eq(gate(0), false, '0 nonce 不触发');
  eq(gate(1000), true, '新 nonce 首次放行（生成完成跳 AI 生成详情）');
  eq(gate(1000), false, '同一 nonce 重挂载不再触发（历史返回不回 AI 生成）');
  eq(gate(1000), false, '同一 nonce 切 Tab 回来也不再触发');
  eq(gate(2000), true, '新一次生成完成的新 nonce 照常放行');
  eq(gate(2000), false, '新 nonce 同样只消费一次');

  // 两消费方各持 gate：ListenScreen 与 PodcastCenter 互不抢消费
  const gateListen = gen.createOnceNonceGate();
  const gatePod = gen.createOnceNonceGate();
  eq(gateListen(3000), true, 'ListenScreen 消费切分段');
  eq(gatePod(3000), true, 'PodcastCenter 仍可消费开详情');
  eq(gateListen(3000), false);
  eq(gatePod(3000), false);

  // 导航状态机模拟：播客首页 -> 历史 -> 返回一次 = 播客首页（不经 AI 生成）
  const podGate = gen.createOnceNonceGate();
  let detail = null; // PodcastCenter detail
  const onGeneratedFocus = nonce => {
    if (podGate(nonce)) detail = { type: 'generated' };
  };
  onGeneratedFocus(5000); // 生成完成跳详情
  eq(detail.type, 'generated', '生成完成进 AI 生成详情');
  detail = null; // 用户返回播客首页
  // 进历史再返回：覆盖层关闭、PodcastCenter 不重挂载；即便重挂载
  // effect 拿旧 nonce 再跑，gate 也不放行
  onGeneratedFocus(5000);
  eq(detail, null, '历史返回后不被旧 nonce 送回 AI 生成，一次到位');
  onGeneratedFocus(6000); // 又生成一期
  eq(detail.type, 'generated', '新生成仍能跳详情');
}
ok(podSrc.includes('generatedFocusGate(generatedFocus.nonce)'),
  'PodcastCenter 生成跳转过 gate');
ok(listenSrc.includes('historyFocusGate(historyFocus.nonce)'),
  'ListenScreen 历史跳转过 gate（切 Tab 不自动重开历史）');
ok(listenSrc.includes('generatedFocusGate(generatedFocus.nonce)'),
  'ListenScreen 生成跳转过 gate');
ok(listenSrc.includes('setShowHistory(false);\n      switchView'),
  '生成跳转先关历史覆盖层再切播客分段');
ok(listenSrc.includes("view === 'podcast' ? '‹ 播客' : '‹ 听书'"),
  '历史返回文案按来源视图，从哪进回哪');

/* ---------- 2 转场：覆盖层不透明、底层常驻、隐藏视图不叠加 ---------- */
ok(!listenSrc.includes('{showHistory ? ('),
  '历史页不再三元切换卸载底层双视图');
ok(listenSrc.includes('{showHistory && (') &&
   listenSrc.includes('styles.historyOverlay'),
  '历史页为覆盖层，底层常驻');
ok(/historyOverlay: \{[^}]*position: 'absolute'[^}]*backgroundColor: COLORS\.paper[^}]*zIndex: 10/.test(listenSrc),
  '历史覆盖层全屏不透明（paper 底 + zIndex）');
ok(listenSrc.includes("pointerEvents={showHistory ? 'none' : 'auto'}"),
  '历史打开时底层不接收触摸');
ok(listenSrc.includes('hiddenView: { display: \'none\' }'),
  '隐藏视图 display none（非 opacity 0）');
ok(listenSrc.includes("pointerEvents={view === 'listen' ? 'auto' : 'none'}") &&
   listenSrc.includes("pointerEvents={view === 'podcast' ? 'auto' : 'none'}"),
  '双视图隐藏时 pointerEvents none');
ok(!/opacity:\s*0[,}]/.test(listenSrc) && !/opacity:\s*0[,}]/.test(podSrc),
  '两页无 opacity 0 隐藏（无半透明叠影来源）');
ok(!podSrc.includes('LayoutAnimation.configureNext') &&
   !/LayoutAnimation,/.test(podSrc),
  'PodcastCenter 去 LayoutAnimation 透明度动画');
ok(/root: \{ flex: 1, backgroundColor: COLORS\.paper \}/.test(podSrc),
  '播客页根容器不透明');
ok(podSrc.includes('hiddenHeader: { display: \'none\' }') &&
   podSrc.includes('residentHeaders'),
  '首页/详情表头双常驻只改显隐');
ok(podSrc.includes("pointerEvents={detail ? 'auto' : 'none'}") &&
   podSrc.includes("pointerEvents={detail ? 'none' : 'auto'}"),
  '隐藏表头 pointerEvents none');

/* ---------- 3 封面：兜底常驻底层、缓存、URL 变化不空白 ---------- */
ok(podSrc.includes('function StableCover'),
  '订阅/生成封面统一 StableCover');
ok(podSrc.includes("cache: 'force-cache'") && podSrc.includes('fadeDuration={0}'),
  '封面 force-cache + 无淡入');
ok(podSrc.includes('podcastAvatarText(name)'),
  '封面首字兜底在底层常驻');
ok(podSrc.includes('underUri') && podSrc.includes("key={'under-' + underUri}"),
  '封面 URL 变化时旧图保留作底图');
ok(podSrc.includes('onError={() => setFailedUri(uri)}'),
  '封面加载失败回落首字兜底不空白');
ok(podSrc.includes('fallback={specCard}'),
  'AI 生成封面规格卡作兜底底层');
ok(podSrc.includes('useState(lastSubs)') &&
   podSrc.includes('useState(lastGenerated)'),
  '重挂载先用模块缓存上屏，不闪 spinner/0 期');
ok(podSrc.includes('AUTO_FETCH_THROTTLE_MS'),
  '自动拉取节流，重挂载不重拉引发封面更新闪烁');
ok(coverSrc.includes('fadeDuration={0}') &&
   coverSrc.includes("cache: 'force-cache'") &&
   coverSrc.indexOf('styles.inner') < coverSrc.indexOf('styles.realCover'),
  '书封面生成式底层 + 真实封面盖上层，无淡入');

/* ---------- 4 旧节目归一兼容（小改进，非数据丢失修复） ---------- */
{
  // v0.6.6 形状
  const v066 = { id: 'gen-1', title: '《故事经济学》第一章', url: 'file:///g1.mp3',
    script: [{ speaker: 'A', text: '开场' }], bookTitle: '故事经济学',
    chapterTitle: '第一章', modeLabel: 'MOSS-TTSD 双人对话',
    createdAt: new Date(2026, 11, 30).getTime(), durationSec: 660 };
  const rows = gen.generatedEpisodeRows([v066], {}, null);
  eq(rows.length, 1, 'v0.6.6 旧节目能被列表读出');
  eq(rows[0].title, '《故事经济学》第一章');
  eq(rows[0].durationLabel, '约 11 分钟');
  eq(rows[0].ep.synthMode, 'moss', '旧 modeLabel 归一 synthMode');
  ok(rows[0].hostsLabel.includes('×'), '旧节目补双主播');

  // 圆桌会简形状（无 bookTitle/hosts/coverSpec）
  const rt = { id: 'roundtable-1', title: '圆桌会：测试', url: 'file:///r.mp3',
    script: [], modeLabel: '圆桌会转播客', createdAt: 1000, durationSec: 300 };
  eq(gen.generatedEpisodeRows([rt], {}, null).length, 1, '圆桌会旧节目不丢');

  // 缺 id/url/title 的残缺旧数据也显示，不丢弃
  const broken = [{ bookTitle: '残缺书', chapterTitle: '第二章' }, {}, null, 'x'];
  const brows = gen.generatedEpisodeRows(broken, {}, null);
  eq(brows.length, 2, '残缺对象保留、非对象过滤');
  eq(brows[0].title, '《残缺书》第二章', '缺 title 用书名+章名拼');
  ok(brows[0].id.startsWith('gen-legacy-'), '缺 id 派生稳定 id');
  eq(brows[0].id, gen.normalizeGeneratedEpisode(broken[0]).id,
    '派生 id 稳定（列表 key/进度不漂移）');
  eq(brows[1].title, '未命名节目', '全缺字段显示未命名不崩');

  // 别名字段
  const alias = gen.normalizeGeneratedEpisode({
    epId: 'e9', name: '别名期', audioUrl: 'file:///a.mp3',
    bookName: '别名书', scopeLabel: '第三章', coverUrl: 'file:///c.jpg',
    durSec: 120, created_at: '2026-12-30T00:00:00' });
  eq(alias.id, 'e9'); eq(alias.title, '别名期');
  eq(alias.url, 'file:///a.mp3'); eq(alias.bookTitle, '别名书');
  eq(alias.chapterTitle, '第三章'); eq(alias.coverUri, 'file:///c.jpg');
  eq(alias.durationSec, 120); ok(alias.createdAt > 0, '字符串日期归一');

  // 存储写坏成非数组不崩
  eq(gen.generatedEpisodeRows(null, {}, null).length, 0);
  eq(gen.generatedEpisodeRows({ a: 1 }, {}, null).length, 0);
  eq(gen.generatedEpisodeRows(undefined, null, null).length, 0);
}
ok(podSrc.includes('Array.isArray(list) ? list : []'),
  'reloadGenerated 非数组存储不崩');
ok(podSrc.includes('if (active) reloadGenerated()') &&
   listenSrc.includes("active={view === 'podcast' && !showHistory}"),
  '切到播客视图强制 reload 生成列表');
ok(podSrc.includes('reloadGenerated(); setDetail({ type: \'generated\''),
  '进 AI 生成详情前 reload（genCard 入口）');

console.log('v068f ok (' + n + ' assertions)');
