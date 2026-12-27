'use strict';
/* v0.4.1 单测：PDF 文本解析 / EPUB 真实封面 / TXT 智能分章 / 离线缓存片段一致性 */
const assert = require('assert');
const pako = require('pako');
const JSZip = require('jszip');
const { parseBook, parseTxt, parseEpub, isChapterTitle } = require('../src/core/parsers');
const { splitLongParagraph, chapterChunks } = require('../src/core/textChunks');

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };

/** 构造真实文本型 PDF：Flate 内容流 + ToUnicode 中文 CID 字体 + WinAnsi 英文 */
function buildPdf() {
  const zh = '第一章启程这是正文段落讲述主人公出发前往远方的故事他走过山川河流第二章归来多年以后他回到故乡发现一切都变了模样';
  const codes = {};
  [...new Set(zh)].forEach((c, i) => { codes[c] = i + 1; });
  const enc = s => [...s].map(c => codes[c].toString(16).padStart(4, '0')).join('');
  const bfchar = Object.entries(codes)
    .map(([c, code]) => `<${code.toString(16).padStart(4, '0')}> <${c.charCodeAt(0).toString(16).padStart(4, '0')}>`)
    .join('\n');
  const cmap = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n` +
    `1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n` +
    `${Object.keys(codes).length} beginbfchar\n${bfchar}\nendbfchar\nendcmap\nend\nend`;
  const page1 = `BT /F1 14 Tf 72 720 Td (Chapter One Departure) Tj T* (Hello Zhiyue Reader) Tj ET\n` +
    `BT /F2 12 Tf 72 680 Td <${enc('第一章 启程'.replace(' ', ''))}> Tj T* ` +
    `<${enc('这是正文段落讲述主人公出发前往远方的故事')}> Tj T* ` +
    `<${enc('他走过山川河流')}> Tj ET`;
  const page2 = `BT /F2 12 Tf 72 720 Td <${enc('第二章归来')}> Tj T* ` +
    `<${enc('多年以后他回到故乡发现一切都变了模样')}> Tj ET`;
  const stream = s => {
    const comp = pako.deflate(Buffer.from(s, 'latin1'));
    return { dict: `<< /Length ${comp.length} /Filter /FlateDecode >>`, data: comp };
  };
  const titleHex = 'FEFF' + [...'测试之书'].map(c => c.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R ' +
      '/Resources << /Font << /F1 7 0 R /F2 8 0 R >> >> >>',
    stream(page1),
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R ' +
      '/Resources << /Font << /F1 7 0 R /F2 8 0 R >> >> >>',
    stream(page2),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /FakeCID /Encoding /Identity-H /ToUnicode 9 0 R >>',
    stream(cmap),
    `<< /Title <${titleHex}> /Author (Tester) >>`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  const chunks = [Buffer.from(pdf, 'latin1')];
  let len = pdf.length;
  objs.forEach((o, i) => {
    offsets.push(len);
    const head = Buffer.from(`${i + 1} 0 obj\n`, 'latin1');
    chunks.push(head); len += head.length;
    if (typeof o === 'string') {
      const b = Buffer.from(o + '\nendobj\n', 'latin1');
      chunks.push(b); len += b.length;
    } else {
      const h = Buffer.from(o.dict + '\nstream\n', 'latin1');
      const tail = Buffer.from('\nendstream\nendobj\n', 'latin1');
      chunks.push(h, Buffer.from(o.data), tail);
      len += h.length + o.data.length + tail.length;
    }
  });
  const xrefPos = len;
  let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) xref += String(off).padStart(10, '0') + ' 00000 n \n';
  xref += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 10 0 R >>\n` +
    `startxref\n${xrefPos}\n%%EOF`;
  chunks.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(chunks);
}

async function main() {
  // ---------- PDF ----------
  const pdfBuf = buildPdf();
  const book = await parseBook(pdfBuf.buffer.slice(pdfBuf.byteOffset, pdfBuf.byteOffset + pdfBuf.length), 'test.pdf');
  ok(book.format === 'pdf', 'PDF format');
  ok(book.title === '测试之书', 'PDF /Title UTF-16BE 解析: ' + book.title);
  ok(book.author === 'Tester', 'PDF 作者');
  const allText = book.chapters.map(c => c.title + c.paragraphs.join('')).join('|');
  ok(allText.includes('Hello Zhiyue Reader'), 'WinAnsi 英文提取: ' + allText);
  ok(allText.includes('这是正文段落讲述主人公出发前往远方的故事'), 'ToUnicode 中文提取');
  ok(allText.includes('多年以后他回到故乡'), '第二页中文提取（页面顺序）');
  ok(book.chapters.length >= 2, 'PDF 按章节标题分章: ' + book.chapters.map(c => c.title).join(','));

  // 扫描版（无文本层）明确报错
  const scanPdf = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n' +
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n' +
    '4 0 obj\n<< /Length 20 >>\nstream\nq 612 0 0 792 0 0 cm Q\nendstream\nendobj\n%%EOF', 'latin1');
  let scanErr = '';
  try { await parseBook(scanPdf.buffer.slice(scanPdf.byteOffset, scanPdf.byteOffset + scanPdf.length), 'scan.pdf'); }
  catch (e) { scanErr = e.message; }
  ok(/OCR/.test(scanErr), '扫描版提示需 OCR: ' + scanErr);

  // 加密 PDF 明确报错
  const encPdf = Buffer.concat([pdfBuf, Buffer.from('\n/Encrypt 11 0 R', 'latin1')]);
  let encErr = '';
  try { await parseBook(encPdf.buffer.slice(encPdf.byteOffset, encPdf.byteOffset + encPdf.length), 'enc.pdf'); }
  catch (e) { encErr = e.message; }
  ok(/加密/.test(encErr), '加密 PDF 报错: ' + encErr);

  // ---------- EPUB 真实封面 ----------
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip');
  zip.file('OEBPS/content.opf',
    `<?xml version="1.0"?><package><metadata><dc:title>封面之书</dc:title>` +
    `<dc:creator>作者甲</dc:creator><meta name="cover" content="cover-img"/></metadata>` +
    `<manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>` +
    `<item id="cover-img" href="images/cover.jpg" media-type="image/jpeg"/></manifest>` +
    `<spine><itemref idref="c1"/></spine></package>`);
  zip.file('OEBPS/c1.xhtml', '<html><body><h1>第一章</h1><p>正文内容在这里。</p></body></html>');
  const coverBytes = Buffer.alloc(500, 0xff);
  coverBytes[0] = 0xff; coverBytes[1] = 0xd8; // JPEG 头
  zip.file('OEBPS/images/cover.jpg', coverBytes);
  const epubBuf = await zip.generateAsync({ type: 'nodebuffer' });
  const epub = await parseEpub(epubBuf, 'cover.epub');
  ok(epub.cover && epub.cover.ext === 'jpg', 'EPUB 封面提取 ext');
  ok(Buffer.from(epub.cover.base64, 'base64').equals(coverBytes), 'EPUB 封面字节一致');

  const zip2 = new JSZip();
  zip2.file('OEBPS/content.opf',
    `<package><metadata><dc:title>无封面</dc:title></metadata>` +
    `<manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest>` +
    `<spine><itemref idref="c1"/></spine></package>`);
  zip2.file('OEBPS/c1.xhtml', '<html><body><p>只有正文。</p></body></html>');
  const epub2 = await parseEpub(await zip2.generateAsync({ type: 'nodebuffer' }), 'nocover.epub');
  ok(epub2.cover === null, '无封面回退 null');

  // ---------- TXT 智能分章 ----------
  const novel = [
    '书名占位', '作者占位', '',
    '001 启程', '他背起行囊，走出了村口。', '天还没亮，路上只有他一个人。',
    '002 遇险', '山路陡峭，他差点滑下悬崖。', '幸好抓住了藤蔓。',
    '003 脱困', '他顺着藤蔓爬了上来，继续赶路。',
    '004 抵达', '终于在黄昏时分到达了城镇。',
  ].join('\n');
  const txtBook = parseTxt(novel, 'novel.txt');
  ok(txtBook.chapters.length === 5, '数字编号智能分章: ' + txtBook.chapters.map(c => c.title).join(','));
  ok(txtBook.chapters[1].title === '001 启程', '章节标题保留');

  const volBook = parseTxt([
    '卷一 江湖', '第一章 出山', '正文一。', '第二章 入世', '正文二。',
    '卷二 朝堂', '第三章 殿试', '正文三。', '第四章 授官', '正文四。',
  ].join('\n'), 'vol.txt');
  ok(volBook.chapters.length >= 4, '卷+章分章: ' + volBook.chapters.map(c => c.title).join(','));

  // 防误判：正文偶然数字行不足 3 个候选时不启用宽松规则
  const plain = parseTxt('他数了数口袋。\n3 个铜板。\n然后继续走路，走了很久很久。\n天黑了。', 'plain.txt');
  ok(plain.chapters.length === 1, '普通文本不误分章');
  ok(isChapterTitle('第十二章 决战前夜'), '中文数字章标题');
  ok(!isChapterTitle('他走进了第三章的门。'), '句末标点正文不误判');
  ok(!isChapterTitle('这是一个很长的句子，里面提到了第一章的内容，但是它本身是正文段落不是标题啊。'), '长句不误判');

  // ---------- 离线缓存片段与播放一致 ----------
  const longPara = '山重水复疑无路，柳暗花明又一村。'.repeat(40);
  const chunks = chapterChunks({ paragraphs: ['短段。', longPara, '尾段。'] });
  ok(chunks[0] === '短段。' && chunks[chunks.length - 1] === '尾段。', '整章片段顺序');
  ok(chunks.every(c => c.length <= 300), '片段长度受控');
  ok(splitLongParagraph(longPara).join('') === longPara, '切分不丢字');

  console.log(`v041.test.js 全部通过（${n} 项断言）`);
}

main().catch(e => { console.error(e); process.exit(1); });
