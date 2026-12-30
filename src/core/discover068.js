'use strict';
/**
 * 知阅 AI v0.6.8 — 发现页纯逻辑（可 node 测试，不依赖 React Native）
 * 多源合并 / 书源健康 / 下载队列 / 已在书架标记 / ISBN / 联想与历史 /
 * OPDS 分类与最新 / 想读可下载提醒 / 详情预览模型
 * 守手动书源：这里只处理用户已添加书源的返回结果，不内置任何推荐源。
 */
const { normalizeTitle, normalizeAuthor, formatBytes } = require('./shelf068');

/* ---------------- ISBN（手动输入 + 校验位；无相机库，扫码降级） ---------------- */

function normalizeIsbn(s) {
  return String(s || '').replace(/[\s-]/g, '').replace(/^isbn[:：]?/i, '').toUpperCase();
}
function isValidIsbn13(s) {
  const t = normalizeIsbn(s);
  if (!/^97[89]\d{10}$/.test(t)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += (+t[i]) * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === +t[12];
}
function isValidIsbn10(s) {
  const t = normalizeIsbn(s);
  if (!/^\d{9}[\dX]$/.test(t)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += (t[i] === 'X' ? 10 : +t[i]) * (10 - i);
  return sum % 11 === 0;
}
function isbn10To13(s) {
  const t = normalizeIsbn(s);
  if (!isValidIsbn10(t)) return '';
  const core = '978' + t.slice(0, 9);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += (+core[i]) * (i % 2 ? 3 : 1);
  return core + String((10 - (sum % 10)) % 10);
}
/** 解析用户输入：{ok, isbn13, error}。校验位不对如实报错，不拿去搜。 */
function parseIsbnInput(input) {
  const t = normalizeIsbn(input);
  if (!t) return { ok: false, isbn13: '', error: '请输入 ISBN' };
  if (/^97[89]\d{10}$/.test(t)) {
    return isValidIsbn13(t)
      ? { ok: true, isbn13: t, error: '' }
      : { ok: false, isbn13: '', error: 'ISBN-13 校验位不对，请核对最后一位' };
  }
  if (/^\d{9}[\dX]$/.test(t)) {
    return isValidIsbn10(t)
      ? { ok: true, isbn13: isbn10To13(t), error: '' }
      : { ok: false, isbn13: '', error: 'ISBN-10 校验位不对，请核对最后一位' };
  }
  return { ok: false, isbn13: '', error: 'ISBN 应为 10 位或 13 位数字（可带连字符）' };
}
/** 搜索词是否长得像 ISBN（纯数字/连字符且位数对），用于提示按 ISBN 搜 */
function looksLikeIsbn(query) {
  const t = normalizeIsbn(query);
  return /^97[89]\d{10}$/.test(t) || /^\d{9}[\dX]$/.test(t);
}

/* ---------------- 同书判定键 ---------------- */

/** 同书键：有 ISBN 用 ISBN，否则规范化书名+作者（作者缺失时只用书名） */
function bookMatchKey(item) {
  if (!item) return '';
  const isbn = normalizeIsbn(item.isbn || '');
  if (isbn && (isValidIsbn13(isbn) || isValidIsbn10(isbn))) {
    return 'isbn:' + (isbn.length === 10 ? isbn10To13(isbn) : isbn);
  }
  const title = normalizeTitle(item.title);
  if (!title) return '';
  const author = normalizeAuthor(item.author);
  return 'ta:' + title + '|' + author;
}
function sameBook(a, b) {
  const ka = bookMatchKey(a), kb = bookMatchKey(b);
  if (ka && kb && ka === kb) return true;
  // 一方缺作者时退到书名相同（发现结果常缺作者）
  const ta = normalizeTitle(a && a.title), tb = normalizeTitle(b && b.title);
  if (!ta || ta !== tb) return false;
  const aa = normalizeAuthor(a && a.author), ab = normalizeAuthor(b && b.author);
  return !aa || !ab || aa === ab;
}

/* ---------------- 2 书源健康/延迟徽标 + 失效跳过 ---------------- */

/**
 * status: settings.sourceStatus[key] = {ok, ms, msg, at, failStreak}
 * 徽标：正常·320ms / 较慢·2.4s（>1500ms）/ 失效 / 未检测
 */
function sourceHealthBadge(status) {
  if (!status) return { kind: 'untested', label: '未检测', ms: null, failed: false };
  if (!status.ok) {
    return { kind: 'failed', label: '失效' + (status.failStreak > 1 ? ' · 连败 ' + status.failStreak + ' 次' : ''),
      ms: status.ms != null ? status.ms : null, failed: true };
  }
  const ms = status.ms != null ? status.ms : null;
  if (ms != null && ms > 1500) {
    return { kind: 'slow', label: '较慢 · ' + (ms / 1000).toFixed(1) + 's', ms, failed: false };
  }
  return { kind: 'ok', label: '正常' + (ms != null ? ' · ' + Math.round(ms) + 'ms' : ''), ms, failed: false };
}

/**
 * 统一搜索前分流：最近一次检测失败的源自动跳过并回报原因；
 * 若全部失效则不跳过（照常全试，避免无源可搜），fallbackAll=true 供 UI 提示。
 * sources: buildSourceList 的条目（含 key/name/status/enabled）
 */
function partitionSourcesByHealth(sources) {
  const enabled = (sources || []).filter(s => s.enabled !== false);
  const active = [], skipped = [];
  enabled.forEach(s => {
    const badge = sourceHealthBadge(s.status);
    if (badge.failed) skipped.push({ source: s, reason: '最近检测失效' +
      (s.status && s.status.msg ? '（' + s.status.msg + '）' : '') });
    else active.push(s);
  });
  if (!active.length && skipped.length) {
    return { active: enabled, skipped: [], fallbackAll: true };
  }
  return { active, skipped, fallbackAll: false };
}

/* ---------------- 1 多源同书合并 ---------------- */

function variantLatency(item, statusMap) {
  if (item && item.sourceMs != null) return item.sourceMs;
  const st = statusMap && item ? statusMap[item.source] : null;
  if (!st) return null;
  return st.ok ? (st.ms != null ? st.ms : null) : Infinity;
}
function variantRank(item, statusMap) {
  const downloadable = !!(item.download || item.downloadable || item.kind === 'partial');
  const ms = variantLatency(item, statusMap);
  const ext = item.download && item.download.ext;
  const size = (item.download && item.download.size) || item.size || null;
  return [
    downloadable ? 0 : 1,
    ms == null ? 5000 : ms,
    ext === 'epub' ? 0 : ext === 'txt' ? 1 : 2,
    size == null ? Infinity : size,
  ];
}
function compareRank(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/**
 * 多源同书合并：同书（ISBN 或书名+作者）合成一条，variants 为各源版本
 * （可下载优先 → 延迟低优先 → EPUB 优先 → 体积小优先），代表条目取最优 variant。
 * 目录条目（kind=catalog）与网页导入不合并，原样保留。
 * opts: { statusMap }  settings.sourceStatus，用于延迟排序。
 * 返回条目带：variants[], sourceCount, formats[], fastestMs, merged(bool)
 */
function mergeSearchResults(items, opts) {
  const statusMap = (opts && opts.statusMap) || null;
  const groups = new Map();
  const order = [];
  (items || []).forEach(item => {
    if (!item) return;
    const mergeable = item.kind !== 'catalog' && !item.webImportUrl;
    const key = mergeable ? bookMatchKey(item) : '';
    if (!key) {
      const single = { ...item, variants: [item], sourceCount: 1,
        formats: formatsOf([item]), fastestMs: variantLatency(item, statusMap), merged: false };
      order.push({ key: 'single:' + item.id, group: single });
      return;
    }
    if (!groups.has(key)) {
      const g = { key, variants: [] };
      groups.set(key, g);
      order.push({ key, group: g });
    }
    groups.get(key).variants.push(item);
  });
  return order.map(({ group }) => {
    if (!group.variants) return group;
    const variants = [...group.variants].sort((a, b) =>
      compareRank(variantRank(a, statusMap), variantRank(b, statusMap)));
    const best = variants[0];
    const latencies = variants.map(v => variantLatency(v, statusMap))
      .filter(ms => ms != null && isFinite(ms));
    return {
      ...best,
      // 代表条目补齐各源里有的简介/封面/作者，避免最快源缺字段时整条变空
      author: best.author || (variants.find(v => v.author) || {}).author || '',
      summary: best.summary || (variants.find(v => v.summary) || {}).summary || '',
      coverUrl: best.coverUrl || (variants.find(v => v.coverUrl) || {}).coverUrl || '',
      isbn: best.isbn || (variants.find(v => v.isbn) || {}).isbn || '',
      variants,
      sourceCount: new Set(variants.map(v => v.source)).size,
      formats: formatsOf(variants),
      fastestMs: latencies.length ? Math.min(...latencies) : null,
      merged: variants.length > 1,
    };
  });
}
function formatsOf(variants) {
  const set = [];
  (variants || []).forEach(v => {
    const ext = v.download && v.download.ext;
    if (ext && !set.includes(ext)) set.push(ext);
  });
  return set;
}

/** variant 展示行：源名 · 格式 · 大小 · 延迟（没有的数据不编） */
function variantLabel(variant, statusMap) {
  const parts = [variant.sourceName || '书源'];
  const ext = variant.download && variant.download.ext;
  if (ext) parts.push(ext.toUpperCase());
  const size = (variant.download && variant.download.size) || variant.size;
  if (size) parts.push(formatBytes(size));
  const ms = variantLatency(variant, statusMap);
  if (ms != null && isFinite(ms)) parts.push(Math.round(ms) + 'ms');
  if (!variant.download && variant.kind !== 'partial') parts.push('无下载');
  return parts.join(' · ');
}

/* ---------------- 3 下载队列 + 已在书架标记 ---------------- */
/* 状态：queued | downloading | done | failed(error) | cancelled。变换返回新数组。 */

function createDownloadQueue(items) {
  return (items || []).map((it, i) => ({
    id: it.queueId || 'dl-' + i + '-' + it.id,
    itemId: it.id, title: it.title || '未命名', sourceName: it.sourceName || '',
    item: it, status: 'queued', error: '', attempts: 0, progress: null,
  }));
}
function patchDl(queue, id, patch) {
  return (queue || []).map(x => (x.id === id ? { ...x, ...patch } : x));
}
function enqueueDownload(queue, item) {
  const list = queue || [];
  // 同一本书已在队列（排队/下载中）不重复入队
  if (list.some(x => x.itemId === item.id && (x.status === 'queued' || x.status === 'downloading'))) {
    return { queue: list, added: false, reason: '已在下载队列中' };
  }
  const entry = createDownloadQueue([{ ...item, queueId: 'dl-' + Date.now() + '-' + item.id }])[0];
  return { queue: [...list, entry], added: true, reason: '' };
}
function nextDownload(queue) {
  return (queue || []).find(x => x.status === 'queued') || null;
}
function startDownload(queue, id) {
  const it = (queue || []).find(x => x.id === id);
  if (!it || it.status !== 'queued') return queue;
  return patchDl(queue, id, { status: 'downloading', error: '', attempts: it.attempts + 1, progress: null });
}
function setDownloadProgress(queue, id, ratio) {
  if (ratio == null || !isFinite(ratio)) return queue;
  return patchDl(queue, id, { progress: Math.max(0, Math.min(1, ratio)) });
}
function completeDownload(queue, id) {
  return patchDl(queue, id, { status: 'done', progress: 1, error: '' });
}
function failDownload(queue, id, error) {
  return patchDl(queue, id, { status: 'failed', error: String(error || '下载失败'), progress: null });
}
function cancelDownload(queue, id) {
  const it = (queue || []).find(x => x.id === id);
  if (!it || it.status !== 'queued') return queue; // 下载中的一本不中断，如实保留
  return patchDl(queue, id, { status: 'cancelled' });
}
function retryDownload(queue, id) {
  const it = (queue || []).find(x => x.id === id);
  if (!it || it.status !== 'failed') return queue;
  return patchDl(queue, id, { status: 'queued', error: '' });
}
function clearFinishedDownloads(queue) {
  return (queue || []).filter(x => x.status === 'queued' || x.status === 'downloading');
}
function downloadQueueSummary(queue) {
  const s = { total: 0, queued: 0, downloading: 0, done: 0, failed: 0, cancelled: 0 };
  (queue || []).forEach(x => { s.total++; if (s[x.status] != null) s[x.status]++; });
  s.active = s.queued + s.downloading;
  return s;
}
const DOWNLOAD_STATUS_LABEL = {
  queued: '排队中', downloading: '下载中', done: '已加入书架',
  failed: '失败', cancelled: '已取消',
};

/** 给结果打「已在书架」标记（防重复下载）：按 ISBN/书名+作者与书架比对 */
function markInShelf(items, shelfBooks) {
  const shelf = shelfBooks || [];
  return (items || []).map(item => {
    const hit = shelf.find(b => sameBook(item, b));
    return hit ? { ...item, inShelf: true, shelfBookId: hit.id } : { ...item, inShelf: false };
  });
}

/* ---------------- 4 书籍详情预览模型 ---------------- */

/** 详情预览：简介/目录/格式大小，数据没有就如实「暂无」 */
function bookDetailPreview(item) {
  const it = item || {};
  const variants = it.variants && it.variants.length ? it.variants : [it];
  const toc = it.toc || (variants.find(v => v.toc && v.toc.length) || {}).toc || [];
  return {
    title: it.title || '未命名',
    author: it.author || '未知作者',
    summary: it.summary || (variants.find(v => v.summary) || {}).summary || '',
    summaryLabel: it.summary || variants.some(v => v.summary) ? '' : '暂无简介',
    toc: Array.isArray(toc) ? toc : [],
    tocLabel: toc && toc.length ? '' : '暂无目录信息（下载后可在阅读页查看）',
    isbn: it.isbn || '',
    year: it.year || null,
    formats: variants.map(v => ({
      sourceName: v.sourceName || '书源',
      ext: (v.download && v.download.ext) || '',
      sizeLabel: ((v.download && v.download.size) || v.size)
        ? formatBytes((v.download && v.download.size) || v.size) : '大小未知',
      downloadable: !!(v.download || v.kind === 'partial'),
    })),
  };
}

/* ---------------- 5 搜索联想 + 历史单删 ---------------- */

/**
 * 联想来源：搜索历史、想读标题/作者、当前结果标题（都是用户自己的数据，不内置热词）。
 * 前缀匹配优先，其次包含；去重、排除与输入完全相同者。
 */
function searchSuggestions(query, sources, limit) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const s = sources || {};
  const pool = [];
  (s.history || []).forEach(h => pool.push(h));
  (s.wishlist || []).forEach(w => { if (w.title) pool.push(w.title); if (w.author) pool.push(w.author); });
  (s.titles || []).forEach(t => pool.push(t));
  const seen = new Set();
  const prefix = [], contains = [];
  pool.forEach(raw => {
    const text = String(raw || '').trim();
    const low = text.toLowerCase();
    if (!text || low === q || seen.has(low)) return;
    if (low.startsWith(q)) { seen.add(low); prefix.push(text); }
    else if (low.includes(q)) { seen.add(low); contains.push(text); }
  });
  return [...prefix, ...contains].slice(0, limit || 6);
}
function removeHistoryItem(history, item) {
  return (history || []).filter(h => h !== item);
}

/* ---------------- 6 OPDS 分类 / 最新上架 ---------------- */

function entryTime(e) {
  const t = Date.parse((e && (e.updated || e.published)) || '');
  return isFinite(t) ? t : 0;
}
/** OPDS 条目排序：default 原序 | latest 最新上架（updated/published 降序，无日期靠后）| title 书名 */
function sortOpdsEntries(entries, mode) {
  const list = [...(entries || [])];
  if (mode === 'latest') {
    return list.sort((a, b) => entryTime(b) - entryTime(a) ||
      String(a.title || '').localeCompare(String(b.title || ''), 'zh'));
  }
  if (mode === 'title') {
    return list.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh'));
  }
  return list;
}
/**
 * OPDS 目录分流：子目录（分类入口）/ 书籍 / 最新上架（有日期的书按新→旧）。
 * categories 汇总条目自带 category 标签计数，供 UI 展示。
 */
function classifyOpdsEntries(entries) {
  const list = entries || [];
  const catalogs = list.filter(e => e.kind === 'catalog');
  const books = list.filter(e => e.kind !== 'catalog');
  const latest = sortOpdsEntries(books.filter(e => entryTime(e) > 0), 'latest');
  const catCount = new Map();
  list.forEach(e => (e.categories || []).forEach(c => {
    const name = typeof c === 'string' ? c : (c.label || c.term || '');
    if (name) catCount.set(name, (catCount.get(name) || 0) + 1);
  }));
  return {
    catalogs, books, latest,
    hasDates: latest.length > 0,
    categories: [...catCount.entries()].map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
  };
}
/** 按分类标签过滤条目（category 为空返回全部） */
function filterByCategory(entries, category) {
  if (!category) return entries || [];
  return (entries || []).filter(e => (e.categories || []).some(c =>
    (typeof c === 'string' ? c : (c.label || c.term || '')) === category));
}

/* ---------------- 7 想读可下载提醒 ---------------- */

/**
 * 打开发现页检查：想读里原本无下载、现在在书源结果里出现可下载版的书。
 * results 可为合并后条目（含 variants）。返回 [{wish, found}]，同书只报一次。
 */
function wishlistDownloadAlerts(wishlist, results) {
  const out = [];
  const seen = new Set();
  (wishlist || []).forEach(wish => {
    if (wish.download || wish.kind === 'partial') return; // 本来就能下，不算新出现
    const found = (results || []).find(r => {
      if (!sameBook(wish, r)) return false;
      const variants = r.variants && r.variants.length ? r.variants : [r];
      return variants.some(v => v.download || v.kind === 'partial');
    });
    if (found) {
      const key = bookMatchKey(wish) || wish.id;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ wish, found });
    }
  });
  return out;
}

module.exports = {
  normalizeIsbn, isValidIsbn10, isValidIsbn13, isbn10To13, parseIsbnInput, looksLikeIsbn,
  bookMatchKey, sameBook,
  sourceHealthBadge, partitionSourcesByHealth,
  mergeSearchResults, variantLabel, variantLatency,
  createDownloadQueue, enqueueDownload, nextDownload, startDownload, setDownloadProgress,
  completeDownload, failDownload, cancelDownload, retryDownload, clearFinishedDownloads,
  downloadQueueSummary, DOWNLOAD_STATUS_LABEL, markInShelf,
  bookDetailPreview, searchSuggestions, removeHistoryItem,
  sortOpdsEntries, classifyOpdsEntries, filterByCategory, entryTime,
  wishlistDownloadAlerts,
};
