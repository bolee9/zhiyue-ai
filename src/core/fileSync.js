'use strict';
/** 书籍文件同步纯逻辑：上传/下载计划、重试队列（可单测） */

const FILE_QUOTA_BYTES = 8 * 1024 * 1024 * 1024;

/** 待上传：本地有正文、未标记已同步云端文件的书（按 fingerprint 去重） */
function planUploads(books, syncedFps) {
  const done = new Set(syncedFps || []);
  const seen = new Set();
  return (books || []).filter(b => b && b.fingerprint && !b.syncedOnly &&
    !done.has(b.fingerprint) && !seen.has(b.fingerprint) &&
    (seen.add(b.fingerprint), true));
}

/** 待下载：云端占位书且带 r2FileKey */
function planDownloads(books) {
  return (books || []).filter(b => b && b.syncedOnly && b.r2FileKey);
}

/** 失败进重试队列（同 fp+action 合并，attempts+1，上限后保留待手动同步再试） */
function enqueueRetry(queue, item, now) {
  const list = [...(queue || [])];
  const i = list.findIndex(x => x.fp === item.fp && x.action === item.action);
  const entry = {
    fp: item.fp, action: item.action, title: item.title || '',
    attempts: (i >= 0 ? list[i].attempts : 0) + 1,
    lastError: String(item.error || ''), lastAt: now || Date.now(),
  };
  if (i >= 0) list[i] = entry; else list.push(entry);
  return list;
}

function dequeueRetry(queue, fp, action) {
  return (queue || []).filter(x => !(x.fp === fp && x.action === action));
}

function formatBytes(n) {
  if (!n) return '0 B';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
  return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

function fileSyncStatusText(status) {
  if (!status) return '';
  if (status.phase === 'upload') return '正在上传书籍文件 ' + status.done + '/' + status.total;
  if (status.phase === 'download') return '正在下载书籍文件 ' + status.done + '/' + status.total;
  if (status.phase === 'error') return '文件同步未完成：' + (status.error || '') +
    (status.retryCount ? '（' + status.retryCount + ' 项待重试，下次同步自动重试）' : '');
  if (status.phase === 'done') {
    const parts = [];
    if (status.uploaded) parts.push('上传 ' + status.uploaded + ' 本');
    if (status.deduped) parts.push('云端已有跳过 ' + status.deduped + ' 本');
    if (status.downloaded) parts.push('下载 ' + status.downloaded + ' 本');
    return parts.length ? '文件同步完成：' + parts.join('，') : ''; // 无传输不显示 0 本行
  }
  return '';
}

module.exports = {
  FILE_QUOTA_BYTES, planUploads, planDownloads,
  enqueueRetry, dequeueRetry, formatBytes, fileSyncStatusText,
};
