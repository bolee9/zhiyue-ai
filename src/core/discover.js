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
  return { title: feedTitle, entries };
}

module.exports = { gutendexUrl, pickGutenbergFormat, normalizeGutenbergBook, parseOpds, resolveUrl };
