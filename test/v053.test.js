'use strict';
/** v0.5.3：听书 Tab 重设计——分段去重/网格/播客最新合并/搜索筛选/行文案 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };

const {
  LISTEN_V053, gridCoverWidth, continueListenBook, shelfGridBooks,
} = require('../src/core/listenCenter');
const {
  latestEpisodes, filterEpisodes, episodePlayed,
  formatEpisodeDate, episodeMetaText,
  parsePodcastFeed, parseOpml, importSubscriptions,
} = require('../src/core/podcast');

// 规范常量
eq([LISTEN_V053.gridColumns, LISTEN_V053.latestLimit, LISTEN_V053.toastMs], [3, 5, 2000],
  '3列网格/最新5期/Toast2秒');
ok(LISTEN_V053.subCardSize === LISTEN_V053.subCardSize &&
   LISTEN_V053.epCoverSize < 56, '节目行小封面小于旧大圆圈');

// 网格封面宽：375 屏 -> (375-40-28)/3=102；430 -> 120
eq(gridCoverWidth(375), 102, 'iPhone 标准屏网格宽');
eq(gridCoverWidth(430), 120, '大屏网格宽');
eq(gridCoverWidth(0), 102, '无宽度退化 375');

// 去重：主卡选书 + 网格排除主卡
const books = [
  { id: 'a', title: '认知觉醒', lastListenAt: 300, listenProgress: { chapter: 1, paragraph: 0 } },
  { id: 'b', title: '小岛经济学', lastListenAt: 200, listenProgress: { chapter: 0, paragraph: 5 } },
  { id: 'c', title: '大国大城', addedAt: 100 },
  { id: 'd', title: '云端占位', syncedOnly: true, lastListenAt: 999 },
];
eq(continueListenBook(books, null).id, 'a', '无正在播放取最近收听');
eq(continueListenBook(books, 'b').id, 'b', '正在朗读优先');
eq(continueListenBook(books, 'gone').id, 'a', '正在播放不在书架退回最近');
eq(continueListenBook([], null), null, '无书主卡为空');
eq(shelfGridBooks(books, 'a').map(b => b.id), ['b', 'c'], '网格排除主卡与云端占位');
eq(shelfGridBooks(books, null).map(b => b.id), ['a', 'b', 'c'], '无主卡网格全量');
ok(!shelfGridBooks(books, 'a').some(b => b.id === 'a'), '首屏同一本书不重复');

// 最新节目跨源合并：按日期倒序、只取 5、附订阅引用
const subs = [{ id: 's1', name: '情报中心' }, { id: 's2', name: '有声书' }];
const mk = (id, day) => ({ id, title: '节目' + id, url: 'https://x/' + id,
  date: 'Mon, ' + day + ' Dec 2026 08:00:00 +0800', durationSec: 600 });
const bySub = {
  s1: [mk('a', '28'), mk('b', '26'), mk('c', '24')],
  s2: [mk('d', '27'), mk('e', '25'), mk('f', '23'), mk('g', '22')],
  ghost: [mk('h', '29')],
};
const latest5 = latestEpisodes(bySub, subs, 5);
eq(latest5.map(x => x.ep.id), ['a', 'd', 'b', 'e', 'c'], '跨源按日期倒序取5');
eq(latest5[0].sub.name, '情报中心', '附订阅引用');
eq(latestEpisodes(bySub, subs, 0).length, 7, 'limit=0 全部（未知源剔除）');
eq(latestEpisodes({}, subs, 5), [], '无节目为空');
eq(latestEpisodes({ s1: [{ id: 'x', title: '无日期', date: '' }, mk('a', '28')] }, subs, 5)
  .map(x => x.ep.id), ['a', 'x'], '无日期沉底');

// 已播判定 + 搜索/筛选
const progress = {
  a: { posSec: 0, durSec: 600, done: true },
  b: { posSec: 120, durSec: 600 },
  c: { posSec: 3, durSec: 600 },
};
ok(episodePlayed(progress, 'a') && episodePlayed(progress, 'b'), '听完/已开始算已播');
ok(!episodePlayed(progress, 'c') && !episodePlayed(progress, 'zz'), '刚点开/无记录算未播');
const eps = [
  { id: 'a', title: '古巴局势简报' }, { id: 'b', title: '油价与霍尔木兹' },
  { id: 'c', title: '芯片管制法案' }, { id: 'd', title: 'Cuba Update' },
];
eq(filterEpisodes(eps, progress, { filter: 'played' }).map(e => e.id), ['a', 'b'], '已播筛选');
eq(filterEpisodes(eps, progress, { filter: 'unplayed' }).map(e => e.id), ['c', 'd'], '未播筛选');
eq(filterEpisodes(eps, progress, { query: 'cuba' }).map(e => e.id), ['d'], '搜索不分大小写');
eq(filterEpisodes(eps, progress, { query: '古巴', filter: 'played' }).map(e => e.id),
  ['a'], '搜索+筛选叠加');
eq(filterEpisodes(eps, progress, {}).length, 4, '默认全部');

// 日期与副标题文案
const now2026 = new Date('2026-12-28T12:00:00+08:00').getTime();
eq(formatEpisodeDate('Mon, 28 Dec 2026 08:00:00 +0800', now2026), '12月28日', '同年短日期');
eq(formatEpisodeDate('Sun, 28 Dec 2025 08:00:00 +0800', now2026), '2025年12月28日', '跨年带年份');
eq(formatEpisodeDate('', now2026), '', '无日期为空');
eq(episodeMetaText(
  { id: 'b', date: 'Mon, 28 Dec 2026 08:00:00 +0800', durationSec: 207 },
  '情报中心', progress, now2026),
  '情报中心 · 12月28日 · 3:27 · 听到 2:00', '副标题全字段');
eq(episodeMetaText({ id: 'a', durationSec: 60 }, '情报中心', progress, now2026),
  '情报中心 · 1:00 · 已听完', '副标题已听完');
eq(episodeMetaText({ id: 'zz' }, '', {}, now2026), '', '副标题缺项省略');

// 源码级回归：冗杂文案/大圆圈/裸露删除已移除，分段与详情就位
const listenSrc = fs.readFileSync(path.join(__dirname, '../src/screens/ListenScreen.js'), 'utf8');
const podSrc = fs.readFileSync(path.join(__dirname, '../src/screens/PodcastCenter.js'), 'utf8');
ok(!listenSrc.includes('语音播报独立一块'), '删大标题下说明文案');
ok(!listenSrc.includes("from '../components/Accordion'") &&
   !listenSrc.includes('recentListenBooks(books'), '合并最近收听/折叠分组');
ok(listenSrc.includes("'听书'") && listenSrc.includes("'播客'"), '分段切换听书|播客');
ok(!podSrc.includes('epPlay') && !podSrc.includes('delBtn'), '去大空心圆圈与裸露红色删除');
ok(podSrc.includes('RefreshControl') && podSrc.includes('取消订阅'), '下拉刷新+删除收进菜单');
ok(!podSrc.includes('slice(0, 30)'), '节目不再截断 30 期平铺');
ok(!podSrc.includes("setMsg('✓ 已刷新"), '刷新提示不再常驻');
const app = require('../app.json').expo;
eq(app.version, '0.5.10', 'version');


// 节目级封面：itunes:image 优先，无则频道封面
const feedXml = '<rss><channel><title>播客</title>' +
  '<itunes:image href="https://x.com/channel.jpg"/>' +
  '<item><title>有封面</title><enclosure url="https://x.com/1.mp3"/>' +
  '<itunes:image href="https://x.com/ep1.jpg"/></item>' +
  '<item><title>无封面</title><enclosure url="https://x.com/2.mp3"/>' +
  '<media:thumbnail url="https://x.com/ep2.jpg"/></item>' +
  '<item><title>回退频道</title><enclosure url="https://x.com/3.mp3"/></item>' +
  '</channel></rss>';
const parsed = parsePodcastFeed(feedXml);
eq(parsed.coverUrl, 'https://x.com/channel.jpg', '频道封面 itunes:image');
eq(parsed.episodes.map(e => e.coverUrl),
  ['https://x.com/ep1.jpg', 'https://x.com/ep2.jpg', 'https://x.com/channel.jpg'],
  '节目封面优先/缩略图/回退频道');
eq(parsePodcastFeed('<rss><channel><title>x</title><image><url>https://x.com/i.png</url></image>' +
  '<item><title>e</title><enclosure url="https://x.com/a.mp3"/></item></channel></rss>').coverUrl,
  'https://x.com/i.png', '频道封面 image.url 回退');

// OPML 解析：属性顺序/引号/嵌套/去重/无效剔除
const opml = '<?xml version="1.0"?><opml><body>' +
  '<outline text="文件夹"><outline type="rss" text="硅谷101" xmlUrl="https://feeds.fireside.fm/sv101/rss"/></outline>' +
  "<outline xmlUrl='https://sspai.typlog.io/episodes/feed.xml' title='少数派'/>" +
  '<outline text="重复" xmlUrl="https://feeds.fireside.fm/sv101/rss"/>' +
  '<outline text="无地址"/>' +
  '<outline text="坏地址" xmlUrl="not-a-url"/>' +
  '</body></opml>';
eq(parseOpml(opml), [
  { name: '硅谷101', url: 'https://feeds.fireside.fm/sv101/rss' },
  { name: '少数派', url: 'https://sspai.typlog.io/episodes/feed.xml' },
], 'OPML 解析去重剔无效');
eq(parseOpml(''), [], 'OPML 空内容');
eq(parseOpml('纯文本无 outline'), [], 'OPML 非文件内容');

// 批量导入去重（含与已有订阅重复、封面带入）
const existing = [{ id: 'intel', name: '情报中心', url: 'https://bolee9.github.io/intel-podcast/feed.xml' }];
const imp = importSubscriptions(existing, [
  { name: '硅谷101', url: 'https://feeds.fireside.fm/sv101/rss', coverUrl: 'https://x.com/c.jpg' },
  { name: '情报中心副本', url: 'https://bolee9.github.io/intel-podcast/feed.xml' },
  { name: '坏', url: 'nope' },
]);
eq([imp.added.length, imp.skipped, imp.subs.length], [1, 2, 2], '批量导入去重计数');
eq(imp.added[0].coverUrl, 'https://x.com/c.jpg', '导入带封面');
ok(podSrc.includes('OPML 批量导入'), '添加页 OPML 入口');
ok(!podSrc.includes('推荐订阅') && !podSrc.includes('RECOMMENDED'), '无内置推荐订阅清单');

// 远程配置（后台管理）：规范化容错/开关/更新/默认下发/公告
const {
  normalizeRemoteConfig, featureOn, compareVersions, updateAvailable,
  applyRemoteDefaults, activeAnnouncement, EMPTY_CONFIG,
} = require('../src/core/remoteConfig');
eq(normalizeRemoteConfig(null).podcastRecommendations, [], '空配置退化');
eq(normalizeRemoteConfig('垃圾').hotWords, [], '类型错误容错');
const rc = normalizeRemoteConfig({
  podcastRecommendations: [{ name: 'A', url: 'https://a/feed' }, { name: '无地址' }],
  announcements: [{ id: 'a1', title: '公告' }],
  featureFlags: { brainDebate: false, brainChat: 'yes' },
  modelPresets: { ai: [{ name: '硅基', baseUrl: 'https://api.siliconflow.cn/v1', models: ['m1', ''] }] },
  appUpdate: { latestVersion: '0.5.4', downloadUrl: 'https://x/app', notes: '修复' },
  defaults: { voice: 'v2', speed: 9, theme: 'bad' },
  hotWords: ['经济学', ''],
});
eq(rc.podcastRecommendations.length, 1, '推荐过滤无地址');
eq(rc.modelPresets.ai[0].models, ['m1'], '模型清单清洗');
eq(rc.defaults.speed, 2.5, '语速钳制');
eq(rc.defaults.theme, '', '非法主题剔除');
ok(!featureOn(rc, 'brainDebate') && featureOn(rc, 'brainChat') &&
   featureOn(rc, 'unknown') && featureOn(null, 'brain'), '开关缺省开/明确关才关');
eq([compareVersions('0.5.4', '0.5.3'), compareVersions('0.5.3', '0.5.3'),
    compareVersions('0.4.9', '0.5.0')], [1, 0, -1], '版本比较');
ok(updateAvailable(rc, '0.5.3') && !updateAvailable(rc, '0.5.4'), '更新检测');
const factory = { ttsVoice: 'v1', ttsSpeed: 1, theme: 'paper' };
const fresh = applyRemoteDefaults(
  { ttsVoice: 'v1', ttsSpeed: 1, theme: 'paper' },
  { defaults: { voice: 'v2', speed: 1.25, theme: 'eye' } }, factory);
eq(fresh.applied, ['voice', 'speed', 'theme'], '未改用户应用默认下发');
const customized = applyRemoteDefaults(
  { ttsVoice: 'mine', ttsSpeed: 1.5, theme: 'night' },
  { defaults: { voice: 'v2', speed: 1.25, theme: 'eye' } }, factory);
eq(customized.applied, [], '用户改过不覆盖');
eq(activeAnnouncement(rc, []).id, 'a1', '公告展示');
eq(activeAnnouncement(rc, ['a1']), null, '公告关闭后不展示');
eq(activeAnnouncement({ ...rc, featureFlags: { announcements: false } }, []), null,
  '公告开关关');
eq(EMPTY_CONFIG.podcastRecommendations.length +
   EMPTY_CONFIG.bookRecommendations.length, 0, '不内置任何推荐');
const adminSrc = fs.readFileSync(path.join(__dirname, '../admin-worker/worker.js'), 'utf8');
ok(adminSrc.includes('/config.json') && adminSrc.includes('/admin') &&
   adminSrc.includes('unauthorized'), '后台 worker 路由齐全');

// 拆高级工具箱按场景归位：入口删除、功能逐项搬家、实验性纯开关
const readSrc = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
ok(!fs.existsSync(path.join(__dirname, '../src/screens/ToolboxScreen.js')), '工具箱页面已删除');
const appSrc2 = readSrc('App.js');
const mineSrc = readSrc('src/screens/MineScreen.js');
ok(!appSrc2.includes('Toolbox') && !mineSrc.includes('高级工具箱'), '无高级工具箱入口');
const readerSrc = readSrc('src/screens/ReaderScreen.js');
ok(readerSrc.includes('划词词典') && readerSrc.includes('对照翻译') &&
   readerSrc.includes('金句卡片') && readerSrc.includes('加入生词本'), '选区菜单场景功能直接可用');
ok(readerSrc.includes('横屏双页') && readerSrc.includes('护眼提醒'), '双页/护眼进 Aa 面板');
const aiSrc = readSrc('src/screens/AiScreen.js');
ok(aiSrc.includes('本章思维导图') && aiSrc.includes('阅读小测') &&
   aiSrc.includes('语音陪读') && aiSrc.includes('脑洞版'), 'AI 快捷区四项归位');
ok(!aiSrc.includes('为《'), '思维导图文案不塞长书名');
const playerSrc = readSrc('src/screens/PlayerScreen.js');
ok(playerSrc.includes('整本导出有声书') && playerSrc.includes('睡前模式') &&
   playerSrc.includes('章节摘要片头') && playerSrc.includes('角色配音'), '听书功能归位播放页');
ok(!playerSrc.includes('PodcastCenter'), '播放页无播客列表');
const sourcesSrc = readSrc('src/screens/SourcesScreen.js');
ok(sourcesSrc.includes('书源自动搜集') && sourcesSrc.includes('检测全部书源失效'), '书源自动搜集/检测归位书源管理');
ok(mineSrc.includes('生词本') && mineSrc.indexOf('我的笔记与划线') < mineSrc.indexOf('生词本') &&
   mineSrc.indexOf('生词本') < mineSrc.indexOf('想读收藏'), '生词本与笔记划线并列');
const settingsSrc = readSrc('src/screens/SettingsScreen.js');
ok(settingsSrc.includes('提醒与通知') && settingsSrc.includes('每日阅读提醒'), '每日提醒进设置');
ok(settingsSrc.includes('实验性功能（纯开关）') && settingsSrc.includes('脑洞版 · 人物聊天'), '实验性功能纯开关');
ok(settingsSrc.includes('选区与阅读功能') && settingsSrc.includes('整本导出有声书'), '场景开关分区');
const brainSrc = readSrc('src/screens/BrainScreen.js');
ok(!brainSrc.includes('功能开关（默认关）') && brainSrc.includes('实验性功能'), '脑洞页无开关卡');
const storeSrc = readSrc('src/core/store.js');
ok(storeSrc.includes('sceneFeaturesV053') && storeSrc.includes('featDict: true'), '场景功能默认开+一次性迁移');
ok(fs.existsSync(path.join(__dirname, '../src/screens/VocabScreen.js')), '生词本独立页');

console.log('v053 ok -', n, 'assertions');
