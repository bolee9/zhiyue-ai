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
const { gutendexUrl, normalizeGutenbergBook, parseOpds } = require('./discover');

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

/** 合并内置源与自定义 OPDS 源，附启用与测试状态 */
function buildSourceList(settings) {
  const enabled = settings.sourcesEnabled || {};
  const status = settings.sourceStatus || {};
  const builtin = SOURCE_DEFS.map(d => ({
    ...d, builtin: true, enabled: enabled[d.key] !== false,
    status: status[d.key] || null,
  }));
  const custom = (settings.customSources || []).map(c => ({
    key: c.id, name: c.name, type: '自定义 OPDS', formats: 'EPUB/TXT',
    capability: '视目录而定', desc: c.url, url: c.url, builtin: false,
    enabled: enabled[c.id] !== false, status: status[c.id] || null,
  }));
  return [...builtin, ...custom];
}

function addCustomSource(settings, name, url) {
  const list = settings.customSources || [];
  if (list.some(c => c.url === url)) return settings;
  const id = 'custom-' + Date.now();
  return { ...settings, customSources: [...list, { id, name: name || '自定义书源', url }] };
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
  openLibraryUrl, normalizeOpenLibraryDoc, pickIaDownload, iaMetadataUrl,
  normalizeGutenbergItem, normalizeOpdsEntry,
  wikisourceSearchUrl, WIKISOURCE_DEFAULT_QUERY, normalizeWikisourceHit,
  wikisourceSubpagesUrl, wikisourceExtractUrl, cleanWikisourceText, buildWikisourceBook,
  archiveSearchUrl, normalizeArchiveDoc,
  SOURCE_LABELS, availabilityOf,
  googleBooksUrl, normalizeGoogleBook,
  gutenbergOpdsSearchUrl, normalizeGutenbergOpdsEntry,
  buildSourceList, addCustomSource, removeCustomSource, setSourceEnabled,
  recordSourceStatus, sourceTestUrl,
  pushSearchHistory, toggleWishlist,
};
