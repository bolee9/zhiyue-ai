'use strict';
/**
 * 知阅 AI — 书源层（v0.3.3 起：无内置书源，全部由用户手动添加）
 *
 * 用户决定（2026-12-27）：发现页只使用用户自己添加的书源，
 * 不再内置/预置任何书源。支持三种手动源：
 *  - OPDS 目录（可搜索模板 rel="search"、子目录导航、epub/txt 下载）
 *  - REST API（搜索 URL 模板 {query} + JSON 字段映射）
 *  - 网页导入地址（抓取正文解析为书）
 * 统一条目：{ id, source, sourceName, title, author, year, languages[],
 *   coverUrl, summary, download:{url,ext}|null, pageUrl, downloadable, note, navUrl }
 */
const {
  parseOpds, parseOpenSearchTemplate, opdsSearchUrl,
} = require('./discover');

/** v0.3.2 及以前的内置源 key（迁移时清除） */
const LEGACY_BUILTIN_KEYS = [
  'gutenberg', 'gutenbergOpds', 'wikisource', 'openlibrary',
  'archive', 'googlebooks', 'opds',
];

/** 旧版预置 OPDS 地址（迁移时若 opdsUrl 恰为它则直接清除，不转成手动源） */
const LEGACY_PRESET_OPDS_URL = 'https://www.gutenberg.org/ebooks.opds/';

/**
 * 升级迁移（纯函数）：清除内置源的启停/状态/排序记录，保留用户手动源。
 * 旧版单 OPDS 地址字段 opdsUrl：若是用户自己填的（非预置地址），
 * 转成一条手动 OPDS 源保留；预置地址直接清除。幂等。
 */
function migrateSettings(settings) {
  const s = { ...(settings || {}) };
  const legacy = new Set(LEGACY_BUILTIN_KEYS);
  const strip = obj => Object.fromEntries(
    Object.entries(obj || {}).filter(([k]) => !legacy.has(k)));
  s.sourcesEnabled = strip(s.sourcesEnabled);
  s.sourceStatus = strip(s.sourceStatus);
  s.sourceOrder = (s.sourceOrder || []).filter(k => !legacy.has(k));
  s.customSources = Array.isArray(s.customSources) ? s.customSources : [];
  const oldOpds = String(s.opdsUrl || '').trim();
  if (oldOpds && oldOpds !== LEGACY_PRESET_OPDS_URL &&
      !s.customSources.some(c => c.url === oldOpds)) {
    s.customSources = [...s.customSources, {
      id: 'custom-migrated-opds', name: '我的 OPDS', kind: 'opds', url: oldOpds,
    }];
  }
  delete s.opdsUrl;
  return s;
}

/**
 * 解析 OPDS 目录的搜索模板（真实请求）：
 * feed 已解析时传 parsedFeed 可省一次请求。顺序：
 * 1) feed 的 rel="search" 若本身带 {searchTerms} 直接用；
 * 2) 若指向 OpenSearch 描述文档，抓取并解析 Url template。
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
    } catch (e) { /* 描述文档不可达则视为不支持搜索 */ }
  }
  return '';
}

/** 用搜索模板真实搜索 OPDS 源，返回原始条目；不支持搜索时抛 OPDS_NO_SEARCH */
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

/** OPDS 原始条目 -> 统一条目（source/sourceName 由调用方按手动源填写） */
function normalizeOpdsEntry(e, sourceKey, sourceName) {
  return {
    id: (sourceKey ? sourceKey + '-' : '') + e.id,
    source: sourceKey || 'opds', sourceName: sourceName || '',
    title: e.title, author: e.author,
    year: null, languages: e.language ? [e.language] : [],
    coverUrl: e.coverUrl || '', summary: e.summary || '',
    download: e.download, downloads: e.downloads || (e.download ? [e.download] : []),
    isbn: e.isbn || '', updated: e.updated || '', published: e.published || '',
    categories: e.categories || [],
    pageUrl: e.kind === 'catalog' ? '' : (e.navUrl || ''),
    downloadable: !!e.download, navUrl: e.navUrl || '', kind: e.kind || 'metadata',
    note: e.download ? '可下载' : e.kind === 'catalog' ? '子目录'
      : e.kind === 'partial' ? '打开解析下载' : '无下载链接',
  };
}

/** 条目可用状态：download 可直接下载 / metadata 仅书目或目录 */
function availabilityOf(item) {
  if (!item) return { kind: 'metadata', label: '仅书目信息' };
  if (item.download) return { kind: 'download', label: '可下载 ' + (item.download.ext || '').toUpperCase() };
  if (item.webImportUrl) return { kind: 'download', label: '网页正文导入' };
  if (item.kind === 'partial') return { kind: 'download', label: '可下载' };
  if (item.kind === 'catalog' || item.navUrl) return { kind: 'metadata', label: '目录' };
  return { kind: 'metadata', label: '仅书目信息' };
}

/* ---------------- 书源管理状态（纯逻辑，全部为用户手动源） ---------------- */

/** 用户手动源列表，附启用/测试状态，按用户优先级排序 */
function buildSourceList(settings) {
  const enabled = settings.sourcesEnabled || {};
  const status = settings.sourceStatus || {};
  const all = (settings.customSources || []).map(c => ({
    key: c.id, name: c.name, kind: c.kind || 'opds',
    type: c.kind === 'rest' ? 'REST API' : c.kind === 'web' ? '网页导入' : 'OPDS 目录',
    formats: c.kind === 'web' ? 'HTML 正文' : 'EPUB/TXT',
    capability: autoTagSource(c).join(' · '),
    tags: autoTagSource(c),
    desc: c.url, url: c.url, raw: c,
    enabled: enabled[c.id] !== false, status: status[c.id] || null,
  }));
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

/** 统一搜索优先快源：测速 ms 升序（未测居中、失效靠后），同速按用户优先级 */
function sortByPriority(items, settings) {
  const list = buildSourceList(settings);
  const order = list.map(x => x.key);
  const rank = k => { const i = order.indexOf(k); return i < 0 ? 999 : i; };
  const speed = k => {
    const st = (settings.sourceStatus || {})[k];
    if (!st) return 5000;
    return st.ok ? (st.ms || 5000) : 99999;
  };
  return [...items].sort((a, b) =>
    speed(a.source) - speed(b.source) ||
    rank(a.source) - rank(b.source) ||
    (availabilityOf(a).kind === 'metadata' ? 1 : 0) - (availabilityOf(b).kind === 'metadata' ? 1 : 0));
}

/** 规范化 URL 去重键：host 小写、去尾斜杠/默认端口/token 参数、query 排序 */
function normalizeSourceUrl(url) {
  let u = String(url || '').trim();
  u = u.replace(/^(https?:\/\/)([^\/:?#]+)(:\d+)?/i, (m, scheme, host, port) => {
    const p = port && !((scheme.toLowerCase() === 'https://' && port === ':443') ||
      (scheme.toLowerCase() === 'http://' && port === ':80')) ? port : '';
    return scheme.toLowerCase() + host.toLowerCase() + p;
  });
  const [base, query] = u.split('?');
  let out = base.replace(/\/+$/, '');
  if (query) {
    const params = query.split('&').filter(p =>
      p && !/^(token|key|api[_-]?key|secret|password|auth)=/i.test(p)).sort();
    if (params.length) out += '?' + params.join('&');
  }
  return out;
}

/** 自动打标：语言 / 类型 / 支持搜索 */
function autoTagSource(src) {
  const name = (src && src.name) || '';
  const url = (src && src.url) || '';
  const kind = (src && src.kind) || 'opds';
  const tags = [];
  if (/中文|汉语|l\.zh|zh[-_]|chinese/i.test(name + ' ' + url)) tags.push('中文');
  else if (/gutenberg|unglue|english/i.test(name + ' ' + url)) tags.push('英文');
  tags.push(kind === 'rest' ? 'REST API' : kind === 'web' ? '网页导入' : 'OPDS');
  if (kind === 'rest' || /search|\{query\}|opensearch/i.test(url)) tags.push('支持搜索');
  else if (kind === 'opds') tags.push('目录浏览');
  return tags;
}

/** 失败原因分类：timeout/auth/notfound/parse/network/http */
function classifySourceError(status, msg) {
  const m = String(msg || '');
  if (/timeout|timed out|超时|aborted/i.test(m)) return { kind: 'timeout', label: '超时' };
  if (status === 401 || status === 403 || /HTTP 40[13]/.test(m)) return { kind: 'auth', label: '需要授权（401/403）' };
  if (status === 404 || /HTTP 404/.test(m)) return { kind: 'notfound', label: '地址不存在（404）' };
  if (/parse|解析|不是有效的|invalid/i.test(m)) return { kind: 'parse', label: '解析异常' };
  if (status) return { kind: 'http', label: 'HTTP ' + status };
  return { kind: 'network', label: '网络错误' };
}

/** 解析远程清单：JSON {sources:[]} / 数组 / OPML outline */
function parseSourceManifest(text) {
  const t = String(text || '').trim();
  if (!t) return [];
  if (t.startsWith('<')) {
    const out = [];
    const re = /<outline[^>]*>/gi;
    let m;
    while ((m = re.exec(t))) {
      const tag = m[0];
      const url = (tag.match(/xmlUrl="([^"]+)"/i) || tag.match(/htmlUrl="([^"]+)"/i) || [])[1];
      if (!url) continue;
      const name = (tag.match(/(?:text|title)="([^"]+)"/i) || [])[1] || url;
      out.push({ name, url, kind: 'opds' });
    }
    return out;
  }
  const data = JSON.parse(t);
  const arr = Array.isArray(data) ? data : (data.sources || []);
  return arr.filter(x => x && x.url).map(x => ({
    id: x.id, name: x.name || x.url, url: x.url, kind: x.kind || 'opds',
  }));
}

/** 失效判定：最近一次检测失败即失效；从未检测为未测试 */
function sourceHealth(status) {
  if (!status) return 'untested';
  return status.ok ? 'ok' : 'failed';
}

/** URL 脱敏显示：token/key/secret 等参数与 userinfo 密码掩码为 ****+后4位 */
function maskSourceUrl(url) {
  const mask = v => '****' + String(v).slice(-4);
  return String(url || '')
    .replace(/([?&](?:token|key|api[_-]?key|apikey|secret|password|passwd|auth|access[_-]?token|books[_-]?token)=)([^&#]+)/gi,
      (m, pre, v) => pre + mask(decodeURIComponent(v)))
    .replace(/(\/\/[^:\/@]+:)([^@\/]+)(@)/, (m, pre, v, at) => pre + mask(v) + at);
}

function addCustomSource(settings, name, url, extra) {
  const list = settings.customSources || [];
  if (list.some(c => c.url === url && (c.kind || 'opds') === ((extra && extra.kind) || 'opds'))) return settings;
  const id = 'custom-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
  return { ...settings, customSources: [...list,
    { id, name: name || '我的书源', url, kind: 'opds', ...(extra || {}) }] };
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
    sourcesEnabled: enabled, sourceStatus: status,
    sourceOrder: (settings.sourceOrder || []).filter(k => k !== id) };
}

function setSourceEnabled(settings, key, on) {
  return { ...settings, sourcesEnabled: { ...(settings.sourcesEnabled || {}), [key]: on } };
}

function recordSourceStatus(settings, key, ok, ms, msg) {
  const prev = (settings.sourceStatus || {})[key] || {};
  const failStreak = ok ? 0 : (prev.failStreak || 0) + 1;
  const next = { ...settings, sourceStatus: { ...(settings.sourceStatus || {}),
    [key]: { ok, at: Date.now(), ms, msg: msg || '', failStreak,
      errorKind: ok ? '' : classifySourceError(null, msg).kind } } };
  // 连败 3 次自动关闭（置灰），手动开关可重新开启
  if (!ok && failStreak >= 3) {
    next.sourcesEnabled = { ...(settings.sourcesEnabled || {}), [key]: false };
  }
  return next;
}

/** 连接测试用的轻量请求地址（手动源） */
function sourceTestUrl(key, settings) {
  const c = (settings.customSources || []).find(x => x.id === key);
  return c ? c.url : '';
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
    const sizeRaw = pickField(item, null, ['size', 'fileSize', 'file_size', 'length', 'bytes']);
    const tocRaw = pickField(item, null, ['toc', 'chapters', 'catalog', 'contents']);
    return {
      id: sourceKey + '-' + i + '-' + title, source: sourceKey, sourceName,
      title, author: Array.isArray(authorRaw) ? authorRaw.join('、') : String(authorRaw || ''),
      year: pickField(item, null, ['year', 'publishYear', 'published']) || null, languages: [],
      isbn: String(pickField(item, null, ['isbn', 'isbn13', 'isbn10']) || ''),
      toc: Array.isArray(tocRaw)
        ? tocRaw.map(t => (typeof t === 'string' ? t : (t && (t.title || t.name)) || '')).filter(Boolean)
        : [],
      coverUrl: String(pickField(item, m.coverField, REST_FIELD_CANDIDATES.cover) || ''),
      summary: String(pickField(item, null, REST_FIELD_CANDIDATES.summary) || '').slice(0, 120),
      download: dlUrl && ext ? { url: dlUrl, ext, size: Number(sizeRaw) || null } : null,
      pageUrl: dlUrl && !ext ? dlUrl : '',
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
      return { ok: false, error: '书源条目不完整（需名称与 http(s) 地址）' };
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
  // 导入的启停/排序只保留仍存在的源（旧配置可能含已移除的内置源键）
  const valid = new Set(merged.map(c => c.id));
  const enabled = { ...(settings.sourcesEnabled || {}) };
  Object.entries(v.config.sourcesEnabled || {}).forEach(([k, val]) => {
    if (valid.has(k)) enabled[k] = val;
  });
  return {
    error: null,
    settings: { ...settings, customSources: merged, sourcesEnabled: enabled,
      sourceOrder: (Array.isArray(v.config.sourceOrder) ? v.config.sourceOrder : [])
        .filter(k => valid.has(k)).length
        ? v.config.sourceOrder.filter(k => valid.has(k)) : settings.sourceOrder },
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
  LEGACY_BUILTIN_KEYS, migrateSettings,
  parseOpds, parseOpenSearchTemplate, opdsSearchUrl,
  fetchOpdsSearchTemplate, searchOpdsSource,
  normalizeOpdsEntry, availabilityOf,
  buildSourceList, addCustomSource, removeCustomSource, setSourceEnabled,
  recordSourceStatus, sourceTestUrl, updateCustomSource, duplicateCustomSource,
  moveSource, sortByPriority, sourceHealth, maskSourceUrl,
  normalizeSourceUrl, autoTagSource, classifySourceError, parseSourceManifest,
  parseRestResults, restSearchUrl, getPath,
  exportSourceConfig, validateSourceConfig, importSourceConfig,
  pushSearchHistory, toggleWishlist,
};
