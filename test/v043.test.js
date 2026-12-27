'use strict';
/* v0.4.3 单测：选区落点校准 / 菜单定位 / EPUB 内嵌图片提取与分页占位 */
const assert = require('assert');
const JSZip = require('jszip');
const { pointToOffset, rangeRects, menuPosition } = require('../src/core/selection');
const { parseEpub, isImagePara, imageParaName } = require('../src/core/parsers');
const { paginateChapter, paraLines } = require('../src/core/pagination');
const { chapterChunks } = require('../src/core/textChunks');

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };

async function main() {
  // ---- 落点校准：各字号/行距，点在第 k 字中心应精确命中 k ----
  for (const fontSize of [16, 19, 21, 24, 28]) {
    for (const lineHeight of [1.6, 1.75, 1.9]) {
      const marginH = 22, width = 390;
      const capacity = (width - marginH * 2) / fontSize;
      const text = '山重水复疑无路柳暗花明又一村'.repeat(4); // 56 字，多行
      const items = [{ para: 0, text, start: 0, end: text.length, first: true, last: true }];
      const linePx = fontSize * lineHeight;
      const linesCount = Math.ceil(text.length / Math.floor(capacity));
      // 实际布局高度带取整误差（模拟 RN）
      const frameH = Math.round(linesCount * linePx);
      const frames = [{ x: marginH, y: 100, w: width - marginH * 2, h: frameH }];
      const metrics = { fontSize, linePx, charsPerLine: Math.floor(capacity), capacity, marginH };
      const perLine = Math.floor(capacity);
      for (const k of [0, 1, 5, perLine - 1, perLine, perLine + 3, text.length - 1]) {
        const line = Math.floor(k / perLine);
        const col = k % perLine;
        const x = marginH + (col + 0.5) * fontSize;
        const y = 100 + (line + 0.5) * (frameH / linesCount);
        const pos = pointToOffset(items, frames, metrics, x, y);
        ok(pos.offset === k,
          `字号${fontSize} 行距${lineHeight} 落点字${k} 命中 ${pos.offset}`);
      }
      // 矩形与落点一致：选区 [3,8) 矩形 x 应在第 3 字处
      const rects = rangeRects(items, frames, metrics,
        { startPara: 0, startOffset: 3, endPara: 0, endOffset: 8 });
      ok(Math.abs(rects[0].x - (marginH + 3 * fontSize)) < 0.01, '选区矩形 x 校准');
      ok(Math.abs(rects[0].w - 5 * fontSize) < 0.01, '选区矩形宽校准');
    }
  }

  // 中英文混排：ASCII 半角
  {
    const fontSize = 20, marginH = 22;
    const text = '中文abc中文';
    const items = [{ para: 0, text, start: 0, end: text.length, first: true, last: true }];
    const frames = [{ x: marginH, y: 0, w: 346, h: 35 }];
    const metrics = { fontSize, linePx: 35, charsPerLine: 17, capacity: 17.3, marginH };
    // 'a' 在权重 2..2.5，中心 x=22+2.25*20=67
    ok(pointToOffset(items, frames, metrics, 67, 17).offset === 2, '混排落点 a');
    // 第三个中文在权重 3.5..4.5，中心 22+4*20=102
    ok(pointToOffset(items, frames, metrics, 102, 17).offset === 5, '混排落点中文');
  }

  // 菜单定位：上方空间足在上，不足在下
  const above = menuPosition([{ x: 100, y: 400, w: 80, h: 30 }], 390, 800, 372, 74);
  ok(above.placement === 'above' && above.top === 400 - 74 - 14, '菜单在选区上方');
  const below = menuPosition([{ x: 100, y: 60, w: 80, h: 30 }], 390, 800, 372, 74);
  ok(below.placement === 'below' && below.top === 104, '上方不足菜单移下方');
  ok(above.left >= 8 && above.left + 372 <= 390 - 8 + 372, '菜单不溢出');

  // ---- EPUB 内嵌图片 ----
  const zip = new JSZip();
  zip.file('OEBPS/content.opf',
    `<package><metadata><dc:title>带图之书</dc:title></metadata><manifest>` +
    `<item id="c1" href="text/c1.xhtml" media-type="application/xhtml+xml"/>` +
    `<item id="im1" href="images/pic1.jpg" media-type="image/jpeg"/></manifest>` +
    `<spine><itemref idref="c1"/></spine></package>`);
  zip.file('OEBPS/text/c1.xhtml',
    '<html><body><h1>第一章</h1><p>图片之前的话。</p>' +
    '<p><img src="../images/pic1.jpg" alt="插图"/></p><p>图片之后的话。</p></body></html>');
  const imgBytes = Buffer.alloc(800, 0xab);
  zip.file('OEBPS/images/pic1.jpg', imgBytes);
  const epub = await parseEpub(await zip.generateAsync({ type: 'nodebuffer' }), 'img.epub');
  ok(epub.images.length === 1, '内嵌图片提取数量');
  ok(Buffer.from(epub.images[0].base64, 'base64').equals(imgBytes), '图片字节一致');
  const paras = epub.chapters[0].paragraphs;
  const imgIdx = paras.findIndex(isImagePara);
  ok(imgIdx > 0 && imageParaName(paras[imgIdx]) === epub.images[0].name, '图片占位段位置');
  ok(paras[imgIdx - 1].includes('图片之前') && paras[imgIdx + 1].includes('图片之后'),
    '图片在正文对应位置');

  // 分页占位：图片段占多行且不拆分
  ok(paraLines(paras[imgIdx], 18, 8) === 8, '图片段占位行数');
  const pages = paginateChapter(
    ['短段。', paras[imgIdx], '尾段。'],
    { charsPerLine: 18, linesPerPage: 10, imageLines: 8 });
  ok(pages.flatMap(p => p.items).filter(it => isImagePara(it.text)).length === 1,
    '图片段分页不拆分');

  // 朗读跳过图片段
  const chunks = chapterChunks({ paragraphs: paras });
  ok(chunks.every(c => !isImagePara(c)) && chunks.join('').includes('图片之前'),
    '朗读跳过图片');

  console.log(`v043.test.js 全部通过（${n} 项断言）`);
}

main().catch(e => { console.error(e); process.exit(1); });

// ---- SSML 自然度 + 朗读文本规范化 ----
{
  const { buildSsml, punctuatedSsml } = require('../src/core/ssml');
  const { normalizeSpeechText } = require('../src/core/speechText');
  const ssml = buildSsml({ text: '他说：“走吧。”然后出发了，好吗？', voice: 'zh-CN-XiaoxiaoNeural', speed: 1.25, style: 'narration-relaxed' });
  ok(ssml.includes('express-as style="narration-relaxed"'), 'SSML 风格');
  ok(ssml.includes('rate="+25%"'), 'SSML 语速');
  ok(ssml.includes('pitch="+4%"'), '对话语气区分');
  ok((ssml.match(/break time=/g) || []).length >= 3, '标点停顿');
  ok(punctuatedSsml('好，真的。').includes('160ms') && punctuatedSsml('好，真的。').includes('420ms'),
    '逗号句号差异化停顿');
  const noStyle = buildSsml({ text: '测试', voice: 'zh-CN-YunjianNeural', speed: 1, style: 'lyrical' });
  ok(!noStyle.includes('express-as'), '音色不支持的风格不下发');
  ok(normalizeSpeechText('2026年增长了15.5%，共1234人') === '二零二六年增长了百分之十五点五，共一千二百三十四人',
    '数字读法规范化: ' + normalizeSpeechText('2026年增长了15.5%，共1234人'));
  console.log('SSML/规范化断言通过，累计 ' + n + ' 项');
}
