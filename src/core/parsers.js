'use strict';
/**
 * 知阅 AI — 电子书解析核心（纯 JS，Node 与 React Native 通用）
 * 统一输出: { title, author, format, chapters: [{ title, paragraphs: [string] }] }
 */
const JSZip = require('jszip');

const CHAPTER_RE = /^\s*(第[0-9一二三四五六七八九十百千零两]+[章节回卷部篇集话]|序章|序言|自序|前言|引言|楔子|尾声|结语|后记|番外|Chapter\s+\d+|CHAPTER\s+\d+)[\s:：、.．\-—]*(.{0,40})$/;

/**
 * TXT 智能分章标题识别（无目录文本自动生成目录）：
 * 第X章/节/回/卷/部/篇/集/话、卷一/上篇、Chapter N、Part N、
 * 纯数字编号标题（"001 启程" / "12. 决战"）。排除句末标点结尾的正文行防误判。
 */
const SMART_CHAPTER_RES = [
  CHAPTER_RE,
  /^\s*(卷[0-9一二三四五六七八九十百千零两]+|[上中下]篇|终章|大结局|完本感言|上架感言)[\s:：、.．\-—]*(.{0,40})$/,
  /^\s*(Part|PART|Book|BOOK)\s+\d+[\s:：.．\-—]*(.{0,40})$/,
  /^\s*0*(\d{1,4})[\s.．、:：\-—]+([^\d\s].{0,38})$/,
];
function isChapterTitle(p) {
  const t = String(p || '').trim();
  if (!t || t.length > 50) return false;
  if (/[。！？；，、]$/.test(t)) return false;
  return SMART_CHAPTER_RES.some(re => re.test(t));
}

function cleanText(s) {
  return (s || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u3000]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const IMG_PREFIX = '\u0001IMG:';
function isImagePara(p) { return typeof p === 'string' && p.startsWith(IMG_PREFIX); }
function imageParaName(p) { return isImagePara(p) ? p.slice(IMG_PREFIX.length) : ''; }

/** HTML -> 段落，<img> 转图片占位段（resolveImage(src) 返回本地图片名或 null） */
function htmlToParagraphs(html, resolveImage) {
  let s0 = String(html || '');
  if (resolveImage) {
    s0 = s0.replace(/<img[^>]*\bsrc="([^"]+)"[^>]*>/gi, (tag, src) => {
      const name = resolveImage(src);
      return name ? '\n' + IMG_PREFIX + name + '\n' : '';
    }).replace(/<image[^>]*xlink:href="([^"]+)"[^>]*>/gi, (tag, src) => {
      const name = resolveImage(src);
      return name ? '\n' + IMG_PREFIX + name + '\n' : '';
    });
  }
  html = s0;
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
  // 智能分章：先数候选标题，足够多（>=3）才启用宽松规则，
  // 避免正文里偶然的数字行被误判为章节；候选太少时只认严格规则。
  const smartCount = paragraphs.filter(isChapterTitle).length;
  const useSmart = smartCount >= 3;
  const chapters = [];
  let cur = { title: fallbackTitle || '正文', paragraphs: [] };
  for (const p of paragraphs) {
    const m = p.length <= 60 && (useSmart ? isChapterTitle(p) : CHAPTER_RE.test(p.trim()));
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
  const manifestMeta = {};
  for (const m of opf.matchAll(/<item\s+[^>]*>/gi)) {
    const tag = m[0];
    const id = /id="([^"]+)"/.exec(tag);
    const href = /href="([^"]+)"/.exec(tag);
    if (id && href) {
      manifest[id[1]] = decodeURIComponent(href[1]);
      manifestMeta[id[1]] = {
        href: manifest[id[1]],
        mediaType: (/media-type="([^"]+)"/.exec(tag) || [])[1] || '',
        properties: (/properties="([^"]+)"/.exec(tag) || [])[1] || '',
      };
    }
  }
  const spine = [...opf.matchAll(/<itemref\s+[^>]*idref="([^"]+)"/gi)]
    .map(m => manifest[m[1]]).filter(Boolean);

  // 内嵌图片：src 相对章节文件解析，提取到 images 列表，正文留占位段
  const images = [];
  const imageByPath = {};
  const resolveImageFor = chapterHref => src => {
    if (/^(https?:|data:)/i.test(src)) return null;
    const dir = chapterHref.includes('/') ? chapterHref.slice(0, chapterHref.lastIndexOf('/') + 1) : '';
    const parts = (dir + decodeURIComponent(src.split('#')[0])).split('/');
    const norm = [];
    for (const part of parts) {
      if (part === '..') norm.pop();
      else if (part && part !== '.') norm.push(part);
    }
    const path = norm.join('/');
    if (!/\.(jpe?g|png|gif|webp)$/i.test(path)) return null;
    if (imageByPath[path]) return imageByPath[path];
    const name = 'img' + (images.length + 1) + '.' +
      path.split('.').pop().toLowerCase().replace('jpeg', 'jpg');
    imageByPath[path] = name;
    images.push({ name, path: base + path, altPath: path, base64: '' });
    return name;
  };

  const chapters = [];
  for (const href of spine) {
    const file = zip.file(base + href) || zip.file(href);
    if (!file) continue;
    const html = await file.async('string');
    const paras = htmlToParagraphs(html, resolveImageFor(href));
    if (!paras.length) continue;
    const hM = /<h[12][^>]*>([\s\S]*?)<\/h[12]>/i.exec(html);
    const hTitle = hM ? htmlToParagraphs(hM[1]).join(' ') : '';
    const body = hTitle && paras[0] === hTitle ? paras.slice(1) : paras;
    // 章节标题不能是图片占位
    const titlePara = body.find(x => !isImagePara(x)) || '';
    if (!body.length) continue;
    // 一章文件内可能含多个小节标题，保留为段落；文件级即章节级
    chapters.push({ title: hTitle || titlePara.slice(0, 40) || '章节', paragraphs: body });
  }
  if (!chapters.length) throw new Error('EPUB 中没有可读正文');
  for (const img of images) {
    const f = zip.file(img.path) || zip.file(img.altPath);
    if (f) { try { img.base64 = await f.async('base64'); } catch (e) {} }
    delete img.path; delete img.altPath;
  }
  const validImages = images.filter(i => i.base64 && i.base64.length > 100);
  const cover = await extractEpubCover(zip, opf, base, manifestMeta, names);
  return {
    title: dc('title') || stripExt(fileName),
    author: dc('creator'), format: 'epub', chapters, cover, images: validImages,
  };
}

/**
 * EPUB 真实封面提取：meta cover -> properties=cover-image -> 文件名含 cover 的图片。
 * 返回 {ext, base64} 或 null（无封面时书架回退生成式封面）。
 */
async function extractEpubCover(zip, opf, base, manifestMeta, names) {
  const isImage = href => /\.(jpe?g|png|gif|webp)$/i.test(href || '');
  let href = '';
  const metaCover = /<meta[^>]*name="cover"[^>]*content="([^"]+)"/i.exec(opf)
    || /<meta[^>]*content="([^"]+)"[^>]*name="cover"/i.exec(opf);
  if (metaCover && manifestMeta[metaCover[1]]) href = manifestMeta[metaCover[1]].href;
  if (!href) {
    const byProp = Object.values(manifestMeta)
      .find(x => /cover-image/.test(x.properties) && isImage(x.href));
    if (byProp) href = byProp.href;
  }
  if (!href) {
    const byName = names.find(n => /cover/i.test(n) && isImage(n));
    if (byName) href = byName.startsWith(base) ? byName.slice(base.length) : byName;
  }
  if (!href || !isImage(href)) return null;
  const file = zip.file(base + href) || zip.file(href);
  if (!file) return null;
  try {
    const base64 = await file.async('base64');
    if (!base64 || base64.length < 100) return null;
    return { ext: href.split('.').pop().toLowerCase().replace('jpeg', 'jpg'), base64 };
  } catch (e) { return null; }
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
  if (format === 'pdf') {
    const { parsePdf } = require('./pdf');
    const pdf = parsePdf(buffer, fileName);
    return {
      title: pdf.title, author: pdf.author, format: 'pdf',
      chapters: splitChapters(pdf.paragraphs, '正文'),
    };
  }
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
                   parseDocx, detectFormat, splitChapters, bookStats, isChapterTitle,
                   IMG_PREFIX, isImagePara, imageParaName };
