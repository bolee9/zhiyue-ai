// v0.6.13 攒批 4 项回归：安卓安全区/听书更多分组/车载自动/阅读面板简化
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const { screenGeometry, normalizeInsets } = require('../src/core/layout');
const { readerGeometry } = require('../src/core/pagination');
const { safeInsets } = require('../src/core/playerLayout');
const { READER_TABS } = require('../src/core/readerChrome');

// 1 安卓安全区：实测 insets 注入，兜底不回退小边距，iOS 不变
const g = screenGeometry('android', { top: 40, bottom: 20 });
assert.strictEqual(g.rootTopPad, 50);
assert.strictEqual(g.headerTopPad, 48);
assert.strictEqual(g.tabBarBottomPad, 28);
assert.strictEqual(g.sheetBottomPad, 34);
assert.deepStrictEqual(normalizeInsets(null), { top: 28, bottom: 24 });
assert.deepStrictEqual(normalizeInsets({ top: 0, bottom: -1 }), { top: 28, bottom: 24 });
const ios = screenGeometry('ios', { top: 47, bottom: 34 });
assert.strictEqual(ios.rootTopPad, 50, 'iOS 几何不回归');
assert.strictEqual(ios.tabBarBottomPad, 26, 'iOS TabBar 不回归');
const rg = readerGeometry('android', { top: 40, bottom: 20 });
assert.strictEqual(rg.headerTop, 48, '阅读页眉在挖孔之下');
assert.ok(rg.topPad > rg.headerTop + rg.headerHeight, '正文在页眉之下');
assert.strictEqual(rg.footerBottom, 30, '页脚在手势区之上');
assert.ok(rg.barTopPad >= 52 && rg.barBottomPad >= 34, '工具栏避开状态栏/手势区');
assert.deepStrictEqual(safeInsets(390, 844, 'android', { top: 40, bottom: 20 }),
  { top: 48, bottom: 30 }, '播放器外壳用实测 insets');
assert.deepStrictEqual(safeInsets(390, 844, 'ios'), { top: 54, bottom: 34 }, 'iOS 播放器不变');
// 单一来源守卫：screenGeo 注入、原生实测存在
assert.ok(read('src/components/screenGeo.js').includes('getSafeInsets()'), 'screenGeo 单一注入');
assert.ok(read('modules/now-playing/android/src/main/java/expo/modules/nowplaying/NowPlayingModule.kt')
  .includes('WindowInsets.Type.displayCutout()'), '安卓原生含挖孔 inset');
assert.ok(read('src/screens/ReaderScreen.js').includes('readerGeometry(Platform.OS, DEVICE_INSETS)'),
  '阅读器注入 insets');
assert.ok(read('src/components/PlayerChrome.js').includes('DEVICE_INSETS'), '播放器外壳注入 insets');

// 2 听书更多分组
const player = read('src/screens/PlayerScreen.js');
for (const sec of ['>播放</Text>', '>离线</Text>', '>书签</Text>', 'title="更多功能"']) {
  assert.ok(player.includes(sec), '更多菜单分组: ' + sec);
}
assert.ok(!player.includes('车载大按钮模式'), '车载手动入口已删');
assert.ok(!player.includes('云端神经语音支持后台播放与锁屏控制'), '底部说明已删');
assert.ok(player.includes('moreSection'), '分组标题样式');
assert.ok(player.includes('paddingVertical: 12'), '行高收紧');

// 3 车载自动识别
assert.ok(player.includes('getCarState()') && player.includes('addCarStateListener'),
  '打开播放页查询+订阅车载状态');
assert.ok(!player.includes('setCarMode(true)'), '无手动进车载');
assert.ok(!player.includes('退出车载模式'), '无手动退车载，断开自动退');
assert.ok(player.includes('断开后自动退出'), '车载状态提示');
const swift = read('modules/now-playing/ios/NowPlayingModule.swift');
assert.ok(swift.includes('.carAudio'), 'iOS CarPlay 路由识别');
assert.ok(swift.includes('routeChangeNotification'), 'iOS 路由变化订阅');
const kt = read('modules/now-playing/android/src/main/java/expo/modules/nowplaying/NowPlayingModule.kt');
assert.ok(kt.includes('UI_MODE_TYPE_CAR'), '安卓 Android Auto 识别');
assert.ok(kt.includes('AUDIO_VIDEO_CAR_AUDIO'), '安卓车载蓝牙类别识别');
assert.ok(kt.includes('registerAudioDeviceCallback'), '安卓设备增减订阅');
assert.ok(read('app.json').includes('BLUETOOTH_CONNECT'), '蓝牙权限声明');

// 4 阅读面板简化 + 底栏文字
const reader = read('src/screens/ReaderScreen.js');
assert.ok(!reader.includes('statRow'), '统计行已删');
assert.ok(!reader.includes('previewBubble'), '重复章节卡已删');
assert.ok(!reader.includes('tickRow'), '刻度点阵已删');
assert.ok(!reader.includes('定时与听书共用同一设置'), '被切说明已删');
assert.ok(reader.includes('compactChipRow'), '自动翻页/定时紧凑单行');
assert.ok(reader.includes('iconBarLabel'), '底栏图标加文字');
assert.deepStrictEqual(READER_TABS.map(t => t.shortLabel),
  ['目录', '书籍', '进度', '亮度', '字体'], '底栏短文字');

// 版本
const app = JSON.parse(read('app.json'));
assert.strictEqual(app.expo.version, '0.6.13');
assert.strictEqual(app.expo.android.versionCode, 73);
console.log('v0613 ok');
