'use strict';
/**
 * 知阅 AI — 统一图书来源接口（可扩展，可 node 测试）
 *
 * 每个来源归一化为统一条目：
 * { id, source, title, author, year, languages[], coverUrl, summary,
 *   download: {url, ext} | null, iaIds: [], pageUrl, downloadable, note }
 *
 * 合法来源：Project Gutenberg(Gutendex) / Open Library + Internet Archive(仅公版可下载)
 * / OPDS 自定义。未来接入获授权服务时在此新增来源实现即可，UI 不用改。
 * 不实现绕过授权限制的下载：无开放全文的条目标注「无开放下载」并给官方页面入口。
 */
const {
  gutendexUrl, normalizeGutenbergBook, parseOpds,
  parseOpenSearchTemplate, opdsSearchUrl, knownOpdsSearchTemplate,
} = require('./discover');

/**
 * 解析 OPDS 目录的搜索模板（真实请求）：
 * feed 已解析时传 parsedFeed 可省一次请求。顺序：
 * 1) feed 的 rel="search" 若本身带 {searchTerms} 直接用；
 * 2) 若指向 OpenSearch 描述文档，抓取并解析 Url template；
 * 3) 描述文档不可用时用已知域名回退模板（Gutenberg osd 实测 404）。
 * 返回模板字符串；该源不支持搜索时返回 ''。
 */
async function fetchOpdsSearchTemplate(catalogUrl, headers, parsedFeed) {
  let feed = parsedFeed;
  if (!feed) {
    const res = await fetch(catalogUrl, { headers });
    if (!res.ok) throw new Error('书源服务返回 ' + res.status);
    feed = parseOpds(await res.text(), catalogUrl);
  }
  const link = feed.searchLink;
  if (link && link.href.includes('{searchTerms}')) return link.href;
  if (link) {
    try {
      const res = await fetch(link.href, { headers });
      if (res.ok) {
        const template = parseOpenSearchTemplate(await res.text());
        if (template) return template;
      }
    } catch (e) { /* 描述文档不可达，走回退 */ }
  }
  return knownOpdsSearchTemplate(catalogUrl) || knownOpdsSearchTemplate(link && link.href);
}

/** 用搜索模板真实搜索 OPDS 源，返回归一化条目；不支持搜索时抛 OPDS_NO_SEARCH */
async function searchOpdsSource(catalogUrl, query, headers, parsedFeed) {
  const template = await fetchOpdsSearchTemplate(catalogUrl, headers, parsedFeed);
  if (!template) {
    const err = new Error('该源不支持搜索，仅浏览目录');
    err.code = 'OPDS_NO_SEARCH';
    throw err;
  }
  const url = opdsSearchUrl(template, query);
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error('书源服务返回 ' + res.status);
  return parseOpds(await res.text(), url).entries;
}

const SOURCE_DEFS = [
  { key: 'gutenberg', name: '公版书库', type: 'Gutendex API', formats: 'EPUB/TXT',
    capability: '可下载全文', desc: 'Project Gutenberg 公版图书，中英文可直接下载' },
  { key: 'gutenbergOpds', name: 'Gutenberg OPDS', type: 'OPDS 目录', formats: 'EPUB/TXT',
    capability: '可下载全文', desc: 'Project Gutenberg 官方 OPDS 搜索与目录浏览' },
  { key: 'wikisource', name: '维基文库', type: 'MediaWiki API', formats: 'TXT',
    capability: '可下载全文', desc: '中文维基文库公版古籍与经典，分回整本下载' },
  { key: 'openlibrary', name: 'Open Library', type: '书目 API', formats: 'EPUB/TXT(公版)',
    capability: '书目+公版下载', desc: '全球书目搜索；Internet Archive 公版全文可下载，其余官方入口' },
  { key: 'archive', name: 'Internet Archive', type: '全文检索 API', formats: 'EPUB/TXT(公版)',
    capability: '公版可下载/受限需借阅', desc: '互联网档案馆全文直搜，受限借阅书拒绝下载' },
  { key: 'googlebooks', name: 'Google Books', type: '书目 API', formats: 'EPUB/PDF(公版)',
    capability: '以书目信息为主', desc: '仅公版且提供下载链接时可下载，其余官方预览/购买入口；无 key 有配额' },
  { key: 'opds', name: 'OPDS 书源', type: 'OPDS 目录', formats: 'EPUB/TXT',
    capability: '视目录而定', desc: '预置 Gutenberg 目录，也可填你自己的 Calibre / NAS 目录' },
];

const SOURCE_LABELS = Object.fromEntries(SOURCE_DEFS.map(d => [d.key, d.name]));

/** 条目可用状态：download 可直接下载 / check 下载时校验授权 / metadata 仅书目 / borrow 需借阅购买 */
function availabilityOf(item) {
  if (!item) return { kind: 'metadata', label: '仅书目信息' };
  if (item.download) return { kind: 'download', label: '可下载 ' + (item.download.ext || '').toUpperCase() };
  if (item.source === 'wikisource') return { kind: 'download', label: '可下载 TXT' };
  if (item.source === 'archive' || (item.source === 'openlibrary' && item.downloadable)) {
    return { kind: 'check', label: '公版可下载（校验授权）' };
  }
  if (item.source === 'gutenbergOpds' && item.navUrl) return { kind: 'download', label: '可下载 EPUB' };
  if (item.navUrl) return { kind: 'metadata', label: '目录' };
  return { kind: 'metadata', label: '仅书目信息' };
}

/** 预置 OPDS 目录（2026-12-27 实测可达；Standard Ebooks OPDS 需会员登录、Feedbooks 被 Cloudflare 拦截，未预置） */
const PRESET_OPDS = [
  { label: 'Gutenberg 目录', url: 'https://www.gutenberg.org/ebooks.opds/' },
];

/** 分类发现预设查询（真实查询，不是模拟数据） */
const DISCOVER_CATEGORIES = [
  { key: 'zh-classic', label: '中文公版', source: 'gutenberg', query: '', languages: 'zh' },
  { key: 'en-classic', label: '英文经典', source: 'gutenberg', query: '', languages: 'en' },
  { key: 'honglou', label: '红楼梦', source: 'gutenberg', query: '红楼梦', languages: 'zh,en' },
  { key: 'sanguo', label: '三国演义', source: 'gutenberg', query: '三国演义', languages: 'zh,en' },
  { key: 'shakespeare', label: '莎士比亚', source: 'openlibrary', query: 'Shakespeare' },
  { key: 'austen', label: '简·奥斯汀', source: 'openlibrary', query: 'Jane Austen' },
  { key: 'philosophy', label: '哲学', source: 'openlibrary', query: 'philosophy' },
  { key: 'science', label: '科学', source: 'openlibrary', query: 'science' },
];

/* ---------------- Open Library ---------------- */

const OL_FIELDS = 'key,title,author_name,first_publish_year,cover_i,ia,language,isbn,' +
  'edition_count,has_fulltext,public_scan_b,publisher';

/** 判断查询类型：ISBN（10/13 位）走 isbn 参数，其余全文 q */
function openLibraryUrl(query, limit, offset) {
  const q = String(query || '').trim();
  const isbn = q.replace(/[-\s]/g, '');
  let param;
  if (/^(97[89])?\d{9}[\dXx]$/.test(isbn) && (isbn.length === 10 || isbn.length === 13)) {
    param = 'isbn=' + encodeURIComponent(isbn);
  } else {
    param = 'q=' + encodeURIComponent(q);
  }
  return 'https://openlibrary.org/search.json?' + param +
    '&limit=' + (limit || 30) + '&offset=' + (offset || 0) + '&fields=' + OL_FIELDS;
}

function normalizeOpenLibraryDoc(doc) {
  const iaIds = Array.isArray(doc.ia) ? doc.ia.filter(Boolean) : [];
  const hasPublic = doc.public_scan_b === true;
  return {
    id: 'ol-' + (doc.key || doc.title || ''),
    source: 'openlibrary',
    title: doc.title || '未命名',
    author: (doc.author_name || []).join('、'),
    year: doc.first_publish_year || null,
    languages: doc.language || [],
    coverUrl: doc.cover_i ? 'https://covers.openlibrary.org/b/id/' + doc.cover_i + '-M.jpg' : '',
    summary: [
      doc.edition_count ? doc.edition_count + ' 个版本' : '',
      (doc.publisher || [])[0] || '',
    ].filter(Boolean).join(' · '),
    download: null, // 需查 IA 元数据确认公版后才生成，见 pickIaDownload
    iaIds,
    pageUrl: doc.key ? 'https://openlibrary.org' + doc.key : 'https://openlibrary.org',
    downloadable: iaIds.length > 0 && (hasPublic || doc.has_fulltext === true),
    note: iaIds.length === 0 ? '无开放下载'
      : hasPublic ? 'Internet Archive 公版全文，可下载'
      : doc.has_fulltext ? '可能有公版全文，下载时校验授权'
      : '无开放下载，可在官方页面借阅/购买',
  };
}

/**
 * 从 Internet Archive 元数据中挑可下载文件。
 * access-restricted-item 为 true 的是受限借阅书，绝不下载，返回 null。
 * 优先 epub，其次 *_djvu.txt 纯文本。
 */
function pickIaDownload(metadata) {
  if (!metadata || !metadata.metadata) return null;
  const md = metadata.metadata;
  if (md['access-restricted-item'] === true || md['access-restricted-item'] === 'true') return null;
  const id = md.identifier;
  if (!id) return null;
  const files = (metadata.files || []).map(f => f.name).filter(Boolean);
  const epub = files.find(n => n.toLowerCase().endsWith('.epub'));
  if (epub) return { url: 'https://archive.org/download/' + id + '/' + encodeURIComponent(epub), ext: 'epub' };
  const txt = files.find(n => n.toLowerCase().endsWith('_djvu.txt')) ||
    files.find(n => n.toLowerCase().endsWith('.txt') && !n.includes('_meta') && !n.includes('_files'));
  if (txt) return { url: 'https://archive.org/download/' + id + '/' + encodeURIComponent(txt), ext: 'txt' };
  return null;
}

function iaMetadataUrl(iaId) {
  return 'https://archive.org/metadata/' + encodeURIComponent(iaId);
}

/* ---------------- Gutenberg / OPDS 归一化 ---------------- */

function normalizeGutenbergItem(b) {
  const n = normalizeGutenbergBook(b);
  return {
    id: n.id, source: 'gutenberg', title: n.title, author: n.author,
    year: null, languages: n.languages, coverUrl: '',
    summary: n.downloadCount ? n.downloadCount + ' 次下载' : '',
    download: n.download, iaIds: [],
    pageUrl: 'https://www.gutenberg.org/ebooks/' + String(n.id).replace('gut-', ''),
    downloadable: !!n.download,
    note: n.download ? '公版图书，可直接下载' : '无可导入格式',
  };
}

function normalizeOpdsEntry(e) {
  return {
    id: e.id, source: 'opds', title: e.title, author: e.author,
    year: null, languages: [], coverUrl: '', summary: e.summary || '',
    download: e.download, iaIds: [], pageUrl: e.navUrl || '',
    downloadable: !!e.download, navUrl: e.navUrl || '',
    note: e.download ? '可下载' : e.navUrl ? '子目录' : '无下载链接',
  };
}

/* ---------------- 维基文库（中文 Wikisource，MediaWiki API） ---------------- */

const WIKISOURCE_API = 'https://zh.wikisource.org/w/api.php';

function wikisourceSearchUrl(query, limit, offset) {
  return WIKISOURCE_API + '?action=query&list=search&srnamespace=0&format=json&srlimit=' +
    (limit || 30) + '&sroffset=' + (offset || 0) + '&srsearch=' + encodeURIComponent(query || '');
}

/** 默认推荐：无关键词时列中文经典（真实查询） */
const WIKISOURCE_DEFAULT_QUERY = '紅樓夢 OR 西遊記 OR 三國演義 OR 水滸傳 OR 論語 OR 史記';

function normalizeWikisourceHit(hit) {
  const title = hit.title || '未命名';
  const snippet = String(hit.snippet || '').replace(/<[^>]+>/g, '').slice(0, 120);
  return {
    id: 'ws-' + title, source: 'wikisource', title,
    author: '', year: null, languages: ['zh'], coverUrl: '',
    summary: snippet, download: null, iaIds: [],
    pageUrl: 'https://zh.wikisource.org/wiki/' + encodeURIComponent(title),
    downloadable: true, wikisourceTitle: title,
    note: '维基文库公版文本，可直接下载',
  };
}

function wikisourceSubpagesUrl(title) {
  return WIKISOURCE_API + '?action=query&list=allpages&apnamespace=0&aplimit=500&format=json&apprefix=' +
    encodeURIComponent(title + '/');
}

function wikisourceExtractUrl(titles) {
  return WIKISOURCE_API + '?action=query&prop=extracts&explaintext=1&format=json&titles=' +
    titles.map(encodeURIComponent).join('|');
}

/** 清理 extracts 纯文本：去导航行（回目录/下一回等）、压缩空行 */
function cleanWikisourceText(text) {
  return String(text || '')
    .split('\n')
    .filter(line => !/^((回目录|上一回|下一回|上一章|下一章|返回|目錄|目录)[\s　]*)+$/.test(line.trim()))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 把维基文库条目组装成整本书 TXT：有子页面（分回/分章）时逐章拼接，
 * 每章以「第X章 标题」起头供解析器识别章节；无子页面用本页正文。
 * extractsByTitle: {title: extractText}
 */
function buildWikisourceBook(title, subpageTitles, extractsByTitle) {
  const parts = [title, ''];
  const subs = (subpageTitles || []).filter(t => cleanWikisourceText(extractsByTitle[t]).length > 50);
  if (subs.length >= 2) {
    subs.forEach((t, i) => {
      const chapTitle = t.split('/').slice(1).join('/') || ('第' + (i + 1) + '章');
      parts.push('第' + (i + 1) + '章 ' + chapTitle, '', cleanWikisourceText(extractsByTitle[t]), '');
    });
  } else {
    parts.push(cleanWikisourceText(extractsByTitle[title]));
  }
  return parts.join('\n');
}

/* ---------------- Internet Archive 全文直搜 ---------------- */

function archiveSearchUrl(query, limit, page) {
  const q = '(' + String(query || '').trim() + ') AND mediatype:texts';
  return 'https://archive.org/advancedsearch.php?q=' + encodeURIComponent(q) +
    '&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=date&fl[]=language' +
    '&rows=' + (limit || 30) + '&page=' + (page || 1) + '&output=json';
}

function normalizeArchiveDoc(doc) {
  const id = doc.identifier || '';
  return {
    id: 'ia-' + id, source: 'archive', title: doc.title || '未命名',
    author: Array.isArray(doc.creator) ? doc.creator.join('、') : (doc.creator || ''),
    year: doc.date ? String(doc.date).slice(0, 4) : null,
    languages: doc.language ? [].concat(doc.language) : [],
    coverUrl: id ? 'https://archive.org/services/img/' + id : '',
    summary: '', download: null, iaIds: id ? [id] : [],
    pageUrl: 'https://archive.org/details/' + id,
    downloadable: true,
    note: '下载时校验授权：公版可下载，受限借阅不下载',
  };
}

/* ---------------- Google Books（书目为主，公版才可下载） ---------------- */

function googleBooksUrl(query, startIndex) {
  return 'https://www.googleapis.com/books/v1/volumes?q=' + encodeURIComponent(query || '') +
    '&maxResults=20&startIndex=' + (startIndex || 0) + '&printType=books';
}

/**
 * 仅 accessInfo.publicDomain 且有 epub/pdf downloadLink 时可下载；
 * 其余一律仅书目信息 + 官方预览/购买入口，绝不伪装成下载源。
 */
function normalizeGoogleBook(item) {
  const v = item.volumeInfo || {};
  const access = item.accessInfo || {};
  const sale = item.saleInfo || {};
  let download = null;
  if (access.publicDomain === true) {
    if (access.epub?.downloadLink) download = { url: access.epub.downloadLink, ext: 'epub' };
    else if (access.pdf?.downloadLink) download = { url: access.pdf.downloadLink, ext: 'pdf' };
  }
  return {
    id: 'gb-' + item.id, source: 'googlebooks', title: v.title || '未命名',
    author: (v.authors || []).join('、'),
    year: v.publishedDate ? String(v.publishedDate).slice(0, 4) : null,
    languages: v.language ? [v.language] : [],
    coverUrl: (v.imageLinks?.thumbnail || '').replace(/^http:/, 'https:'),
    summary: [v.publisher, (v.description || '').slice(0, 90)].filter(Boolean).join(' · '),
    download, iaIds: [],
    pageUrl: sale.buyLink || v.previewLink || v.infoLink || '',
    downloadable: !!download,
    note: download ? 'Google Books 公版，可直接下载'
      : access.publicDomain ? '公版但未提供下载链接，仅书目信息'
      : '仅书目信息，可在官方页面预览/购买',
  };
}

/* ---------------- Gutenberg OPDS 搜索 ---------------- */

function gutenbergOpdsSearchUrl(query) {
  return 'https://www.gutenberg.org/ebooks/search.opds/?query=' + encodeURIComponent(query || '');
}

function normalizeGutenbergOpdsEntry(e) {
  const n = normalizeOpdsEntry(e);
  // 搜索结果条目是单书 OPDS 的导航链接，下载时再取该目录解析 epub
  return { ...n, id: 'gopds-' + e.id, source: 'gutenbergOpds',
           author: n.author || n.summary, summary: '',
           downloadable: !!(e.download || e.navUrl),
           note: '公版图书，可直接下载' };
}

/* ---------------- 书源管理状态（纯逻辑） ---------------- */

/** 合并内置源与自定义源，附启用/测试状态，按用户优先级排序 */
function buildSourceList(settings) {
  const enabled = settings.sourcesEnabled || {};
  const status = settings.sourceStatus || {};
  const builtin = SOURCE_DEFS.map(d => ({
    ...d, builtin: true, kind: 'builtin', enabled: enabled[d.key] !== false,
    status: status[d.key] || null,
  }));
  const custom = (settings.customSources || []).map(c => ({
    key: c.id, name: c.name, kind: c.kind || 'opds',
    type: c.kind === 'rest' ? '自定义 REST API' : c.kind === 'web' ? '网页导入地址' : '自定义 OPDS',
    formats: c.kind === 'web' ? 'HTML' : 'EPUB/TXT',
    capability: c.kind === 'web' ? '网页正文导入' : '视源而定',
    desc: c.url, url: c.url, builtin: false, raw: c,
    enabled: enabled[c.id] !== false, status: status[c.id] || null,
  }));
  const all = [...builtin, ...custom];
  const order = settings.sourceOrder || [];
  return all.sort((a, b) => {
    const ia = order.indexOf(a.key), ib = order.indexOf(b.key);
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
    return 0;
  });
}

/** 移动优先级：dir=-1 上移，+1 下移，返回新 settings */
function moveSource(settings, key, dir) {
  const keys = buildSourceList(settings).map(x => x.key);
  const i = keys.indexOf(key);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= keys.length) return settings;
  [keys[i], keys[j]] = [keys[j], keys[i]];
  return { ...settings, sourceOrder: keys };
}

/** 统一搜索结果按书源优先级排序（同源内可下载优先） */
function sortByPriority(items, settings) {
  const order = buildSourceList(settings).map(x => x.key);
  const rank = k => { const i = order.indexOf(k); return i < 0 ? 999 : i; };
  return [...items].sort((a, b) =>
    rank(a.source) - rank(b.source) ||
    (availabilityOf(a).kind === 'metadata' ? 1 : 0) - (availabilityOf(b).kind === 'metadata' ? 1 : 0));
}

/** 失效判定：最近一次检测失败即失效；从未检测为未测试 */
function sourceHealth(status) {
  if (!status) return 'untested';
  return status.ok ? 'ok' : 'failed';
}

function addCustomSource(settings, name, url, extra) {
  const list = settings.customSources || [];
  if (list.some(c => c.url === url && (c.kind || 'opds') === ((extra && extra.kind) || 'opds'))) return settings;
  const id = 'custom-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
  return { ...settings, customSources: [...list,
    { id, name: name || '自定义书源', url, kind: 'opds', ...(extra || {}) }] };
}

function updateCustomSource(settings, id, patch) {
  return { ...settings, customSources: (settings.customSources || [])
    .map(c => (c.id === id ? { ...c, ...patch, id } : c)) };
}

function duplicateCustomSource(settings, id) {
  const src = (settings.customSources || []).find(c => c.id === id);
  if (!src) return settings;
  const copy = { ...src, id: 'custom-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
                 name: src.name + ' 副本' };
  return { ...settings, customSources: [...(settings.customSources || []), copy] };
}

function removeCustomSource(settings, id) {
  const enabled = { ...(settings.sourcesEnabled || {}) };
  delete enabled[id];
  const status = { ...(settings.sourceStatus || {}) };
  delete status[id];
  return { ...settings,
    customSources: (settings.customSources || []).filter(c => c.id !== id),
    sourcesEnabled: enabled, sourceStatus: status };
}

function setSourceEnabled(settings, key, on) {
  return { ...settings, sourcesEnabled: { ...(settings.sourcesEnabled || {}), [key]: on } };
}

function recordSourceStatus(settings, key, ok, ms, msg) {
  return { ...settings, sourceStatus: { ...(settings.sourceStatus || {}),
    [key]: { ok, at: Date.now(), ms, msg: msg || '' } } };
}

/** 各源连接测试用的轻量请求地址 */
function sourceTestUrl(key, settings) {
  switch (key) {
    case 'gutenberg': return gutendexUrl('test', 'en');
    case 'gutenbergOpds': return 'https://www.gutenberg.org/ebooks.opds/';
    case 'wikisource': return wikisourceSearchUrl('紅樓夢', 1);
    case 'openlibrary': return openLibraryUrl('test', 1);
    case 'archive': return archiveSearchUrl('test', 1);
    case 'googlebooks': return googleBooksUrl('test', 0);
    case 'opds': return settings.opdsUrl || PRESET_OPDS[0].url;
    default: {
      const c = (settings.customSources || []).find(x => x.id === key);
      return c ? c.url : '';
    }
  }
}

/* ---------------- 自定义 REST API 通用适配 ---------------- */

function getPath(obj, path) {
  if (!path) return obj;
  return String(path).split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
}

const REST_FIELD_CANDIDATES = {
  title: ['title', 'name', 'bookName', 'book_name'],
  author: ['author', 'authors', 'creator', 'writer'],
  cover: ['cover', 'coverUrl', 'cover_url', 'image', 'thumbnail', 'img'],
  download: ['download', 'downloadUrl', 'download_url', 'epub', 'url', 'link', 'href'],
  summary: ['summary', 'description', 'intro', 'desc'],
};

function pickField(item, mapped, candidates) {
  if (mapped && item[mapped] != null) return item[mapped];
  for (const c of candidates) if (item[c] != null && item[c] !== '') return item[c];
  return '';
}

/**
 * 按字段映射解析 REST 搜索结果 JSON。
 * mapping: {listPath, titleField, authorField, coverField, downloadField}
 * 缺省时尝试常见字段名与常见列表路径。
 */
function parseRestResults(json, mapping, sourceKey, sourceName) {
  const m = mapping || {};
  let list = m.listPath ? getPath(json, m.listPath) : null;
  if (!Array.isArray(list)) {
    for (const p of ['results', 'items', 'books', 'data', 'data.results', 'data.items', 'docs']) {
      const v = getPath(json, p);
      if (Array.isArray(v)) { list = v; break; }
    }
  }
  if (!Array.isArray(list)) list = Array.isArray(json) ? json : [];
  return list.map((item, i) => {
    const title = String(pickField(item, m.titleField, REST_FIELD_CANDIDATES.title) || '未命名');
    const authorRaw = pickField(item, m.authorField, REST_FIELD_CANDIDATES.author);
    const dlRaw = pickField(item, m.downloadField, REST_FIELD_CANDIDATES.download);
    const dlUrl = typeof dlRaw === 'string' ? dlRaw : (dlRaw && dlRaw.url) || '';
    const ext = /\.epub(\?|$)/i.test(dlUrl) ? 'epub' : /\.txt(\?|$)/i.test(dlUrl) ? 'txt' : '';
    return {
      id: sourceKey + '-' + i + '-' + title, source: sourceKey, sourceName,
      title, author: Array.isArray(authorRaw) ? authorRaw.join('、') : String(authorRaw || ''),
      year: null, languages: [],
      coverUrl: String(pickField(item, m.coverField, REST_FIELD_CANDIDATES.cover) || ''),
      summary: String(pickField(item, null, REST_FIELD_CANDIDATES.summary) || '').slice(0, 120),
      download: dlUrl && ext ? { url: dlUrl, ext } : null,
      iaIds: [], pageUrl: dlUrl && !ext ? dlUrl : '',
      downloadable: !!(dlUrl && ext),
      note: dlUrl && ext ? '可直接下载' : '仅书目信息（无可导入下载链接）',
    };
  });
}

function restSearchUrl(template, query) {
  return String(template || '').replace(/\{query\}/g, encodeURIComponent(query || ''));
}

/* ---------------- 书源配置导入 / 导出 ---------------- */

function exportSourceConfig(settings) {
  return JSON.stringify({
    app: 'zhiyue-ai', kind: 'source-config', version: 1,
    exportedAt: new Date().toISOString(),
    sourcesEnabled: settings.sourcesEnabled || {},
    sourceOrder: settings.sourceOrder || [],
    customSources: settings.customSources || [],
  }, null, 2);
}

/** 校验导入的书源配置，返回 {ok, error, config} */
function validateSourceConfig(text) {
  let data;
  try { data = JSON.parse(text); } catch (e) { return { ok: false, error: '不是有效的 JSON 文件' }; }
  if (!data || data.kind !== 'source-config') return { ok: false, error: '不是知阅 AI 书源配置文件' };
  if (!Array.isArray(data.customSources)) return { ok: false, error: '缺少 customSources 列表' };
  for (const c of data.customSources) {
    if (!c || typeof c.name !== 'string' || !/^https?:\/\//i.test(c.url || '')) {
      return { ok: false, error: '自定义书源条目不完整（需名称与 http(s) 地址）' };
    }
    if (c.kind && !['opds', 'rest', 'web'].includes(c.kind)) {
      return { ok: false, error: '未知书源类型：' + c.kind };
    }
  }
  return { ok: true, config: data };
}

function importSourceConfig(settings, text) {
  const v = validateSourceConfig(text);
  if (!v.ok) return { settings, error: v.error };
  const existing = settings.customSources || [];
  const merged = [...existing];
  v.config.customSources.forEach(c => {
    if (!merged.some(x => x.url === c.url && (x.kind || 'opds') === (c.kind || 'opds'))) {
      merged.push({ ...c, id: 'custom-' + Date.now() + '-' + Math.floor(Math.random() * 100000) });
    }
  });
  return {
    error: null,
    settings: { ...settings, customSources: merged,
      sourcesEnabled: { ...(settings.sourcesEnabled || {}), ...(v.config.sourcesEnabled || {}) },
      sourceOrder: Array.isArray(v.config.sourceOrder) && v.config.sourceOrder.length
        ? v.config.sourceOrder : settings.sourceOrder },
  };
}

/** 更新书源配置：重新合并内置源定义，保留用户启停/排序/自定义源，清理失效状态键 */
function refreshBuiltinSources(settings) {
  const validKeys = new Set([...SOURCE_DEFS.map(d => d.key),
    ...(settings.customSources || []).map(c => c.id)]);
  const status = {};
  Object.entries(settings.sourceStatus || {}).forEach(([k, v]) => {
    if (validKeys.has(k)) status[k] = v;
  });
  return { ...settings, sourceStatus: status,
    sourceOrder: (settings.sourceOrder || []).filter(k => validKeys.has(k)) };
}

/* ---------------- 搜索历史 / 想读收藏（纯逻辑） ---------------- */

function pushSearchHistory(history, query, max) {
  const q = String(query || '').trim();
  if (!q) return history || [];
  const list = [q, ...(history || []).filter(h => h !== q)];
  return list.slice(0, max || 12);
}

function toggleWishlist(list, item) {
  const arr = list || [];
  if (arr.some(w => w.id === item.id)) return arr.filter(w => w.id !== item.id);
  return [{ ...item, savedAt: Date.now() }, ...arr];
}

module.exports = {
  SOURCE_DEFS, DISCOVER_CATEGORIES, PRESET_OPDS,
  gutendexUrl, parseOpds,
  parseOpenSearchTemplate, opdsSearchUrl, knownOpdsSearchTemplate,
  fetchOpdsSearchTemplate, searchOpdsSource,
  openLibraryUrl, normalizeOpenLibraryDoc, pickIaDownload, iaMetadataUrl,
  normalizeGutenbergItem, normalizeOpdsEntry,
  wikisourceSearchUrl, WIKISOURCE_DEFAULT_QUERY, normalizeWikisourceHit,
  wikisourceSubpagesUrl, wikisourceExtractUrl, cleanWikisourceText, buildWikisourceBook,
  archiveSearchUrl, normalizeArchiveDoc,
  SOURCE_LABELS, availabilityOf,
  googleBooksUrl, normalizeGoogleBook,
  gutenbergOpdsSearchUrl, normalizeGutenbergOpdsEntry,
  buildSourceList, addCustomSource, removeCustomSource, setSourceEnabled,
  recordSourceStatus, sourceTestUrl, updateCustomSource, duplicateCustomSource,
  moveSource, sortByPriority, sourceHealth,
  parseRestResults, restSearchUrl, getPath,
  exportSourceConfig, validateSourceConfig, importSourceConfig, refreshBuiltinSources,
  pushSearchHistory, toggleWishlist,
};
