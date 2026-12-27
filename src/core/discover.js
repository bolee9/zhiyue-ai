'use strict';
/**
 * 知阅 AI — 找书：公版书库(Gutendex) / OPDS 书源 / 网页导入 的纯逻辑层
 * 不依赖 React Native，可用 node 直接测试。
 */

function gutendexUrl(query, languages, page) {
  const params = [];
  if (query) params.push('search=' + encodeURIComponent(query));
  params.push('languages=' + (languages || 'zh,en'));
  if (page && page > 1) params.push('page=' + page);
  return 'https://gutendex.com/books?' + params.join('&');
}

/** 从 Gutendex formats 中挑可导入的下载地址：优先 epub，其次纯文本 */
function pickGutenbergFormat(formats) {
  if (!formats) return null;
  if (formats['application/epub+zip']) {
    return { url: formats['application/epub+zip'], ext: 'epub' };
  }
  const txtKey = Object.keys(formats).find(k => k.startsWith('text/plain'));
  if (txtKey) return { url: formats[txtKey], ext: 'txt' };
  return null;
}

function normalizeGutenbergBook(b) {
  const fmt = pickGutenbergFormat(b.formats);
  return {
    id: 'gut-' + b.id,
    title: b.title || '未命名',
    author: (b.authors || []).map(a => a.name).join('、'),
    languages: b.languages || [],
    downloadCount: b.download_count || 0,
    download: fmt,
  };
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&amp;/g, '&').trim();
}

function attr(tag, name) {
  const m = new RegExp(name + '="([^"]*)"').exec(tag);
  return m ? decodeEntities(m[1]) : '';
}

function resolveUrl(href, baseUrl) {
  if (!href) return '';
  if (/^https?:\/\//i.test(href)) return href;
  try { return new URL(href, baseUrl).href; } catch (e) { return href; }
}

/**
 * 解析 OPDS Atom 目录：返回 {title, entries:[{title, author, summary, download:{url,ext}|null, navUrl}]}
 * acquisition 链接：rel 含 acquisition 且 type 为 epub；无 epub 时退到 text/plain。
 * 无 acquisition 但有导航链接（type 含 atom+xml）的条目作为子目录。
 */
function parseOpds(xml, baseUrl) {
  const feedTitle = decodeEntities((/<title[^>]*>([^<]*)<\/title>/.exec(xml || '') || [])[1] || 'OPDS 书源');
  // feed 级 link（entry 之外）：rel="search" 指向 OpenSearch 描述文档或直接的搜索模板
  const feedHead = String(xml || '').split(/<entry[\s>]/i)[0];
  let searchLink = null;
  for (const m of feedHead.matchAll(/<link\s+[^>]*>/gi)) {
    const rel = attr(m[0], 'rel');
    if (rel === 'search' || rel.split(/\s+/).includes('search')) {
      const href = resolveUrl(attr(m[0], 'href'), baseUrl);
      if (href) searchLink = { href, type: attr(m[0], 'type') };
    }
  }
  const entries = [];
  const entryBlocks = String(xml || '').match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  for (const block of entryBlocks) {
    const title = decodeEntities((/<title[^>]*>([^<]*)<\/title>/.exec(block) || [])[1] || '未命名');
    const author = decodeEntities((/<author>[\s\S]*?<name[^>]*>([^<]*)<\/name>/.exec(block) || [])[1] || '');
    const summary = decodeEntities(
      (/<(?:summary|content)[^>]*>([\s\S]*?)<\/(?:summary|content)>/.exec(block) || [])[1] || '')
      .replace(/<[^>]+>/g, '').slice(0, 200);
    let download = null;
    let navUrl = '';
    for (const m of block.matchAll(/<link\s+[^>]*>/gi)) {
      const tag = m[0];
      const rel = attr(tag, 'rel');
      const type = attr(tag, 'type');
      const href = resolveUrl(attr(tag, 'href'), baseUrl);
      if (!href) continue;
      if (rel.includes('acquisition')) {
        if (type.includes('epub')) download = { url: href, ext: 'epub' };
        else if (!download && type.startsWith('text/plain')) download = { url: href, ext: 'txt' };
      } else if (!navUrl && type.includes('atom+xml')) {
        navUrl = href;
      }
    }
    entries.push({ id: 'opds-' + entries.length + '-' + title, title, author, summary, download, navUrl });
  }
  return { title: feedTitle, entries, searchLink };
}

/**
 * 解析 OpenSearch Description 文档，取可用的 Url template。
 * 优先 type 含 atom/opds 的 Url（OPDS 搜索结果），其次任意带 {searchTerms} 的 Url。
 * 返回模板字符串或 ''。
 */
function parseOpenSearchTemplate(xml) {
  const urls = [];
  for (const m of String(xml || '').matchAll(/<Url\s+[^>]*>/gi)) {
    const template = attr(m[0], 'template');
    if (template) urls.push({ template, type: attr(m[0], 'type') });
  }
  const withTerms = urls.filter(u => u.template.includes('{searchTerms}'));
  const pick = withTerms.find(u => /atom|opds/i.test(u.type)) || withTerms[0];
  return pick ? decodeEntities(pick.template) : '';
}

/**
 * 把搜索词填入 OpenSearch 模板：{searchTerms} 必填替换；
 * 其余 {xxx} / {xxx?} 可选参数（count/startPage/language 等）整体去掉，
 * 并清理因此产生的空参数与多余分隔符。
 */
function opdsSearchUrl(template, query) {
  if (!template || !template.includes('{searchTerms}')) return '';
  let url = template.replace(/\{searchTerms\??\}/g, encodeURIComponent(String(query || '').trim()));
  url = url.replace(/\{[^}]*\}/g, '');
  let prev;
  do { // 逐个清掉变空的参数（count=/lang= 等）
    prev = url;
    url = url.replace(/([?&])[^=&]*=(&|$)/g, (m, sep, tail) => (tail === '&' ? sep : ''));
  } while (url !== prev);
  url = url.replace(/\?&/, '?').replace(/[?&]$/, '');
  return url;
}

/**
 * 已知目录的搜索模板回退：Gutenberg 的 rel="search" 指向
 * https://www.gutenberg.org/catalog/osd-books.xml，2026-12-27 实测该地址 404，
 * 但其 OPDS 搜索端点 /ebooks/search.opds/?query= 实测可用，故对该域名回退到已知模板。
 */
function knownOpdsSearchTemplate(url) {
  if (/^https?:\/\/(www\.)?gutenberg\.org\//i.test(String(url || ''))) {
    return 'https://www.gutenberg.org/ebooks/search.opds/?query={searchTerms}';
  }
  return '';
}

module.exports = {
  gutendexUrl, pickGutenbergFormat, normalizeGutenbergBook, parseOpds, resolveUrl,
  parseOpenSearchTemplate, opdsSearchUrl, knownOpdsSearchTemplate,
};
