'use strict';
/**
 * B 站式 mini 播放器纯逻辑（v0.6.7 第二批，可单测）。
 * 新规矩覆盖旧规矩：小窗 × = 关闭并停止播放（不再是只隐藏不停音频）；
 * 设置 miniPlayerEnabled=false 彻底关闭小窗（全屏播放页仍可用）。
 */

const MINI_SPEEDS = [0.8, 1.0, 1.25, 1.5, 2.0];

function shouldShowMini({ enabled, hasSession, fullscreenOpen, onPrimaryTab }) {
  if (enabled === false) return false; // 设置彻底关闭
  if (!hasSession || fullscreenOpen) return false;
  if (onPrimaryTab === false) return false; // 二级页不浮窗遮挡表单/阅读
  return true;
}

/** × 决策：停播并清会话（进度已由各播放器落盘，停播不清进度） */
function decideMiniClose(source) {
  return { stopPlayback: true, clearSession: true, source: source || null,
    keepProgress: true };
}

function nextSpeed(current, speeds) {
  const list = speeds && speeds.length ? speeds : MINI_SPEEDS;
  const i = list.findIndex(s => Math.abs(s - (Number(current) || 1)) < 0.01);
  return list[(i + 1) % list.length];
}

function clampSeek(posSec, deltaSec, durSec) {
  const dur = Math.max(0, Number(durSec) || 0);
  const next = Math.max(0, (Number(posSec) || 0) + (Number(deltaSec) || 0));
  return dur > 0 ? Math.min(dur, next) : next;
}

/** 播放列表映射：播客队列（合集/订阅期列表）统一行模型 */
function podcastPlaylistRows(episodes, currentEpId) {
  return (episodes || []).map((ep, i) => ({
    key: String(ep.id || ep.url || i), index: i, id: ep.id || null,
    title: ep.title || '未命名节目',
    subtitle: ep.subName || ep.chapterTitle || '',
    current: !!currentEpId && ep.id === currentEpId,
  }));
}

/** 播放列表映射：听书章节队列 */
function listenPlaylistRows(chapters, currentChapter) {
  return (chapters || []).map((ch, i) => ({
    key: 'ch-' + i, index: i, id: null,
    title: (ch && ch.title) || ('第' + (i + 1) + '章'),
    subtitle: '第' + (i + 1) + '章',
    current: i === currentChapter,
  }));
}

module.exports = {
  MINI_SPEEDS, shouldShowMini, decideMiniClose, nextSpeed, clampSeek,
  podcastPlaylistRows, listenPlaylistRows,
};
