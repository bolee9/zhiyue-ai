'use strict';
/**
 * 原生阅读器数据层（纯逻辑，可 node 测试）。
 * JS 分页结果 -> 原生文本引擎（iOS TextKit / Android StaticLayout）载荷：
 * 每页 items 带段落索引与段内字符偏移（UTF-16，与 NSString/Android
 * String 同口径），原生选区/划线/听读高亮按同一偏移模型回传，
 * 与 JS 条带模式的划线数据完全兼容。
 */
const { headingLevel, isDupTitle } = require('./pagination');
// 图片段前缀与 parsers 同口径（本地定义避免载荷层拉入解析依赖）
const IMG_PREFIX = '\u0001IMG:';
const isImagePara = t => typeof t === 'string' && t.startsWith(IMG_PREFIX);
const imageParaName = t => (isImagePara(t) ? t.slice(IMG_PREFIX.length) : '');
const { highlightColor } = require('./selection');

/** 单页 items -> 原生载荷（过滤与章标题重复的首段，图片段转图片项） */
function nativeItems(items, paragraphs, title, imageDir) {
  const out = [];
  (items || []).forEach(it => {
    if (it.para === 0 && it.first && isDupTitle(it.text, title)) return;
    if (isImagePara(it.text)) {
      const name = imageParaName(it.text);
      out.push({
        para: it.para, start: it.start, end: it.end,
        first: !!it.first, last: true, heading: 0,
        image: (imageDir || '') + name, imageName: name,
      });
      return;
    }
    out.push({
      para: it.para, start: it.start, end: it.end,
      first: !!it.first, last: !!it.last,
      heading: headingLevel((paragraphs || [])[it.para] || it.text),
      text: it.text,
    });
  });
  return out;
}

/**
 * 组装原生页列表：[上章末页哨兵?] + 本章各页 + [下章首页哨兵?]。
 * sentinel: -1/0/1；chapterOffset 同值，落定哨兵页由 JS 跨章。
 * prev/next: {items, paragraphs, title, pageIndex} 或 null。
 */
function buildNativePages({ pages, paragraphs, title, prev, next, imageDir }) {
  const out = [];
  if (prev) {
    out.push({
      sentinel: -1, chapterOffset: -1,
      title: prev.pageIndex === 0 ? (prev.title || '') : '',
      items: nativeItems(prev.items, prev.paragraphs, prev.title, imageDir),
    });
  }
  (pages || []).forEach((pg, i) => {
    out.push({
      sentinel: 0, chapterOffset: 0,
      title: i === 0 ? (title || '') : '',
      items: nativeItems(pg.items, paragraphs, title, imageDir),
    });
  });
  if (next) {
    out.push({
      sentinel: 1, chapterOffset: 1,
      title: next.pageIndex === 0 ? (next.title || '') : '',
      items: nativeItems(next.items, next.paragraphs, next.title, imageDir),
    });
  }
  if (!out.length) out.push({ sentinel: 0, chapterOffset: 0, title: title || '', items: [] });
  return out;
}

/** 原生样式载荷：与 JS 锁定样式同一几何/字号/行高/主题 */
function buildNativeStyle(s) {
  return {
    fontSize: s.fontSize,
    lineHeight: s.lineHeight,
    fontFamily: s.fontFamily || 'default', // default | serif | sans
    fontWeight: Number(s.fontWeight) || 400,
    textColor: s.textColor,
    bgColor: s.bgColor,
    accentColor: s.accentColor,
    marginH: s.marginH,
    topPad: s.topPad,
    bottomReserve: s.bottomReserve,
    paraSpacing: s.paraSpacing,
    indentPx: s.indentPx || 0,
  };
}

/** 本章划线 -> 原生高亮载荷（颜色在 JS 解析为 bg/dot 两值） */
function buildNativeHighlights(notes, chapter) {
  return (notes || [])
    .filter(n => n.kind === 'highlight' && n.chapter === chapter)
    .map(n => {
      const c = highlightColor(n.color);
      return {
        id: String(n.id),
        startPara: n.paragraph, startOffset: n.startOffset || 0,
        endPara: n.endParagraph == null ? n.paragraph : n.endParagraph,
        endOffset: n.endOffset == null ? (n.excerpt || '').length : n.endOffset,
        bg: c.bg, dot: c.dot,
      };
    });
}

/** 选区 -> 原生载荷（null 表示无选区） */
function buildNativeSelection(selection) {
  if (!selection) return null;
  return {
    startPara: selection.startPara, startOffset: selection.startOffset,
    endPara: selection.endPara, endOffset: selection.endOffset,
  };
}

/**
 * 原生落定页 -> JS 动作：哨兵页跨章，其余为本章页码。
 * index 为原生页列表下标（含哨兵）。
 */
function settledAction(index, { chapter, chapterCount, pageCount }) {
  const off = chapter > 0 ? 1 : 0;
  const total = pageCount + off + (chapter < chapterCount - 1 ? 1 : 0);
  const idx = Math.min(total - 1, Math.max(0, index || 0));
  if (chapter > 0 && idx === 0) return { kind: 'prevChapter' };
  if (chapter < chapterCount - 1 && idx === pageCount + off) {
    return { kind: 'nextChapter' };
  }
  return { kind: 'page', page: Math.min(pageCount - 1, Math.max(0, idx - off)) };
}

/** 本章页码 -> 原生页列表下标 */
function nativeIndexOfPage(page, chapter) {
  return page + (chapter > 0 ? 1 : 0);
}

/** 原生事件 rectsJson 安全解析（坏数据返回空数组，不崩） */
function parseNativeRects(json) {
  try {
    const arr = typeof json === 'string' ? JSON.parse(json) : json;
    if (!Array.isArray(arr)) return [];
    return arr.filter(r => r && isFinite(r.x) && isFinite(r.y) &&
      isFinite(r.w) && isFinite(r.h) && r.w > 0 && r.h > 0)
      .map(r => ({ x: r.x, y: r.y, w: r.w, h: r.h }));
  } catch (e) { return []; }
}

/** 原生选区事件位置规范化（para/offset 非负整数） */
function nativePos(e) {
  if (!e) return null;
  const para = Math.max(0, Math.floor(Number(e.para) || 0));
  const offset = Math.max(0, Math.floor(Number(e.offset) || 0));
  return { para, offset };
}

module.exports = {
  buildNativePages, buildNativeStyle, buildNativeHighlights,
  buildNativeSelection, settledAction, nativeIndexOfPage,
  parseNativeRects, nativePos, IMG_PREFIX,
};
