'use strict';
/**
 * 知阅 AI — 电子书解析核心（纯 JS，Node 与 React Native 通用）
 * 统一输出: { title, author, format, chapters: [{ title, paragraphs: [string] }] }
 */
const JSZip = require('jszip');

const CHAPTER_RE = /^\s*(第[0-9一二三四五六七八九十百千零两]+[章节回卷部篇集]|序章|序言|自序|前言|引言|楔子|尾声|结语|后记|番外|Chapter\s+\d+|CHAPTER\s+\d+)[\s:：、.．\-—]*(.{0,40})$/;

function cleanText(s) {
  return (s || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u3000]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function htmlToParagraphs(html) {
  let s = String(html || '');
  s = s.replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|h[1-6]|li|blockquote|tr)>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');
  s = s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
       .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
       .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
  return cleanText(s).split('\n').map(x => x.trim()).filter(Boolean);
}

function splitChapters(paragraphs, fallbackTitle) {
  const chapters = [];
  let cur = { title: fallbackTitle || '正文', paragraphs: [] };
  for (const p of paragraphs) {
    const m = p.length <= 60 && CHAPTER_RE.exec(p);
    if (m) {
      if (cur.paragraphs.length) chapters.push(cur);
      cur = { title: p.trim(), paragraphs: [] };
    } else {
      cur.paragraphs.push(p);
    }
  }
  if (cur.paragraphs.length || !chapters.length) chapters.push(cur);
  return chapters.filter(c => c.paragraphs.length);
}

function parseTxt(text, fileName) {
  const paras = cleanText(text).split('\n').map(x => x.trim()).filter(Boolean);
  return {
    title: stripExt(fileName), author: '', format: 'txt',
    chapters: splitChapters(paras, '正文'),
  };
}

function parseMarkdown(text, fileName) {
  const lines = cleanText(text).split('\n');
  const paras = [];
  let title = '';
  for (const line of lines) {
    const h = /^#{1,6}\s+(.*)$/.exec(line.trim());
    if (h) {
      if (!title && line.startsWith('# ')) title = h[1].trim();
      paras.push(h[1].trim());
    } else {
      const t = line.replace(/!\[.*?\]\(.*?\)/g, '').replace(/\[(.*?)\]\(.*?\)/g, '$1')
                    .replace(/[*_`>]/g, '').trim();
      if (t) paras.push(t);
    }
  }
  return {
    title: title || stripExt(fileName), author: '', format: 'md',
    chapters: splitChapters(paras, '正文'),
  };
}

function parseHtml(html, fileName) {
  const titleM = /<title[^>]*>([^<]+)<\/title>/i.exec(html || '');
  const paras = htmlToParagraphs(html);
  return {
    title: (titleM && titleM[1].trim()) || stripExt(fileName),
    author: '', format: 'html',
    chapters: splitChapters(paras, '正文'),
  };
}

async function parseEpub(buffer, fileName) {
  const zip = await JSZip.loadAsync(buffer);
  const names = Object.keys(zip.files);
  const opfPath = names.find(n => n.toLowerCase().endsWith('.opf'));
  if (!opfPath) throw new Error('EPUB 损坏：找不到 OPF 文件');
  const opf = await zip.file(opfPath).async('string');
  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';

  const dc = tag => {
    const m = new RegExp(`<dc:${tag}[^>]*>([^<]+)</dc:${tag}>`, 'i').exec(opf);
    return m ? m[1].trim() : '';
  };
  const manifest = {};
  for (const m of opf.matchAll(/<item\s+[^>]*>/gi)) {
    const tag = m[0];
    const id = /id="([^"]+)"/.exec(tag);
    const href = /href="([^"]+)"/.exec(tag);
    if (id && href) manifest[id[1]] = decodeURIComponent(href[1]);
  }
  const spine = [...opf.matchAll(/<itemref\s+[^>]*idref="([^"]+)"/gi)]
    .map(m => manifest[m[1]]).filter(Boolean);

  const chapters = [];
  for (const href of spine) {
    const file = zip.file(base + href) || zip.file(href);
    if (!file) continue;
    const html = await file.async('string');
    const paras = htmlToParagraphs(html);
    if (!paras.length) continue;
    const hM = /<h[12][^>]*>([\s\S]*?)<\/h[12]>/i.exec(html);
    const hTitle = hM ? htmlToParagraphs(hM[1]).join(' ') : '';
    const body = hTitle && paras[0] === hTitle ? paras.slice(1) : paras;
    if (!body.length) continue;
    // 一章文件内可能含多个小节标题，保留为段落；文件级即章节级
    chapters.push({ title: hTitle || paras[0].slice(0, 40), paragraphs: body });
  }
  if (!chapters.length) throw new Error('EPUB 中没有可读正文');
  return {
    title: dc('title') || stripExt(fileName),
    author: dc('creator'), format: 'epub', chapters,
  };
}

async function parseDocx(buffer, fileName) {
  const mammoth = require('mammoth');
  const result = await mammoth.extractRawText({ buffer });
  const paras = cleanText(result.value).split('\n').map(x => x.trim()).filter(Boolean);
  return {
    title: stripExt(fileName), author: '', format: 'docx',
    chapters: splitChapters(paras, '正文'),
  };
}

function stripExt(name) {
  return String(name || '未命名书籍').replace(/\.[^.]+$/, '');
}

function detectFormat(fileName) {
  const ext = String(fileName || '').toLowerCase().split('.').pop();
  return { txt: 'txt', epub: 'epub', docx: 'docx', html: 'html', htm: 'html',
           md: 'md', markdown: 'md', pdf: 'pdf', doc: 'doc' }[ext] || null;
}

/** buffer: ArrayBuffer/Buffer；text 格式自动做 UTF-8/GBK 容错解码 */
async function parseBook(buffer, fileName) {
  const format = detectFormat(fileName);
  if (!format) throw new Error('不支持的文件格式：' + fileName);
  if (format === 'doc') throw new Error('旧版 DOC 格式暂不支持，请转换为 DOCX 后导入');
  if (format === 'pdf') throw new Error('PDF 解析在第四阶段接入，当前版本请先导入 EPUB/TXT/DOCX');
  if (format === 'epub') return parseEpub(buffer, fileName);
  if (format === 'docx') return parseDocx(buffer, fileName);
  const text = decodeText(buffer);
  if (format === 'txt') return parseTxt(text, fileName);
  if (format === 'md') return parseMarkdown(text, fileName);
  return parseHtml(text, fileName);
}

function decodeText(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const utf8 = new TextDecoder('utf-8').decode(bytes);
  // GBK 文件用 UTF-8 解码会出现大量替换符，此时改用 GBK
  const bad = (utf8.match(/\uFFFD/g) || []).length;
  if (bad > Math.max(10, utf8.length * 0.01)) {
    try { return new TextDecoder('gbk').decode(bytes); } catch (e) { /* fallthrough */ }
  }
  return utf8;
}

function bookStats(book) {
  let chars = 0, paras = 0;
  for (const c of book.chapters) {
    paras += c.paragraphs.length;
    for (const p of c.paragraphs) chars += p.length;
  }
  return { chapters: book.chapters.length, paragraphs: paras, chars };
}

module.exports = { parseBook, parseTxt, parseMarkdown, parseHtml, parseEpub,
                   parseDocx, detectFormat, splitChapters, bookStats };
