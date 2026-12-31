'use strict';
/** v0.6.8 第三批单测：9「我的」页改版 + 10 阅读栏八项 + 收尾版本号。
 * 纯逻辑 core/readerBar 全覆盖 + 关键接线源码断言（防入口被删/回退）。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const bar = require('../src/core/readerBar');

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.strictEqual(a, b, m); n++; };
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

/* ---- 9 我的页：账号/同步/备份状态如实显示 ---- */
let st = bar.mineStatusModel({});
eq(st.loggedIn, false); eq(st.title, '点击登录', '未登录显示点击登录');
ok(st.syncText.includes('未登录')); eq(st.backupText, '尚未备份', '无备份如实显示');
st = bar.mineStatusModel({ email: 'a@b.com', lastSyncAt: 0, driveConnected: true, lastBackupAt: 0 });
eq(st.title, 'a@b.com'); eq(st.avatarText, 'A');
ok(st.syncText.includes('尚未同步')); ok(st.backupText.includes('尚未备份'));
const ts = new Date(2026, 11, 31, 9, 5).getTime();
st = bar.mineStatusModel({ email: 'a@b.com', lastSyncAt: ts, lastBackupAt: ts });
ok(st.syncText.includes('12月31日 09:05'), '上次同步时间: ' + st.syncText);
ok(st.backupText.includes('12月31日 09:05'), '上次备份时间: ' + st.backupText);
eq(bar.formatStamp(0), '');

/* ---- 9 每日目标环 ---- */
let ring = bar.goalRingModel(0, 30);
eq(ring.ratio, 0); eq(ring.remainingMin, 30); eq(ring.reached, false);
ring = bar.goalRingModel(900, 30);
eq(ring.percent, 50); eq(ring.remainingMin, 15);
ring = bar.goalRingModel(3600, 30);
eq(ring.ratio, 1, '超目标环封顶'); eq(ring.reached, true); eq(ring.remainingMin, 0);
eq(bar.goalRingModel(600, 0).percent, 33, '目标非法回落30分钟');

/* ---- 10a 进度刻度 + 拖动预览 ---- */
eq(bar.chapterTicks(1).length, 1);
eq(bar.chapterTicks(0).length, 0);
let ticks = bar.chapterTicks(5);
eq(ticks.length, 5); eq(ticks[0], 0); eq(ticks[4], 1); eq(ticks[2], 0.5);
ticks = bar.chapterTicks(500, 40);
eq(ticks.length, 40, '章多采样封顶40'); eq(ticks[39], 1);
let pv = bar.chapterPreview([1000, 3000, 1000], 0.5);
eq(pv.index, 1); eq(pv.percent, 20, '按字数累计百分比');
pv = bar.chapterPreview([1000, 3000, 1000], 1);
eq(pv.index, 2); eq(pv.percent, 80);
pv = bar.chapterPreview([], 0.5); eq(pv.index, 0); eq(pv.percent, 0);
pv = bar.chapterPreview([0, 0, 0], 1); eq(pv.percent, 100, '无字数按章数');

/* ---- 10c Aa 预设 ---- */
eq(bar.AA_PRESETS.length, 3, '固定三套预设');
eq(bar.matchAaPreset({ fontSize: 19, lineHeight: 1.75, marginH: 22 }, null), 'comfort');
eq(bar.matchAaPreset({ fontSize: 17, lineHeight: 1.6, marginH: 18 }, null), 'compact');
eq(bar.matchAaPreset({ fontSize: 22, lineHeight: 1.9, marginH: 26 }, null), 'large');
eq(bar.matchAaPreset({ fontSize: 20, lineHeight: 1.8, marginH: 24 }, null), 'custom',
  '不匹配标识当前自定义');
const mine = { fontSize: 20, lineHeight: 1.8, marginH: 24 };
eq(bar.matchAaPreset(mine, mine), 'mine', '我的预设匹配');
eq(bar.matchAaPreset({ fontSize: 19, lineHeight: 1.75, marginH: 22 },
  { fontSize: 19, lineHeight: 1.75, marginH: 22 }), 'comfort', '固定套优先于我的预设');
const snap = bar.snapshotAaPreset({ fontSize: 20, lineHeight: 1.8, marginH: 24, theme: 'night' });
eq(snap.fontSize, 20); ok(!('theme' in snap), '预设只存字号/行距/边距');
eq(bar.snapshotAaPreset({}).fontSize, 19, '非法回落舒适');

/* ---- 10d/10e v0.6.12：左侧亮度手势剔除、旧翻页剔除 ---- */
ok(!bar.classifyBrightnessGesture, '亮度手势判定已删');
eq(bar.FLIP_MODES.map(m => m.label).join('/'), '原生阅读/上下滚动');
eq(bar.flipModeOf({ readMode: 'scroll', pageFlipStyle: 'sim' }), 'scroll');
eq(bar.flipModeOf({ readMode: 'page', pageFlipStyle: 'sim' }), 'native', '旧仿真迁移原生');
eq(bar.flipModeOf({ readMode: 'page' }), 'native', '缺省原生');
eq(bar.settingsForFlipMode('scroll').readMode, 'scroll');

/* ---- 10f/g 自动翻页档位 + 定时关闭 ---- */
eq(bar.AUTO_FLIP_SPEEDS.join(','), '0,5,10,15,30,60');
eq(bar.autoFlipLabel(0), '关闭'); eq(bar.autoFlipLabel(15), '15秒/页');
eq(bar.sleepMinutes('15'), 15); eq(bar.sleepMinutes('60'), 60);
eq(bar.sleepMinutes('off'), 0); eq(bar.sleepMinutes('chapter'), 0, '阅读侧只认时长档');
eq(bar.SLEEP_OPTIONS.length, 4);

/* ---- 10h 目录章元信息 ---- */
const counts = bar.chapterNoteCounts(
  [{ chapter: 0 }, { chapter: 0 }, { chapter: 2 }, { chapter: 99 }, null], 3);
eq(counts.join(','), '2,0,1', '每章笔记划线数越界忽略');
eq(bar.chapterMinutes(4000), 10); eq(bar.chapterMinutes(10), 1); eq(bar.chapterMinutes(0), 0);
ok(bar.formatChapterMeta(12000, 3).includes('1.2 万字'));
ok(bar.formatChapterMeta(12000, 3).includes('约 30 分钟'));
ok(bar.formatChapterMeta(12000, 3).includes('笔记划线 3 条'));
eq(bar.formatChapterMeta(0, 0), '');
eq(bar.tocRowState(1, 3), 'read'); eq(bar.tocRowState(3, 3), 'current');
eq(bar.tocRowState(5, 3), 'unread');

/* ---- 接线断言：9 我的页 ---- */
const mineSrc = read('src/screens/MineScreen.js');
ok(!mineSrc.includes('Accordion'), '我的页无折叠组');
['账号卡', '每日目标', '笔记划线', '生词本', '想读收藏', 'AI 助手',
 '听书与播客', '收听历史', 'AI 生成播客', '书源与备份', '书源中心',
 '数据备份', '上次备份'].forEach(t => ok(mineSrc.includes(t), '我的页含 ' + t));
eq((mineSrc.match(/label: '阅读数据'/g) || []).length, 0, '删重复阅读数据入口');
ok(mineSrc.includes('loadSyncState') && mineSrc.includes('loadDriveMeta'),
  '账号卡取真实同步/备份数据');
ok(mineSrc.includes('Constants.expoConfig'), '设置带版本号且统一来源');
const appSrc = read('App.js');
['onOpenListenHistory', 'onOpenPodcastGen', 'onOpenSources', 'onOpenBackup',
 'historyFocus'].forEach(t => ok(appSrc.includes(t), 'App 接线 ' + t));
ok(appSrc.includes('MiniPlayer') && appSrc.includes('genBanner'),
  '第二批 mini 播放器/队列横幅未回退');
const settingsSrc = read('src/screens/SettingsScreen.js');
ok(settingsSrc.includes("setSection('about')"), '设置-关于可进入');
ok(settingsSrc.includes('未登录时书籍、进度与笔记只保存在本地'),
  '我的页底部说明移入关于');

/* ---- 接线断言：10 阅读栏 ---- */
const reader = read('src/screens/ReaderScreen.js');
ok(reader.includes('search-outline'), '10b 书内搜索顶栏（听书走悬浮球）');
ok(!reader.includes('previewBubble') && reader.includes('compactChipRow'),
  'v0.6.13 进度面板简化：删刻度/章节卡，紧凑单行');
ok(reader.includes('松手跳转'), '10a 松手才跳');
ok(reader.includes('AA_PRESETS') && reader.includes('保存当前为预设') &&
   reader.includes('当前自定义'), '10c 预设三套+保存+自定义标识');
ok(!reader.includes('classifyBrightnessGesture') && reader.includes('readerBrightnessFollowSystem'), 'v0.6.12 亮度手势删、跟随系统保留');
ok(reader.includes('AUTO_FLIP_SPEEDS') && reader.includes('autoFlipPaused') &&
   reader.includes('点按暂停'), '10f 速度档位+点按暂停继续');
ok(reader.includes('SLEEP_OPTIONS') && reader.includes('sleepDimmed') &&
   reader.includes('sleepTimer'), '10g 定时关闭共用设置+渐暗提示');
ok(reader.includes('formatChapterMeta') && reader.includes('已读') &&
   reader.includes('当前读到'), '10h 目录已读/当前+字数时长笔记数');
ok(reader.includes('readerTextStyles') || reader.includes('readerTextStyle'),
  'v0.6.1 左对齐锁定样式未动');

/* ---- 收尾：版本号统一 ---- */
const appJson = JSON.parse(read('app.json'));
const pkg = JSON.parse(read('package.json'));
eq(appJson.expo.version, '0.6.13'); eq(pkg.version, '0.6.13');
eq(appJson.expo.android.versionCode, 73);
eq(appJson.expo.ios.buildNumber, '73');
ok(pkg.scripts.test.includes('test/v067c.test.js'), 'v067c 入测试链');

console.log('v067c ok (' + n + ' assertions)');
