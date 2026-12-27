'use strict';
/**
 * 知阅 AI — 文字选区与划线定位（纯逻辑，可 node 测试）
 *
 * 定位模型：{para, offset}（章节内段落索引 + 段内字符偏移），与分页无关，
 * 翻页/改字号/重开书后按同一偏移还原，不会因分页变化错位。
 * 几何换算基于分页片段 items + 其布局 frames + 字体 metrics 估算：
 * CJK 全角宽=字号、ASCII 半角，与分页引擎同一套宽度模型。
 */
const { charWeight, textWidth } = require('./pagination');

/** 划线颜色（底纹 rgba + 实色点） */
const HIGHLIGHT_COLORS = [
  { key: 'gold', label: '金色', dot: '#C49A4C', bg: 'rgba(196,154,76,0.38)' },
  { key: 'green', label: '绿色', dot: '#4C7257', bg: 'rgba(76,114,87,0.32)' },
  { key: 'blue', label: '蓝色', dot: '#43597E', bg: 'rgba(67,89,126,0.32)' },
  { key: 'pink', label: '粉色', dot: '#B56B7A', bg: 'rgba(181,107,122,0.34)' },
  { key: 'purple', label: '紫色', dot: '#5D4E7A', bg: 'rgba(93,78,122,0.32)' },
];

function highlightColor(key) {
  return HIGHLIGHT_COLORS.find(c => c.key === key) || HIGHLIGHT_COLORS[0];
}

/** 位置比较：{para, offset} */
function comparePos(a, b) {
  if (a.para !== b.para) return a.para - b.para;
  return a.offset - b.offset;
}

/** 任意两端点规范化为 {startPara,startOffset,endPara,endOffset}（start<=end） */
function normalizeSelection(a, b) {
  const [s, e] = comparePos(a, b) <= 0 ? [a, b] : [b, a];
  return { startPara: s.para, startOffset: s.offset, endPara: e.para, endOffset: e.offset };
}

function rangeStart(range) { return { para: range.startPara, offset: range.startOffset }; }
function rangeEnd(range) { return { para: range.endPara, offset: range.endOffset }; }

/** 选区文字（跨段以换行连接） */
function selectionText(paragraphs, range) {
  const parts = [];
  for (let p = range.startPara; p <= range.endPara; p++) {
    const text = String((paragraphs || [])[p] || '');
    const from = p === range.startPara ? range.startOffset : 0;
    const to = p === range.endPara ? range.endOffset : text.length;
    parts.push(text.slice(from, to));
  }
  return parts.join('\n');
}

/**
 * 长按初始选区：向两侧扩展到标点边界（中文无词界，按分句选），
 * 单侧最多扩 40 字，避免整段被选。
 */
function expandSelection(paragraphs, pos) {
  const text = String((paragraphs || [])[pos.para] || '');
  if (!text) return normalizeSelection(pos, pos);
  const punct = '。！？；：，、,.!?;:\n';
  let start = Math.min(pos.offset, text.length);
  let end = start;
  while (start > 0 && pos.offset - start < 40 && !punct.includes(text[start - 1])) start--;
  while (end < text.length && end - pos.offset < 40 && !punct.includes(text[end])) end++;
  if (end === start) end = Math.min(text.length, start + 1);
  return { startPara: pos.para, startOffset: start, endPara: pos.para, endOffset: end };
}

/** 按每行字数把片段文本切行：[{start,end}]（相对片段文本） */
function wrapLines(text, charsPerLine) {
  const lines = [];
  let start = 0;
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    const cw = charWeight(text[i]);
    if (w + cw > charsPerLine && i > start) {
      lines.push({ start, end: i });
      start = i;
      w = 0;
    }
    w += cw;
  }
  lines.push({ start, end: text.length });
  return lines;
}

/**
 * 屏幕点 -> {para, offset}。
 * items: 当前页分页片段；frames: 与 items 平行的布局 {x,y,w,h}（屏幕坐标系）；
 * metrics: {fontSize, linePx, charsPerLine, marginH}
 */
function pointToOffset(items, frames, metrics, x, y) {
  if (!items || !items.length) return { para: 0, offset: 0 };
  let idx = items.findIndex((_, i) => frames[i] && y >= frames[i].y && y <= frames[i].y + frames[i].h);
  if (idx < 0) {
    // 落在段间距/页眉页脚：取最近片段
    let best = Infinity;
    items.forEach((_, i) => {
      if (!frames[i]) return;
      const d = y < frames[i].y ? frames[i].y - y : y - (frames[i].y + frames[i].h);
      if (d < best) { best = d; idx = i; }
    });
    if (idx < 0) idx = 0;
  }
  const item = items[idx];
  const frame = frames[idx] || { y: 0, h: metrics.linePx };
  const lines = wrapLines(item.text, metrics.charsPerLine);
  const lineIdx = Math.min(lines.length - 1,
    Math.max(0, Math.floor((y - frame.y) / metrics.linePx)));
  const line = lines[lineIdx];
  const targetWeight = Math.max(0, (x - metrics.marginH) / metrics.fontSize);
  let w = 0;
  let col = line.start;
  while (col < line.end) {
    const cw = charWeight(item.text[col]);
    if (w + cw / 2 >= targetWeight) break; // 落在字符左半选其前、右半选其后
    w += cw;
    col++;
  }
  return { para: item.para, offset: item.start + col };
}

/**
 * 选区/划线范围 -> 当前页高亮矩形数组 [{x,y,w,h}]（屏幕坐标系）。
 * 只渲染与当前页片段相交的部分，跨页划线在每一页各显示本页部分。
 */
function rangeRects(items, frames, metrics, range) {
  const rects = [];
  (items || []).forEach((item, i) => {
    const frame = frames[i];
    if (!frame) return;
    if (item.para < range.startPara || item.para > range.endPara) return;
    const from = item.para === range.startPara ? range.startOffset : 0;
    const to = item.para === range.endPara ? range.endOffset : Infinity;
    const a = Math.max(item.start, from);
    const b = Math.min(item.end, to);
    if (b <= a) return;
    const lines = wrapLines(item.text, metrics.charsPerLine);
    lines.forEach((line, lineIdx) => {
      const segA = Math.max(a - item.start, line.start);
      const segB = Math.min(b - item.start, line.end);
      if (segB <= segA) return;
      const xOff = textWidth(item.text.slice(line.start, segA)) * metrics.fontSize;
      const w = Math.max(2, textWidth(item.text.slice(segA, segB)) * metrics.fontSize);
      rects.push({
        x: metrics.marginH + xOff,
        y: frame.y + lineIdx * metrics.linePx,
        w, h: metrics.linePx,
      });
    });
  });
  return rects;
}

/** 划线笔记 -> 范围；旧版整段划线（无偏移字段）按整段还原 */
function highlightRange(note, paragraphs) {
  if (note && note.startOffset != null && note.endOffset != null) {
    return {
      startPara: note.paragraph, startOffset: note.startOffset,
      endPara: note.endParagraph != null ? note.endParagraph : note.paragraph,
      endOffset: note.endOffset,
    };
  }
  const len = String((paragraphs || [])[(note && note.paragraph) || 0] || '').length;
  return {
    startPara: (note && note.paragraph) || 0, startOffset: 0,
    endPara: (note && note.paragraph) || 0, endOffset: len,
  };
}

/** 点是否落在任一矩形内（含容差 pad） */
function hitTestRects(rects, x, y, pad = 6) {
  return (rects || []).some(r =>
    x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad);
}

module.exports = {
  HIGHLIGHT_COLORS, highlightColor, comparePos, normalizeSelection,
  rangeStart, rangeEnd, selectionText, expandSelection, wrapLines,
  pointToOffset, rangeRects, highlightRange, hitTestRects,
};
