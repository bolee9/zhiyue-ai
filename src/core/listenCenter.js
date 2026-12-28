'use strict';
/**
 * 知阅 AI — 听书中心（v0.4.9）设计规范与纯逻辑（可 node 测试，不依赖 RN）
 *
 * 已确认方案：米白背景 + 深绿强调，四区权重递减
 * （正在播放 / 最近收听 / 听书书架折叠 / 播客订阅独立分区）。
 * 正在播放区负责展示内容与进入全屏播放器；迷你播放器负责跨页快速控制，
 * 两者分工明确、信息不重复堆叠。迷你条显示状态与播放状态分离
 * （shouldShowMiniPlayer 在 core/listen.js，本版复核沿用）。
 */

const { listenProgressRatio } = require('./listen');

/** 听书中心统一设计规范：边距/间距/封面/按钮/热区，后续加功能按此复用 */
const LISTEN_UI = {
  pagePadding: 20,        // 页面左右边距
  sectionGap: 28,         // 区块间距
  titleGap: 14,           // 标题与内容间距
  cardRadius: 20,         // 正在播放卡片圆角
  nowCover: { width: 72, height: 96, radius: 10 },
  recentCover: { width: 96, height: 128, radius: 12 },
  recentCardGap: 12,
  shelfRowHeight: 88,
  shelfCover: { width: 56, height: 74, radius: 8 },
  nowPlayBtn: 56,         // 正在播放大圆播放钮
  shelfPlayBtn: 40,       // 书架行圆形播放钮（hitSlop 补足热区）
  hitMin: 44,             // 所有按钮最小点击热区
  sectionTitleSize: 16,
  nowTitleSize: 17,
};

/** 朗读速度估算：与 PlayerScreen 一致，1.0 倍速约 4.5 字/秒 */
const CHARS_PER_SECOND = 4.5;

function formatListenDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s < 60) return '不到 1 分钟';
  if (s < 3600) return '约 ' + Math.round(s / 60) + ' 分钟';
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return m > 0 ? '约 ' + h + ' 小时 ' + m + ' 分' : '约 ' + h + ' 小时';
}

/**
 * 听书时长估算（按全书字数与倍速）：{ totalSec, listenedSec, remainingSec, ratio }
 * 无字数数据时返回 null（界面只显示百分比，不编造时长）。
 */
function estimateListenTimes(book, speed) {
  if (!book || !(book.chars > 0)) return null;
  const rate = CHARS_PER_SECOND * Math.min(2.5, Math.max(0.5, Number(speed) || 1));
  const totalSec = book.chars / rate;
  const ratio = listenProgressRatio(book);
  return {
    totalSec,
    listenedSec: totalSec * ratio,
    remainingSec: totalSec * (1 - ratio),
    ratio,
  };
}

/** 书架行进度文案：已听 32% · 剩约 5 小时 / 未听过 · 全长约 8 小时 */
function shelfProgressText(book, speed) {
  const pct = Math.round(listenProgressRatio(book) * 100);
  const t = estimateListenTimes(book, speed);
  const heard = !!(book && (book.listenProgress || book.lastListenAt));
  if (!heard) return t ? '未听过 · 全长' + formatListenDuration(t.totalSec) : '未听过';
  return '已听 ' + pct + '%' + (t ? ' · 剩' + formatListenDuration(t.remainingSec) : '');
}

/** 正在播放区进度文案：已听约 1 小时 · 剩约 5 小时（无字数退化为百分比） */
function nowProgressText(book, speed) {
  const t = estimateListenTimes(book, speed);
  if (!t) return '已听 ' + Math.round(listenProgressRatio(book) * 100) + '%';
  return '已听' + formatListenDuration(t.listenedSec) +
    ' · 剩' + formatListenDuration(t.remainingSec);
}

/**
 * 滚动区底部留白：Tab 栏与迷你播放器都在布局流内（非悬浮遮挡），
 * 内容区随两者显隐自动伸缩；留白只作呼吸间距，迷你条隐藏时略增，
 * 保证最后一行不贴底、显隐切换不遮挡。
 */
function listenCenterBottomPadding(miniVisible) {
  return miniVisible ? 24 : 36;
}

/** 播客订阅头像字：取名称首字（无名称用「播」） */
function podcastAvatarText(name) {
  const s = String(name || '').trim();
  return s ? s[0] : '播';
}

module.exports = {
  LISTEN_UI, CHARS_PER_SECOND,
  formatListenDuration, estimateListenTimes,
  shelfProgressText, nowProgressText,
  listenCenterBottomPadding, podcastAvatarText,
};
