'use strict';
/**
* 知阅 AI v0.6.8 — 书架纯逻辑（可 node 测试，不依赖 React Native）
* 继续阅读 / 进度角标 / 同步角标 / 系列分组 / 重复检测 / 导入队列 / 详情行 / 导出文本
* book 形状见 store.js：{id,title,author,category,addedAt,lastReadAt,pinned,finished,
* progress:{chapter,paragraph,updatedAt},chapters,chars,chapterParas,totalParas,
* coverFile,fingerprint,syncedOnly,r2FileKey,notes[],bookmarks[],format,series?}
*/
const { progressRatio, bookStatus, lastReadTime, STATUS_LABEL} = require('./library');

/* ---------------- 标题/作者规范化（重复检测与系列识别共用） ---------------- */

/** 去空白/标点/书名号/常见版本后缀，仅用于比较，不改原题 */
function normalizeTitle(s) {
return String(s || '')
.replace(/[《》「」『』\[\]()（）·・\-—_：:，,。.、\s]/g, '')
.replace(/(修订版|增订版|纪念版|典藏版|全本|完整版|精校版|校订版)$/g, '')
.toLowerCase();
}
function normalizeAuthor(s) {
return String(s || '')
.replace(/[\[\]()（）\s·・,，、]/g, '')
.replace(/^(著|作者|译者?)[:：]?/, '')
.replace(/(著|译|编著|主编)$/, '')
.toLowerCase();
}

/* ---------------- 1 继续阅读 ---------------- */

/**
* 最近在读的一本：阅读中（未读完、有进度）里 lastReadTime 最大者；
* 正文未下载（syncedOnly）的排后面（本地有正文优先直达）。没有则 null。
*/
function continueReadingBook(books) {
const reading = (books || []).filter(b => b && bookStatus(b) === 'reading');
if (!reading.length) return null;
return [...reading].sort((a, b) =>
((a.syncedOnly? 1: 0) - (b.syncedOnly? 1: 0)) ||
lastReadTime(b) - lastReadTime(a))[0];
}

/** 继续阅读卡文案模型：进度百分比 + 上次位置（第几章） */
function continueReadingModel(book) {
if (!book) return null;
const ratio = progressRatio(book);
const chapter = (book.progress && book.progress.chapter) || 0;
return {
book,
percent: Math.round(ratio * 100),
ratio,
positionLabel: book.chapters
? '上次读到第 ' + Math.min(chapter + 1, book.chapters) + ' / ' + book.chapters + ' 章'
: '上次读到第 ' + (chapter + 1) + ' 章',
lastReadAt: lastReadTime(book),
missingContent:!!book.syncedOnly,
};
}

/* ---------------- 2 进度角标 ---------------- */

/**
* 网格封面进度模型：已读完打勾；阅读中显示进度条+百分比；未开始不显示。
* showBar=false 时 UI 不渲染进度条/百分比（未开始）。
*/
function progressBadge(book) {
const st = bookStatus(book);
const ratio = st === 'finished'? 1: progressRatio(book);
if (st === 'finished') {
return { kind: 'finished', ratio: 1, percent: 100, showBar: true, check: true, label: '已读完'};
}
if (st === 'reading' && ratio > 0) {
const percent = Math.max(1, Math.min(99, Math.round(ratio * 100)));
return { kind: 'reading', ratio, percent, showBar: true, check: false, label: '已读 ' + percent + '%'};
}
// 有章节进度但比例极小（ratio≈0）：仍算阅读中，显示 1% 起步条
if (st === 'reading') {
return { kind: 'reading', ratio: 0.01, percent: 1, showBar: true, check: false, label: '已读 1%'};
}
return { kind: 'todo', ratio: 0, percent: 0, showBar: false, check: false, label: '未开始'};
}

/* ---------------- 8 同步状态角标 ---------------- */

/**
* 依据现有字段推导，证据不足不冒充已同步：
* - syncedOnly（同步占位、正文不在本机）=> 正文未下载
* - fingerprint 在已同步文件清单里 / 带 r2FileKey / fileSynced 标记 => 已同步
* - 其余（含同步未开启、从未同步）=> 仅本地
* opts: { fileSyncedFps?: string[], syncEnabled?: boolean}
*/
function syncBadge(book, opts) {
const o = opts || {};
if (!book) return { kind: 'local', label: '仅本地'};
if (book.syncedOnly) return { kind: 'missing', label: '正文未下载'};
const fps = o.fileSyncedFps || [];
const synced = book.fileSynced === true ||
!!book.r2FileKey ||
(book.fingerprint && fps.includes(book.fingerprint));
if (synced && o.syncEnabled!== false) return { kind: 'synced', label: '已同步'};
return { kind: 'local', label: '仅本地'};
}

/* ---------------- 5 系列/合集分组 ---------------- */

const CN_NUM = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9};
function cnToNum(s) {
const t = String(s || '');
if (/^\d+$/.test(t)) return parseInt(t, 10);
if (t === '十') return 10;
const m = /^([一二两三四五六七八九])?十([一二两三四五六七八九])?$/.exec(t);
if (m) return (m[1]? CN_NUM[m[1]]: 1) * 10 + (m[2]? CN_NUM[m[2]]: 0);
return CN_NUM[t]!= null? CN_NUM[t]: null;
}
const NUM = '(\\d{1,3}|[一二两三四五六七八九十]{1,3})';

/**
* 从书名识别系列：返回 {name, index, indexLabel} 或 null。
* 识别：第N卷/册/部/集/篇、（N）、上/中/下册(卷)、尾随数字（须有分隔符或中文书名+数字）。
* 显式 book.series（字符串或 {name,index}）优先。
*/
function parseSeries(book) {
if (!book) return null;
if (book.series) {
if (typeof book.series === 'string' && book.series.trim()) {
return { name: book.series.trim(), index: book.seriesIndex || null,
indexLabel: book.seriesIndex? '第 ' + book.seriesIndex + ' 册': ''};
}
if (typeof book.series === 'object' && book.series.name) {
const idx = book.series.index!= null? book.series.index: null;
return { name: String(book.series.name).trim(), index: idx,
indexLabel: idx!= null? '第 ' + idx + ' 册': ''};
}
}
const title = String(book.title || '').trim();
if (!title) return null;
let m;
// X 第N卷/册/部/集/篇/辑（可带副标题：X 第2卷 副题）
m = new RegExp('^(.+?)[\\s·・:：\\-—]*第\\s*' + NUM + '\\s*[卷册部集篇辑]').exec(title);
if (m && m[1].trim().length >= 2) {
const idx = cnToNum(m[2]);
return { name: cleanSeriesName(m[1]), index: idx,
indexLabel: idx!= null? '第 ' + idx + ' 册': ''};
}
// X（上/中/下）册/卷 或 X 上册
m = /^(.+?)([\s·・:：\-—]+|[（(]\s*|\s*)(上|中|下)\s*[册卷部]?\s*[）)]?$/.exec(title);
if (m && m[1].trim().length >= 2 && (/[\s·・:：\-—（(]/.test(m[2]) || /[册卷部）)]/.test(title.slice(m[1].length + m[2].length)))) {
m = [m[0], m[1], m[3]];
const idx = { 上: 1, 中: 2, 下: 3}[m[2]];
return { name: cleanSeriesName(m[1]), index: idx, indexLabel: m[2] + '册'};
}
// X（N）/ X(N) / X【N】
m = new RegExp('^(.+?)[（(【\\[]\\s*' + NUM + '\\s*[）)】\\]]\\s*$').exec(title);
if (m && m[1].trim().length >= 2) {
const idx = cnToNum(m[2]);
return { name: cleanSeriesName(m[1]), index: idx,
indexLabel: idx!= null? '第 ' + idx + ' 册': ''};
}
// X · N / X - N / X：N（分隔符+尾随数字）
m = /^(.+?)[\s·・:：\-—]+(\d{1,3})\s*$/.exec(title);
if (m && m[1].trim().length >= 2) {
const idx = parseInt(m[2], 10);
return { name: cleanSeriesName(m[1]), index: idx, indexLabel: '第 ' + idx + ' 册'};
}
return null;
}
function cleanSeriesName(s) {
return String(s || '').replace(/[《》「」『』\s·・:：\-—]+$/g, '').replace(/^[《「『]+/, '').trim();
}

/**
* 分组：同系列 >=2 本折叠成组（组内按册序），其余单本。
* 保持首次出现顺序（输入已排序时组位置=组内第一本位置）。
* 返回 [{type:'series', key, name, books, count} | {type:'single', key, book}]
*/
function groupBooksBySeries(books) {
const list = books || [];
const byName = new Map();
const parsed = list.map(b => ({ book: b, series: parseSeries(b)}));
parsed.forEach(p => {
if (!p.series) return;
const key = normalizeTitle(p.series.name);
if (!byName.has(key)) byName.set(key, []);
byName.get(key).push(p);
});
const out = [];
const emitted = new Set();
parsed.forEach(p => {
const key = p.series? normalizeTitle(p.series.name): null;
const group = key? byName.get(key): null;
if (group && group.length >= 2) {
if (emitted.has(key)) return;
emitted.add(key);
const sorted = [...group].sort((a, b) =>
((a.series.index == null? 999: a.series.index) -
(b.series.index == null? 999: b.series.index)) ||
String(a.book.title || '').localeCompare(String(b.book.title || ''), 'zh'));
out.push({ type: 'series', key: 'series:' + key, name: p.series.name,
books: sorted.map(x => x.book), count: sorted.length});
} else {
out.push({ type: 'single', key: 'book:' + p.book.id, book: p.book});
}
});
return out;
}

/**
* 展平为 FlatList 行（单列）：系列头行 + 展开时的书行。
* grid 时书按 columns 分块成行；list 时一本一行。
* 行：{type:'seriesHeader',group,collapsed} | {type:'books',key,books:[...]}
*/
function shelfRows(groups, collapsedKeys, columns) {
const cols = Math.max(1, columns || 1);
const collapsed = collapsedKeys instanceof Set? collapsedKeys: new Set(collapsedKeys || []);
const rows = [];
(groups || []).forEach(g => {
if (g.type === 'series') {
const isCollapsed = collapsed.has(g.key);
rows.push({ type: 'seriesHeader', key: g.key, group: g, collapsed: isCollapsed});
if (!isCollapsed) pushBookRows(rows, g.books, cols, g.key);
} else {
pushBookRows(rows, [g.book], cols, g.key);
}
});
// grid 分块会把单本各自占一行——合并相邻单本行填满列数（系列头/系列书行不合并）
if (cols > 1) return mergeSingleRows(rows, cols);
return rows;
}
function pushBookRows(rows, books, cols, keyPrefix) {
for (let i = 0; i < books.length; i += cols) {
rows.push({ type: 'books', key: keyPrefix + ':' + i, books: books.slice(i, i + cols),
inSeries: String(keyPrefix).startsWith('series:')});
}
}
function mergeSingleRows(rows, cols) {
const out = [];
let pending = null;
const flush = () => { if (pending) { out.push(pending); pending = null;}};
rows.forEach(r => {
if (r.type === 'books' &&!r.inSeries) {
if (!pending) pending = { type: 'books', key: 'row:' + r.books[0].id, books: [], inSeries: false};
r.books.forEach(b => {
if (pending.books.length >= cols) { flush(); pending = { type: 'books', key: 'row:' + b.id, books: [], inSeries: false};}
pending.books.push(b);
});
} else { flush(); out.push(r);}
});
flush();
return out;
}

/** 系列组汇总：已读完册数 / 平均进度 */
function seriesSummary(group) {
const books = (group && group.books) || [];
const finished = books.filter(b => bookStatus(b) === 'finished').length;
const avg = books.length
? books.reduce((s, b) => s + progressBadge(b).ratio, 0) / books.length: 0;
return { count: books.length, finished, percent: Math.round(avg * 100)};
}

/* ---------------- 6 重复书检测 ---------------- */

function editDistance(a, b) {
const m = a.length, n = b.length;
if (!m) return n; if (!n) return m;
let prev = Array.from({ length: n + 1}, (_, j) => j);
for (let i = 1; i <= m; i++) {
const cur = [i];
for (let j = 1; j <= n; j++) {
cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1]? 0: 1));
}
prev = cur;
}
return prev[n];
}
function titleSimilarity(a, b) {
const x = normalizeTitle(a), y = normalizeTitle(b);
if (!x ||!y) return 0;
if (x === y) return 1;
if (x.includes(y) || y.includes(x)) return Math.min(x.length, y.length) / Math.max(x.length, y.length);
return 1 - editDistance(x, y) / Math.max(x.length, y.length);
}

/**
* 导入前重复检测。incoming: {title, author, chars, fingerprint, fileName}
* （只有文件名时用文件名去扩展名当标题粗判，标题相似才提示，不误报。）
* 返回 [{book, level:'exact'|'likely', reason}]，exact 在前。
*/
function findDuplicateCandidates(incoming, books) {
const inc = incoming || {};
const incTitle = inc.title || String(inc.fileName || '').replace(/\.[^.]+$/, '');
const incAuthor = normalizeAuthor(inc.author);
const out = [];
(books || []).forEach(book => {
if (!book) return;
if (inc.fingerprint && book.fingerprint && inc.fingerprint === book.fingerprint) {
out.push({ book, level: 'exact', reason: '内容指纹相同'});
return;
}
const sim = titleSimilarity(incTitle, book.title);
const authorEq =!!incAuthor && incAuthor === normalizeAuthor(book.author);
const charsClose = inc.chars > 0 && book.chars > 0 &&
Math.abs(inc.chars - book.chars) / Math.max(inc.chars, book.chars) < 0.05;
if (sim === 1 && (authorEq ||!incAuthor ||!book.author)) {
out.push({ book, level: authorEq || charsClose? 'exact': 'likely',
reason: authorEq? '书名与作者相同': '书名相同'});
} else if (sim >= 0.85 && (authorEq || charsClose)) {
out.push({ book, level: 'likely',
reason: authorEq? '书名相近且作者相同': '书名相近且字数接近'});
}
});
return out.sort((a, b) => (a.level === 'exact'? 0: 1) - (b.level === 'exact'? 0: 1));
}

/**
* 合并重复书的 patch：只补缺失字段，绝不覆盖进度/笔记/书签/分类等已有数据。
* incomingMeta: 解析出的 {author, coverFile, chapters, chars, format}
*/
function mergeDuplicatePatch(existing, incomingMeta) {
const e = existing || {}, m = incomingMeta || {};
const patch = {};
if (!e.author && m.author) patch.author = m.author;
if (!e.coverFile && m.coverFile) patch.coverFile = m.coverFile;
if (!e.chars && m.chars) patch.chars = m.chars;
if (!e.chapters && m.chapters) patch.chapters = m.chapters;
if (!e.format && m.format) patch.format = m.format;
if (e.syncedOnly && m.hasContent) patch.syncedOnly = false;
return patch;
}

/* ---------------- 7 导入队列（纯逻辑） ---------------- */
/* 状态：queued 排队 | importing 导入中 | done 成功 | duplicate 已在书架(合并跳过)
* failed 失败(带 error) | cancelled 已取消。所有变换返回新数组。 */

function createImportQueue(files) {
return (files || []).map((f, i) => ({
id: f.id || 'imp-' + i + '-' + (f.name || 'file'),
name: f.name || '未命名文件', uri: f.uri || '', size: f.size || null,
status: 'queued', error: '', bookTitle: '', attempts: 0,
}));
}
function patchQueueItem(queue, id, patch) {
return (queue || []).map(it => (it.id === id? {...it,...patch}: it));
}
function nextQueued(queue) {
return (queue || []).find(it => it.status === 'queued') || null;
}
function startQueueItem(queue, id) {
const it = (queue || []).find(x => x.id === id);
if (!it || it.status!== 'queued') return queue;
return patchQueueItem(queue, id, { status: 'importing', error: '', attempts: it.attempts + 1});
}
function completeQueueItem(queue, id, result) {
const r = result || {};
return patchQueueItem(queue, id, {
status: r.duplicate? 'duplicate': 'done',
bookTitle: r.bookTitle || '', error: '',
});
}
function failQueueItem(queue, id, error) {
return patchQueueItem(queue, id, { status: 'failed', error: String(error || '导入失败')});
}
/** 只取消排队中的；导入中的一本无法中断解析，如实返回原队列 */
function cancelQueueItem(queue, id) {
const it = (queue || []).find(x => x.id === id);
if (!it || it.status!== 'queued') return queue;
return patchQueueItem(queue, id, { status: 'cancelled'});
}
function cancelPendingQueue(queue) {
return (queue || []).map(it => (it.status === 'queued'? {...it, status: 'cancelled'}: it));
}
function retryFailedQueue(queue) {
return (queue || []).map(it =>
(it.status === 'failed'? {...it, status: 'queued', error: ''}: it));
}
function queueSummary(queue) {
const s = { total: 0, queued: 0, importing: 0, done: 0, duplicate: 0, failed: 0, cancelled: 0};
(queue || []).forEach(it => { s.total++; if (s[it.status]!= null) s[it.status]++;});
s.finished = s.queued === 0 && s.importing === 0;
s.settled = s.done + s.duplicate + s.failed + s.cancelled;
return s;
}
const QUEUE_STATUS_LABEL = {
queued: '排队中', importing: '导入中', done: '已导入',
duplicate: '已在书架', failed: '失败', cancelled: '已取消',
};

/* ---------------- 3 筛选摘要 ---------------- */
function activeFilterCount({ status, category, query} = {}) {
let n = 0;
if (status && status!== 'all') n++;
if (category && category!== '全部') n++;
if (query && String(query).trim()) n++;
return n;
}

/* ---------------- 4 长按菜单：编辑校验 / 换封面文件名 / 详情 / 导出 ---------------- */

function validateBookEdit(input) {
const title = String((input && input.title) || '').trim();
const author = String((input && input.author) || '').trim();
if (!title) return { ok: false, error: '书名不能为空'};
if (title.length > 120) return { ok: false, error: '书名太长（最多 120 字）'};
if (author.length > 60) return { ok: false, error: '作者太长（最多 60 字）'};
return { ok: true, patch: { title, author}};
}

const COVER_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'gif'];
/** 换封面落盘文件名（covers/ 目录内，BookCover 按 coverFile 读取）；非图片返回 '' */
function coverFileName(bookId, uriOrName, mimeType) {
let ext = '';
const m = /\.([a-zA-Z0-9]+)(?:\?|#|$)/.exec(String(uriOrName || ''));
if (m) ext = m[1].toLowerCase();
if (!ext && mimeType) ext = String(mimeType).split('/')[1] || '';
if (ext === 'jpeg') ext = 'jpg';
if (!COVER_EXTS.includes(ext)) return '';
return String(bookId || 'book') + '-custom-' + Date.now().toString(36) + '.' + ext;
}

function formatBytes(n) {
if (n == null ||!(n >= 0)) return '';
if (n < 1024) return n + ' B';
if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}
function formatDateTime(ts) {
if (!ts) return '暂无记录';
const d = new Date(ts);
const p = x => String(x).padStart(2, '0');
return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

/**
* 详情行：字数/大小/导入时间/笔记数等。fileSize 由 UI 读正文文件大小传入，
* 没有就如实「暂无记录」，不拿字数冒充文件大小。
*/
function bookDetailRows(book, opts) {
const b = book || {}, o = opts || {};
const badge = progressBadge(b);
const series = parseSeries(b);
const rows = [
{ label: '作者', value: b.author || '未知作者'},
{ label: '分类', value: b.category || '未分类'},
{ label: '状态', value: STATUS_LABEL[bookStatus(b)] +
(badge.kind === 'reading'? ' · 已读 ' + badge.percent + '%': '')},
{ label: '章节', value: b.chapters? b.chapters + ' 章': '暂无记录'},
{ label: '字数', value: b.chars
? (b.chars >= 10000? (b.chars / 10000).toFixed(1) + ' 万字': b.chars + ' 字')
: '暂无记录'},
{ label: '正文大小', value: b.syncedOnly? '正文未下载'
: (o.fileSize!= null? formatBytes(o.fileSize): '暂无记录')},
{ label: '格式', value: b.format? String(b.format).toUpperCase(): '暂无记录'},
{ label: '导入时间', value: formatDateTime(b.addedAt)},
{ label: '最近阅读', value: b.lastReadAt || (b.progress && b.progress.updatedAt && badge.kind!== 'todo')
? formatDateTime(lastReadTime(b)): '尚未开始'},
{ label: '笔记', value: (b.notes || []).length + ' 条'},
{ label: '书签', value: (b.bookmarks || []).length + ' 个'},
{ label: '同步', value: syncBadge(b, o).label},
];
if (series) rows.splice(2, 0, { label: '系列', value: series.name +
(series.indexLabel? ' · ' + series.indexLabel: '')});
return rows;
}

/** 导出整本为纯文本（content: {title,author,chapters:[{title,paragraphs[]}]}） */
function buildBookExportText(book, content) {
const c = content || {};
const lines = ['《' + ((book && book.title) || c.title || '未命名') + '》'];
const author = (book && book.author) || c.author;
if (author) lines.push('作者：' + author);
lines.push('');
(c.chapters || []).forEach(ch => {
if (ch.title) lines.push(ch.title, '');
(ch.paragraphs || []).forEach(p => { if (String(p).trim()) lines.push(String(p).trim(), '');});
});
return lines.join('\n');
}
function exportFileName(book) {
const safe = String((book && book.title) || 'book').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60);
return safe + '.txt';
}

module.exports = {
normalizeTitle, normalizeAuthor,
continueReadingBook, continueReadingModel,
progressBadge, syncBadge,
parseSeries, groupBooksBySeries, shelfRows, seriesSummary,
titleSimilarity, findDuplicateCandidates, mergeDuplicatePatch,
createImportQueue, nextQueued, startQueueItem, completeQueueItem, failQueueItem,
cancelQueueItem, cancelPendingQueue, retryFailedQueue, queueSummary, QUEUE_STATUS_LABEL,
activeFilterCount, validateBookEdit, coverFileName,
formatBytes, formatDateTime, bookDetailRows, buildBookExportText, exportFileName,
};
