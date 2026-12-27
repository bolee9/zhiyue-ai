'use strict';
/**
 * 知阅 AI — 书架纯逻辑：状态判定 / 排序 / 筛选 / 时间显示（可 node 测试）
 * book 形状见 store.js：{id,title,author,category,addedAt,pinned,finished,
 *   progress:{chapter,paragraph,updatedAt}, lastReadAt, chapterParas,totalParas,chapters}
 */

function progressRatio(book) {
  if (!book) return 0;
  const { chapter = 0, paragraph = 0 } = book.progress || {};
  if (Array.isArray(book.chapterParas) && book.totalParas > 0) {
    let done = paragraph;
    for (let i = 0; i < Math.min(chapter, book.chapterParas.length); i++) done += book.chapterParas[i];
    return Math.min(1, done / book.totalParas);
  }
  if (book.chapters > 0) return Math.min(1, chapter / book.chapters);
  return 0;
}

/** 状态：finished 手动标记或进度>=99.5% => 已读完；进度>0 => 阅读中；否则待读 */
function bookStatus(book) {
  if (!book) return 'todo';
  if (book.finished) return 'finished';
  const r = progressRatio(book);
  if (r >= 0.995) return 'finished';
  if (r > 0 || (book.progress && (book.progress.chapter > 0 || book.progress.paragraph > 0))) return 'reading';
  return 'todo';
}

const STATUS_LABEL = { reading: '阅读中', finished: '已读完', todo: '待读' };

function lastReadTime(book) {
  return book.lastReadAt || (book.progress && book.progress.updatedAt) || book.addedAt || 0;
}

/**
 * 排序：置顶永远在前；其余按 sortKey：
 * recentRead 最近阅读 | recentAdded 最近添加 | title 书名
 */
function sortBooks(books, sortKey) {
  const key = sortKey || 'recentRead';
  return [...(books || [])].sort((a, b) => {
    const pin = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
    if (pin) return pin;
    if (key === 'title') return String(a.title || '').localeCompare(String(b.title || ''), 'zh');
    if (key === 'recentAdded') return (b.addedAt || 0) - (a.addedAt || 0);
    return lastReadTime(b) - lastReadTime(a);
  });
}

/** 筛选：status: all|reading|finished|todo；category；query 书名/作者模糊 */
function filterBooks(books, { status = 'all', category = '全部', query = '' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  return (books || []).filter(b => {
    if (status !== 'all' && bookStatus(b) !== status) return false;
    if (category !== '全部' && (b.category || '未分类') !== category) return false;
    if (q && !(String(b.title || '').toLowerCase().includes(q) ||
               String(b.author || '').toLowerCase().includes(q))) return false;
    return true;
  });
}

function relativeTime(ts, now) {
  if (!ts) return '';
  const t = now || Date.now();
  const diff = t - ts;
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 3600 * 1000) return Math.floor(diff / 60000) + ' 分钟前';
  if (diff < 86400 * 1000) return Math.floor(diff / 3600000) + ' 小时前';
  const d = new Date(ts); const n = new Date(t);
  const dayMs = 86400000;
  const startOf = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(n) - startOf(d)) / dayMs);
  if (days === 1) return '昨天';
  if (days < 30) return days + ' 天前';
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

module.exports = { progressRatio, bookStatus, STATUS_LABEL, lastReadTime, sortBooks, filterBooks, relativeTime };
