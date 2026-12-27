'use strict';
/**
 * 知阅 AI — 分页阅读引擎（纯逻辑，可 node 测试）
 *
 * 按估算行数把一章段落切成页：CJK 字符按全角宽、ASCII 按半角宽估算每行字数，
 * 长段落可跨页拆分（记录 para 索引与字符区间，支持页码↔段落双向映射）。
 * 估算留安全余量（linesPerPage 由调用方按屏高/行高算并预留），宁可页底留白不溢出。
 */

/** 字符宽度权重：CJK/全角=1，其余=0.5 */
function charWeight(ch) {
  const code = ch.charCodeAt(0);
  return (code >= 0x1100 && (
    code <= 0x11ff || code >= 0x2e80)) ? 1 : 0.5;
}

function textWidth(text) {
  let w = 0;
  for (const ch of String(text || '')) w += charWeight(ch);
  return w;
}

/** 段落占行数（至少 1 行） */
function paraLines(text, charsPerLine) {
  return Math.max(1, Math.ceil(textWidth(text) / Math.max(1, charsPerLine)));
}

/**
 * 把章节段落分页。
 * @param paragraphs string[]
 * @param opts {charsPerLine, linesPerPage, paraGapLines} paraGapLines: 段间距折算行数(可小数)
 * @returns pages: [{items:[{para, text, start, end, first}]}]
 *   first=true 表示该片段是段落开头（渲染时加段间距/首行缩进语义）
 */
function paginateChapter(paragraphs, opts) {
  const charsPerLine = Math.max(4, opts.charsPerLine || 18);
  const linesPerPage = Math.max(4, opts.linesPerPage || 20);
  const gap = opts.paraGapLines == null ? 0.45 : opts.paraGapLines;
  const firstPageLines = opts.firstPageLines || linesPerPage;
  let capacity = firstPageLines; // 当前页容量（首页给章节标题留位）
  const pages = [];
  let page = { items: [] };
  let used = 0; // 已用行数（浮点）

  const flush = () => { if (page.items.length) pages.push(page); page = { items: [] }; used = 0; capacity = linesPerPage; };

  (paragraphs || []).forEach((text, para) => {
    let rest = String(text || '');
    let start = 0;
    let first = true;
    while (rest.length > 0 || first) {
      const gapLines = first && page.items.length ? gap : 0;
      const avail = capacity - used - gapLines;
      const need = paraLines(rest, charsPerLine);
      if (need <= avail) {
        page.items.push({ para, text: rest, start, end: start + rest.length, first, last: true });
        used += gapLines + need;
        break;
      }
      if (avail < 1) { flush(); continue; }
      // 本页只能放 avail 行：按宽度切一段
      const maxWidth = Math.floor(avail) * charsPerLine;
      let w = 0, cut = 0;
      while (cut < rest.length && w + charWeight(rest[cut]) <= maxWidth) {
        w += charWeight(rest[cut]); cut++;
      }
      if (cut === 0) { flush(); continue; }
      page.items.push({ para, text: rest.slice(0, cut), start, end: start + cut, first, last: false });
      start += cut;
      rest = rest.slice(cut);
      first = false;
      flush();
    }
  });
  flush();
  if (!pages.length) pages.push({ items: [] });
  return pages;
}

/** 段落所在的页码（段落跨页时返回其开头所在页） */
function pageOfParagraph(pages, para) {
  for (let i = 0; i < pages.length; i++) {
    if (pages[i].items.some(it => it.para === para && it.first)) return i;
  }
  for (let i = 0; i < pages.length; i++) {
    if (pages[i].items.some(it => it.para === para)) return i;
  }
  return para <= 0 ? 0 : pages.length - 1;
}

/** 某页第一个段落索引 */
function firstParaOfPage(pages, pageIndex) {
  const p = pages[Math.min(Math.max(0, pageIndex), pages.length - 1)];
  return p && p.items.length ? p.items[0].para : 0;
}

module.exports = { charWeight, textWidth, paraLines, paginateChapter, pageOfParagraph, firstParaOfPage };
