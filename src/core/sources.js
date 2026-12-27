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
  { key: 'gutenberg', name: '公版书库', desc: 'Project Gutenberg 公版图书，可直接下载' },
  { key: 'openlibrary', name: 'Open Library', desc: '全球书目搜索；Internet Archive 公版全文可下载' },
  { key: 'opds', name: 'OPDS 书源', desc: '你自己的 Calibre / NAS 等 OPDS 目录' },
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
function openLibraryUrl(query, limit) {
  const q = String(query || '').trim();
  const isbn = q.replace(/[-\s]/g, '');
  let param;
  if (/^(97[89])?\d{9}[\dXx]$/.test(isbn) && (isbn.length === 10 || isbn.length === 13)) {
    param = 'isbn=' + encodeURIComponent(isbn);
  } else {
    param = 'q=' + encodeURIComponent(q);
  }
  return 'https://openlibrary.org/search.json?' + param +
    '&limit=' + (limit || 30) + '&fields=' + OL_FIELDS;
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
  SOURCE_DEFS, DISCOVER_CATEGORIES,
  gutendexUrl, parseOpds,
  openLibraryUrl, normalizeOpenLibraryDoc, pickIaDownload, iaMetadataUrl,
  normalizeGutenbergItem, normalizeOpdsEntry,
  pushSearchHistory, toggleWishlist,
};
