'use strict';
/**
 * v0.6.12 Tab 合并组静态回归：
 * 13 书架+阅读合并四栏 / 5 今日目标卡剔除 / 6 听书统计卡剔除 /
 * 12 迷你小窗封面与进度环 / 10 本组底部卡片统一收起。
 * UI 组件无法在 node 直接渲染，这里断言源码结构与关键文案/键名。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let n = 0;
const ok = (v, msg) => { assert.ok(v, msg); n++; };
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const app = read('App.js');
const shelf = read('src/screens/BookshelfScreen.js');
const cont = read('src/screens/ContinueScreen.js');
const listen = read('src/screens/ListenScreen.js');
const mini = read('src/components/MiniPlayer.js');

// 13 底部四栏：书架/发现/听书/我的，无阅读 Tab 入口
const tabsBlock = app.slice(app.indexOf('const TABS'), app.indexOf('];', app.indexOf('const TABS')));
ok((tabsBlock.match(/key: '/g) || []).length === 4, 'four tabs');
['书架', '发现', '听书', '我的'].forEach(l => ok(tabsBlock.includes("label: '" + l + "'"), 'tab ' + l));
ok(!tabsBlock.includes("key: 'reading'"), 'no reading tab entry');
ok(!app.includes("from './src/screens/ContinueScreen'"), 'App no longer imports ContinueScreen');
// 旧阅读跳转归一到书架不崩
ok(app.includes("key === 'reading' ? 'shelf' : key"), 'legacy reading jump -> shelf');
ok(app.includes("tab === 'shelf' || tab === 'reading'"), 'stale reading tab renders shelf');

// 13 合并页：顶栏标题+搜索+导入 / 继续阅读横滑 / 每日回顾永久关闭 /
// 筛选胶囊吸顶（列表外常驻）/ 网格保留 / 队列历史进右上角菜单
ok(shelf.includes('>书架</Text>') || shelf.includes('styles.logo}>书架'), 'merged title');
ok(shelf.includes('placeholder="搜索书名或作者"'), 'search in header');
ok(shelf.includes('onPress={pickFile}'), 'import button in header');
ok(shelf.includes('inReadingBooks(books, 8)'), 'reuse in-reading logic');
ok(shelf.includes('reading.length ? ('), 'continue section hidden when none reading');
ok(shelf.includes('snapToInterval={316}'), 'continue horizontal snap cards');
ok(shelf.includes('estimateRemaining(book, speed)'), 'remaining estimate kept');
ok(shelf.includes('zhiyue0612.dailyReviewDismissed'), 'daily review dismiss persisted key');
ok(shelf.includes('永久关闭'), 'daily review permanent close');
ok(shelf.includes("AsyncStorage.setItem(KEY_REVIEW_DISMISSED, '1')"), 'dismiss writes storage');
ok(shelf.indexOf('styles.chipRow') < shelf.indexOf('<FlatList'),
  'filter capsules sticky above list');
ok(shelf.includes('renderGridCell') && shelf.includes('onLongPress={() => bookMenu(item)}'),
  'grid + long press kept');
ok(shelf.includes('groupBooksBySeries(shown)'), 'series grouping kept');
ok(shelf.includes("setPanel('menu')"), 'top-right menu entry');
ok(shelf.includes("panel === 'readQueue'") && shelf.includes("panel === 'history'"),
  'queue/history in menu panels');
ok(shelf.includes('zhiyue068.readQueue') && shelf.includes('zhiyue068.readingHistoryDeleted'),
  'queue/history legacy keys kept');

// 5 今日目标卡整张剔除（合并页与垫片都不带入）
ok(!shelf.includes('goalCard') && !shelf.includes('goalProgress'), 'no goal card in merged page');
ok(!cont.includes('goalCard') && !cont.includes('streakCalendar'), 'no goal card in shim');
ok(cont.includes("from './BookshelfScreen'"), 'ContinueScreen is merged-page shim');

// 6 听书页合并统计卡剔除
ok(!listen.includes('statsCard') && !listen.includes('mergedStatsText'),
  'listen stats card removed');
ok(listen.includes('本周收听'), 'history weekly listen kept');

// 12 迷你小窗：等比裁切 / 外圈进度环 / 暂停居中 / × 位置与停播不变
ok(mini.includes('resizeMode="cover"'), 'cover crop fill, no stretch');
ok(mini.includes("overflow: 'hidden'"), 'cover clipped to rounded frame');
ok(mini.includes('ringTrack') && mini.includes('ringTop') && mini.includes('ringLeft'),
  'outer progress ring');
ok(mini.includes("top: '50%'") && mini.includes("left: '50%'"), 'play/pause centered');
ok(mini.includes('top: -8, right: -2'), 'close button position unchanged');
ok(mini.includes('onPress={onClose}'), 'close still stops playback via onClose');
ok(mini.includes('const collapse = () => { setExpanded(false); setShowList(false); };'),
  'collapse only returns to mini window');

// 10 本组底部卡片统一收起：横线 / 下拉 / 点空白
ok(shelf.includes('sheetHandle') && shelf.includes('g.dy > 56'),
  'shelf sheets handle + swipe down');
ok(shelf.includes('<Pressable style={styles.modalMask} onPress={onClose}>'),
  'shelf sheets tap blank to close');
ok(mini.includes('cardHandle') && mini.includes('cardBackdrop'),
  'mini expanded card handle + blank tap');
ok(mini.includes('g.dy > 56'), 'mini expanded card swipe down');

console.log(`v0612 tab merge tests passed (${n} assertions)`);
