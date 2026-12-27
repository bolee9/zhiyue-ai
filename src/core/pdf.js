'use strict';
/**
 * 知阅 AI — PDF 文本解析（纯 JS，Node 与 React Native 通用，无原生依赖）
 *
 * 支持：文本型 PDF 的 FlateDecode 内容流、ToUnicode CMap（中文 CID 字体）、
 * WinAnsi/标准编码、对象流（ObjStm）、页面树顺序、/Title 元数据。
 * 不支持：扫描版（无文本层，需 OCR）、加密 PDF、图片内文字——明确报错不假装。
 * 解压用 pako（纯 JS，原为 jszip 传递依赖，现列为直接依赖）。
 */
const pako = require('pako');

function bytesToLatin1(bytes) {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  }
  return s;
}

/** 解析全部间接对象：num -> {dict: string, stream: Uint8Array|null} */
function parseObjects(bytes) {
  const text = bytesToLatin1(bytes);
  const objects = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const num = +m[1];
    const start = re.lastIndex;
    const end = text.indexOf('endobj', start);
    if (end < 0) break;
    let body = text.slice(start, end);
    let stream = null;
    const sIdx = body.indexOf('stream');
    if (sIdx >= 0) {
      let dataStart = start + sIdx + 6;
      // stream 后跟 CRLF 或 LF
      if (text[dataStart] === '\r' && text[dataStart + 1] === '\n') dataStart += 2;
      else if (text[dataStart] === '\n' || text[dataStart] === '\r') dataStart += 1;
      const sEnd = text.indexOf('endstream', dataStart);
      if (sEnd >= 0) {
        let dataEnd = sEnd;
        if (text[dataEnd - 1] === '\n') dataEnd--;
        if (text[dataEnd - 1] === '\r') dataEnd--;
        stream = bytes.subarray(dataStart, dataEnd);
      }
      body = body.slice(0, sIdx);
    }
    objects.set(num, { dict: body, stream });
    re.lastIndex = end + 6;
  }
  // 对象流（ObjStm）：展开被压缩的间接对象（现代 PDF 常见）
  for (const [, obj] of [...objects]) {
    if (!/\/Type\s*\/ObjStm/.test(obj.dict) || !obj.stream) continue;
    const decoded = decodeStream(obj);
    if (!decoded) continue;
    const first = +((/\/First\s+(\d+)/.exec(obj.dict) || [])[1] || 0);
    const header = bytesToLatin1(decoded.subarray(0, first)).trim().split(/\s+/).map(Number);
    for (let i = 0; i + 1 < header.length; i += 2) {
      const num = header[i];
      const off = first + header[i + 1];
      const nextOff = i + 3 < header.length ? first + header[i + 3] : decoded.length;
      if (!objects.has(num)) {
        objects.set(num, { dict: bytesToLatin1(decoded.subarray(off, nextOff)), stream: null });
      }
    }
  }
  return objects;
}

function ascii85Decode(bytes) {
  const out = [];
  let group = [];
  const flush = (g, count) => {
    let val = 0;
    for (let i = 0; i < 5; i++) val = val * 85 + (i < g.length ? g[i] : 84);
    const b = [(val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff];
    for (let i = 0; i < count; i++) out.push(b[i]);
  };
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c === 0x7a && group.length === 0) { out.push(0, 0, 0, 0); continue; } // 'z'
    if (c === 0x7e) break; // '~>' 结束
    if (c <= 0x20) continue;
    if (c < 0x21 || c > 0x75) continue;
    group.push(c - 0x21);
    if (group.length === 5) { flush(group, 4); group = []; }
  }
  if (group.length > 1) flush(group, group.length - 1);
  return new Uint8Array(out);
}

function decodeStream(obj) {
  if (!obj || !obj.stream) return null;
  let data = obj.stream;
  // 过滤器链按声明顺序解码（常见 ASCII85Decode + FlateDecode）
  const filterM = /\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/.exec(obj.dict);
  if (!filterM) return data;
  const filters = [...filterM[1].matchAll(/\/([A-Za-z0-9]+)/g)].map(x => x[1]);
  for (const f of filters) {
    if (f === 'ASCII85Decode' || f === 'A85') data = ascii85Decode(data);
    else if (f === 'FlateDecode' || f === 'Fl') {
      try { data = pako.inflate(data); } catch (e) {
        try { data = pako.inflateRaw(data); } catch (e2) { return null; }
      }
    } else if (f === 'ASCIIHexDecode' || f === 'AHx') {
      data = hexStringBytes(bytesToLatin1(data).replace(/>.*$/s, ''));
    } else return null; // 其他过滤器暂不支持
  }
  return data;
}

/** ToUnicode CMap -> Map<code:number, unicode:string> */
function parseToUnicode(cmapText) {
  const map = new Map();
  const hexToStr = hex => {
    let out = '';
    for (let i = 0; i + 3 < hex.length + 1 && i + 4 <= hex.length; i += 4) {
      out += String.fromCharCode(parseInt(hex.substr(i, 4), 16));
    }
    if (hex.length % 4 === 2) out += String.fromCharCode(parseInt(hex.slice(-2), 16));
    return out;
  };
  for (const block of cmapText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const line of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      map.set(parseInt(line[1], 16), hexToStr(line[2]));
    }
  }
  for (const block of cmapText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const line of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g)) {
      const lo = parseInt(line[1], 16), hi = parseInt(line[2], 16);
      if (line[4]) {
        const base = parseInt(line[4].slice(-4), 16);
        const prefix = line[4].length > 4 ? hexToStr(line[4].slice(0, -4)) : '';
        for (let c = lo; c <= hi && c - lo < 100000; c++) {
          map.set(c, prefix + String.fromCharCode(base + (c - lo)));
        }
      } else if (line[5]) {
        const targets = [...line[5].matchAll(/<([0-9A-Fa-f]+)>/g)].map(x => x[1]);
        targets.forEach((t, i) => map.set(lo + i, hexToStr(t)));
      }
    }
  }
  return map;
}

const WINANSI_HIGH = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
function decodeWinAnsi(bytes) {
  let out = '';
  for (const b of bytes) {
    if (b >= 0x80 && b <= 0x9f) out += WINANSI_HIGH[b - 0x80];
    else out += String.fromCharCode(b);
  }
  return out;
}

/** 用字体信息解码一段文字字节：有 ToUnicode 按码长查表，否则 WinAnsi */
function decodeTextBytes(bytes, font) {
  if (font && font.unicodeCid && !(font.toUnicode && font.toUnicode.size)) {
    let out = '';
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      const code = bytes[i] * 256 + bytes[i + 1];
      if (code >= 0x20) out += String.fromCharCode(code);
    }
    return out;
  }
  if (font && font.toUnicode && font.toUnicode.size) {
    const codeLen = font.codeLen || 2;
    let out = '';
    for (let i = 0; i + codeLen <= bytes.length; i += codeLen) {
      let code = 0;
      for (let j = 0; j < codeLen; j++) code = code * 256 + bytes[i + j];
      out += font.toUnicode.get(code) || '';
    }
    return out;
  }
  return decodeWinAnsi(bytes);
}

/** 字体对象 -> {toUnicode, codeLen} */
function buildFont(objects, fontObjNum) {
  const obj = objects.get(fontObjNum);
  if (!obj) return null;
  let toUnicode = null;
  const tu = /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(obj.dict);
  if (tu) {
    const decoded = decodeStream(objects.get(+tu[1]));
    if (decoded) toUnicode = parseToUnicode(bytesToLatin1(decoded));
  }
  const isType0 = /\/Subtype\s*\/Type0/.test(obj.dict);
  // UniGB-UCS2-H 等 CJK 预定义编码：2 字节码即 Unicode 码点（reportlab 等生成器常用，无 ToUnicode）
  const unicodeCid = /\/Encoding\s*\/(UniGB|UniJIS|UniKS)-UCS2/.test(obj.dict)
    || (isType0 && !toUnicode && /\/Encoding\s*\/Identity-H/.test(obj.dict));
  return {
    toUnicode, unicodeCid,
    codeLen: isType0 || unicodeCid || (toUnicode && [...toUnicode.keys()].some(k => k > 255)) ? 2 : 1,
  };
}

/** 页面资源字典里的 /Font << /F1 12 0 R ... >>（可为引用或内嵌） */
function pageFonts(objects, pageDict) {
  const fonts = {};
  let fontDictText = '';
  const refM = /\/Font\s+(\d+)\s+\d+\s+R/.exec(pageDict);
  if (refM) {
    const o = objects.get(+refM[1]);
    fontDictText = o ? o.dict : '';
  } else {
    const idx = pageDict.indexOf('/Font');
    if (idx >= 0) {
      // 取 /Font 后第一个 << ... >>（容忍一层嵌套）
      let depth = 0, started = false;
      for (let i = idx; i < pageDict.length; i++) {
        if (pageDict.startsWith('<<', i)) { depth++; started = true; i++; }
        else if (pageDict.startsWith('>>', i)) { depth--; i++; if (started && depth === 0) { fontDictText = pageDict.slice(idx, i + 1); break; } }
      }
    }
  }
  for (const m of fontDictText.matchAll(/\/([A-Za-z0-9_+\-]+)\s+(\d+)\s+\d+\s+R/g)) {
    fonts[m[1]] = buildFont(objects, +m[2]);
  }
  return fonts;
}

/** 解析 PDF 字符串字面量（latin1 文本中括号内内容）-> 字节数组 */
function literalStringBytes(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      const n = s[++i];
      if (n === 'n') out.push(10);
      else if (n === 'r') out.push(13);
      else if (n === 't') out.push(9);
      else if (n === 'b') out.push(8);
      else if (n === 'f') out.push(12);
      else if (n === '(' || n === ')' || n === '\\') out.push(n.charCodeAt(0));
      else if (n >= '0' && n <= '7') {
        let oct = n;
        while (oct.length < 3 && s[i + 1] >= '0' && s[i + 1] <= '7') oct += s[++i];
        out.push(parseInt(oct, 8) & 0xff);
      } else if (n === '\n') { /* 续行 */ }
      else if (n !== undefined) out.push(n.charCodeAt(0));
    } else out.push(c.charCodeAt(0) & 0xff);
  }
  return new Uint8Array(out);
}

function hexStringBytes(hex) {
  const clean = hex.replace(/\s+/g, '');
  const padded = clean.length % 2 ? clean + '0' : clean;
  const out = new Uint8Array(padded.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(padded.substr(i * 2, 2), 16);
  return out;
}

/** 内容流 -> 行文本数组（按 Td/Tm 纵向移动与 T* 分行） */
function extractLines(contentBytes, fonts) {
  const s = bytesToLatin1(contentBytes);
  const lines = [];
  let cur = '';
  let curFont = null;
  let lastY = null;
  const flush = () => { if (cur.trim()) lines.push(cur.trim()); cur = ''; };

  // 词法扫描：字符串 / 十六进制串 / 数组 / 名字 / 数字 / 操作符
  const tokenRe = /\((?:\\.|[^\\()])*\)|<([0-9A-Fa-f\s]+)>|\[((?:[^\[\]]|\((?:\\.|[^\\()])*\))*)\]|\/([A-Za-z0-9_+\-]+)|(-?\d*\.?\d+)|([A-Za-z'"*]{1,3})/g;
  let stack = [];
  let m;
  const showText = bytes => { cur += decodeTextBytes(bytes, curFont); };
  while ((m = tokenRe.exec(s)) !== null) {
    const [tok, hex, arr, name, num, op] = m;
    if (tok.startsWith('(')) { stack.push({ str: literalStringBytes(tok.slice(1, -1)) }); continue; }
    if (hex !== undefined && tok.startsWith('<')) { stack.push({ str: hexStringBytes(hex) }); continue; }
    if (arr !== undefined) { stack.push({ arr }); continue; }
    if (name !== undefined) { stack.push({ name }); continue; }
    if (num !== undefined && tok !== '') { stack.push({ num: parseFloat(num) }); continue; }
    if (!op) continue;
    const nums = stack.filter(x => x.num !== undefined).map(x => x.num);
    if (op === 'Tf') {
      const nameTok = stack.find(x => x.name);
      curFont = nameTok ? fonts[nameTok.name] : null;
    } else if (op === 'Tj' || op === "'" || op === '"') {
      if (op !== 'Tj') flush();
      const strTok = [...stack].reverse().find(x => x.str);
      if (strTok) showText(strTok.str);
    } else if (op === 'TJ') {
      const arrTok = [...stack].reverse().find(x => x.arr !== undefined);
      if (arrTok) {
        const inner = arrTok.arr;
        const partRe = /\((?:\\.|[^\\()])*\)|<([0-9A-Fa-f\s]+)>|(-?\d*\.?\d+)/g;
        let pm;
        while ((pm = partRe.exec(inner)) !== null) {
          if (pm[0].startsWith('(')) showText(literalStringBytes(pm[0].slice(1, -1)));
          else if (pm[1] !== undefined) showText(hexStringBytes(pm[1]));
          else if (pm[2] !== undefined && parseFloat(pm[2]) < -120) cur += ' ';
        }
      }
    } else if (op === 'Td' || op === 'TD') {
      const ty = nums.length >= 2 ? nums[nums.length - 1] : 0;
      if (Math.abs(ty) > 1) flush();
    } else if (op === 'Tm') {
      const y = nums.length >= 6 ? nums[5] : null;
      if (y !== null && lastY !== null && Math.abs(y - lastY) > 1) flush();
      if (y !== null) lastY = y;
    } else if (op === 'T*') flush();
    else if (op === 'ET') flush();
    stack = [];
  }
  flush();
  return lines;
}

const PDF_HEADING_RE = /^(第[0-9一二三四五六七八九十百千零两]+[章节回卷部篇集话]|序章|序言|前言|楔子|尾声|后记|番外|Chapter\s+\d+|CHAPTER\s+\d+)/;

/** 行 -> 段落：标题行独立成段；折行合并；句末标点且段落够长时分段 */
function linesToParagraphs(lines) {
  const paras = [];
  let cur = '';
  const push = () => { if (cur) paras.push(cur); cur = ''; };
  for (const line of lines) {
    const t = line.replace(/\s+/g, ' ').trim();
    if (!t) continue;
    if (t.length <= 50 && PDF_HEADING_RE.test(t) && !/[。！？；，、]$/.test(t)) {
      push(); paras.push(t); continue;
    }
    if (!cur) { cur = t; continue; }
    const prevEndsSentence = /[。！？；…」』”’]$/.test(cur);
    if (prevEndsSentence && cur.length >= 50) {
      push(); cur = t;
    } else {
      cur += (/[\u4e00-\u9fff]$/.test(cur) || /^[\u4e00-\u9fff]/.test(t) ? '' : ' ') + t;
    }
  }
  push();
  return paras;
}

function pdfTitle(objects, text) {
  // /Info 字典或任意对象中的 /Title（字面量或十六进制 UTF-16BE）
  const hexM = /\/Title\s*<([0-9A-Fa-f\s]+)>/.exec(text);
  if (hexM) {
    const bytes = hexStringBytes(hexM[1]);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      let out = '';
      for (let i = 2; i + 1 < bytes.length; i += 2) out += String.fromCharCode(bytes[i] * 256 + bytes[i + 1]);
      if (out.trim()) return out.trim();
    }
    const s = decodeWinAnsi(bytes).trim();
    if (s) return s;
  }
  const litM = /\/Title\s*\((?:\\.|[^\\()])*\)/.exec(text);
  if (litM) {
    const inner = litM[0].slice(litM[0].indexOf('(') + 1, -1);
    const bytes = literalStringBytes(inner);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      let out = '';
      for (let i = 2; i + 1 < bytes.length; i += 2) out += String.fromCharCode(bytes[i] * 256 + bytes[i + 1]);
      if (out.trim()) return out.trim();
    }
    const s = decodeWinAnsi(bytes).trim();
    if (s) return s;
  }
  return '';
}

/** 页面顺序：遍历 /Pages 树的 /Kids；找不到则按对象号排序全部 /Type /Page */
function orderedPages(objects) {
  const pages = [];
  const visited = new Set();
  const walk = num => {
    if (visited.has(num)) return;
    visited.add(num);
    const obj = objects.get(num);
    if (!obj) return;
    if (/\/Type\s*\/Page(?![a-zA-Z])/.test(obj.dict)) { pages.push(num); return; }
    const kidsM = /\/Kids\s*\[([^\]]*)\]/.exec(obj.dict);
    if (kidsM) {
      for (const k of kidsM[1].matchAll(/(\d+)\s+\d+\s+R/g)) walk(+k[1]);
    }
  };
  for (const [num, obj] of objects) {
    if (/\/Type\s*\/Catalog/.test(obj.dict)) {
      const pagesRef = /\/Pages\s+(\d+)\s+\d+\s+R/.exec(obj.dict);
      if (pagesRef) walk(+pagesRef[1]);
    }
  }
  if (!pages.length) {
    for (const [num, obj] of [...objects].sort((a, b) => a[0] - b[0])) {
      if (/\/Type\s*\/Page(?![a-zA-Z])/.test(obj.dict)) pages.push(num);
    }
  }
  return pages;
}

/**
 * 解析 PDF -> {title, author, format:'pdf', paragraphs:[...], pageCount}
 * 章节切分由 parsers.splitChapters 完成（与 TXT 共用智能分章）。
 */
function parsePdf(buffer, fileName) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const head = bytesToLatin1(bytes.subarray(0, 1024));
  if (!head.includes('%PDF-')) throw new Error('不是有效的 PDF 文件');
  const text = bytesToLatin1(bytes);
  if (/\/Encrypt\b/.test(text)) {
    throw new Error('该 PDF 已加密，无法解析。请先用阅读器去除密码保护后重新导入');
  }
  const objects = parseObjects(bytes);
  const pageNums = orderedPages(objects);
  if (!pageNums.length) throw new Error('PDF 中找不到页面，文件可能已损坏');

  const allLines = [];
  for (const num of pageNums) {
    const page = objects.get(num);
    const fonts = pageFonts(objects, page.dict);
    // /Contents 可为单个引用或引用数组
    const contentRefs = [];
    const arrM = /\/Contents\s*\[([^\]]*)\]/.exec(page.dict);
    const singleM = /\/Contents\s+(\d+)\s+\d+\s+R/.exec(page.dict);
    if (arrM) for (const r of arrM[1].matchAll(/(\d+)\s+\d+\s+R/g)) contentRefs.push(+r[1]);
    else if (singleM) contentRefs.push(+singleM[1]);
    for (const ref of contentRefs) {
      const decoded = decodeStream(objects.get(ref));
      if (decoded) allLines.push(...extractLines(decoded, fonts));
    }
  }
  const paragraphs = linesToParagraphs(allLines);
  const totalChars = paragraphs.reduce((n, p) => n + p.length, 0);
  if (totalChars < 20) {
    throw new Error('该 PDF 没有可提取的文本层（可能是扫描版图片 PDF），需要 OCR 识别，后续版本支持；当前请导入文本型 PDF 或 EPUB/TXT');
  }
  const authorM = /\/Author\s*\((?:\\.|[^\\()])*\)/.exec(text);
  return {
    title: pdfTitle(objects, text) || String(fileName || '未命名书籍').replace(/\.[^.]+$/, ''),
    author: authorM ? decodeWinAnsi(literalStringBytes(
      authorM[0].slice(authorM[0].indexOf('(') + 1, -1))).trim() : '',
    format: 'pdf',
    paragraphs,
    pageCount: pageNums.length,
  };
}

module.exports = { parsePdf, parseToUnicode, linesToParagraphs, extractLines };
