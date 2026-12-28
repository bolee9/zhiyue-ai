'use strict';
/** v0.4.9：听书中心整体升级——设计规范/时长估算/底部留白/迷你条关闭逻辑复核 */
const assert = require('assert');
const {
  LISTEN_UI, formatListenDuration, estimateListenTimes,
  shelfProgressText, nowProgressText, listenCenterBottomPadding, podcastAvatarText,
} = require('../src/core/listenCenter');
const { shouldShowMiniPlayer } = require('../src/core/listen');

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };
const eq = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); n++; };

// 设计规范常量（已确认方案数值）
eq([LISTEN_UI.pagePadding, LISTEN_UI.sectionGap, LISTEN_UI.titleGap], [20, 28, 14], '边距20/区块28/标题14');
eq([LISTEN_UI.nowCover.width, LISTEN_UI.nowCover.height], [72, 96], '正在播放封面72x96');
eq([LISTEN_UI.recentCover.width, LISTEN_UI.recentCover.height, LISTEN_UI.recentCover.radius],
  [96, 128, 12], '最近收听封面96x128圆角12');
eq([LISTEN_UI.shelfRowHeight, LISTEN_UI.shelfCover.width, LISTEN_UI.shelfCover.height],
  [88, 56, 74], '书架行高88封面56x74');
eq([LISTEN_UI.nowPlayBtn, LISTEN_UI.shelfPlayBtn], [56, 40], '播放钮56/40');
ok(LISTEN_UI.hitMin >= 44, '热区不小于44');
ok(Math.abs(LISTEN_UI.nowCover.width / LISTEN_UI.nowCover.height - 0.75) < 1e-9, '封面比例统一3:4');
ok(Math.abs(LISTEN_UI.recentCover.width / LISTEN_UI.recentCover.height - 0.75) < 1e-9, '最近封面比例3:4');

// 时长格式化
eq(formatListenDuration(30), '不到 1 分钟', '短时长');
eq(formatListenDuration(1800), '约 30 分钟', '分钟');
eq(formatListenDuration(3600), '约 1 小时', '整小时');
eq(formatListenDuration(5 * 3600 + 20 * 60), '约 5 小时 20 分', '小时+分');
eq(formatListenDuration(0), '不到 1 分钟', '零时长不崩');
eq(formatListenDuration(NaN), '不到 1 分钟', 'NaN 不崩');

// 时长估算：162000 字 @4.5字/秒 = 36000 秒 = 10 小时
const book = {
  id: 'b1', title: '测试书', chars: 162000, chapters: 10,
  chapterParas: [10, 10], totalParas: 20,
  listenProgress: { chapter: 1, paragraph: 0 }, lastListenAt: 100,
};
const t = estimateListenTimes(book, 1);
eq(Math.round(t.totalSec), 36000, '全长估算');
eq(Math.round(t.listenedSec), 18000, '已听一半');
eq(Math.round(t.remainingSec), 18000, '剩一半');
eq(Math.round(estimateListenTimes(book, 2).totalSec), 18000, '2倍速时长减半');
eq(estimateListenTimes({ chars: 0 }, 1), null, '无字数不编造时长');
eq(estimateListenTimes(null, 1), null, '空书返回 null');

// 文案
ok(shelfProgressText(book, 1).startsWith('已听 50%'), '书架文案已听百分比');
ok(shelfProgressText(book, 1).includes('剩约 5 小时'), '书架文案剩余时长');
ok(shelfProgressText({ chars: 162000 }, 1).includes('未听过'), '未听过文案');
ok(shelfProgressText({ chars: 162000 }, 1).includes('全长约 10 小时'), '未听过全长');
eq(shelfProgressText({}, 1), '未听过', '无数据未听过');
ok(nowProgressText(book, 1).includes('已听约 5 小时'), '正在播放已听时长');
eq(nowProgressText({ listenProgress: { chapter: 0, paragraph: 0 }, chapters: 4 }, 1),
  '已听 0%', '无字数退化百分比');

// 底部留白：迷你条显隐动态调整，均不贴底
eq(listenCenterBottomPadding(true), 24, '迷你条显示时留白24');
eq(listenCenterBottomPadding(false), 36, '迷你条隐藏时留白36');
ok(listenCenterBottomPadding(true) !== listenCenterBottomPadding(false), '留白随显隐变化');

// 播客头像字
eq(podcastAvatarText('财经情报'), '财', '头像取首字');
eq(podcastAvatarText(''), '播', '空名兜底');
eq(podcastAvatarText(null), '播', 'null 兜底');

// 迷你播放器关闭逻辑复核（v0.4.8 沿用）：显示与播放分离
const base = { hasSession: true, hidden: false, alwaysShow: false, fullscreenOpen: false };
eq(shouldShowMiniPlayer(base), true, '有会话默认显示');
// 点 × 后 hidden=true：切任何 Tab/分类都不传参变化，始终隐藏（音频状态不在此函数内，不受影响）
eq(shouldShowMiniPlayer({ ...base, hidden: true }), false, '×关闭后隐藏');
eq(shouldShowMiniPlayer({ ...base, hidden: true, fullscreenOpen: true }), false, '全屏时不叠迷你条');
// 用户主动进播放器/阅读页清除 hidden 后恢复显示（进度由会话状态保留，不从头）
eq(shouldShowMiniPlayer({ ...base, hidden: false }), true, '主动打开后恢复显示');
eq(shouldShowMiniPlayer({ ...base, hidden: true, alwaysShow: true }), true, '常驻开关开忽略关闭');
eq(shouldShowMiniPlayer({ ...base, hasSession: false }), false, '无会话不显示');

console.log('v049 tests passed:', n, 'assertions');
