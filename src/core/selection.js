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
  // 校准：换行容量用像素宽/字号的小数权重（与 RN 实际换行一致，而非取整字数）；
  // 行高用片段实际布局高度/行数（吸收 lineHeight 取整误差）；x 原点用片段实际 x。
  const capacity = metrics.capacity || metrics.charsPerLine;
  const lines = wrapLines(item.text, capacity);
  const actualLinePx = frame.h > 0 ? frame.h / lines.length : metrics.linePx;
  const relY = y - frame.y;
  let lineIdx = Math.floor(relY / actualLinePx);
  // 行中心吸附：手指在行下半部偏下时不提前跳到下一行（拖动不跳字）
  if (lineIdx >= 0 && lineIdx < lines.length - 1 &&
      relY - lineIdx * actualLinePx > actualLinePx * 0.85) lineIdx += 1;
  lineIdx = Math.min(lines.length - 1, Math.max(0, lineIdx));
  const line = lines[lineIdx];
  const originX = frame.x != null ? frame.x : metrics.marginH;
  const targetWeight = Math.max(0, (x - originX) / metrics.fontSize);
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
    const capacity = metrics.capacity || metrics.charsPerLine;
    const lines = wrapLines(item.text, capacity);
    const actualLinePx = frame.h > 0 ? frame.h / lines.length : metrics.linePx;
    const originX = frame.x != null ? frame.x : metrics.marginH;
    lines.forEach((line, lineIdx) => {
      const segA = Math.max(a - item.start, line.start);
      const segB = Math.min(b - item.start, line.end);
      if (segB <= segA) return;
      const xOff = textWidth(item.text.slice(line.start, segA)) * metrics.fontSize;
      const w = Math.max(2, textWidth(item.text.slice(segA, segB)) * metrics.fontSize);
      rects.push({
        x: originX + xOff,
        y: frame.y + lineIdx * actualLinePx,
        w, h: actualLinePx,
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

/** 微信读书式选区菜单定位：优先选区上方，空间不足移下方；返回菜单左上角与箭头 x */
function menuPosition(rects, screenW, screenH, menuW, menuH) {
  if (!rects || !rects.length) return { left: 12, top: 80, placement: 'below', arrowX: menuW / 2 };
  const top = Math.min(...rects.map(r => r.y));
  const bottom = Math.max(...rects.map(r => r.y + r.h));
  const centerX = rects[0].x + rects[0].w / 2;
  const left = Math.min(Math.max(8, centerX - menuW / 2), Math.max(8, screenW - menuW - 8));
  const arrowX = Math.min(Math.max(16, centerX - left), menuW - 16);
  if (top - menuH - 14 >= 44) return { left, top: top - menuH - 14, placement: 'above', arrowX };
  return { left, top: Math.min(bottom + 14, screenH - menuH - 24), placement: 'below', arrowX };
}

/**
 * 页面坐标 -> 阅读容器坐标。手势 x0/moveX 是屏幕页面坐标，
 * frames 是容器内布局坐标，容器不在屏幕原点时（状态栏/安全区）必须先减原点，
 * 否则长按落点整体偏移数行（乱跳不精准根因之一）。
 */
function toLocalPoint(pageX, pageY, origin) {
  const o = origin || { x: 0, y: 0 };
  return { x: pageX - (o.x || 0), y: pageY - (o.y || 0) };
}

/**
 * 手柄拖动目标点：以按下时手柄锚定的文字点为基准 + 手指位移。
 * 旧版直接用手指绝对坐标，手柄圆点在文字上方/下方约 26pt，
 * 一拖就跳一行；增量法保证拖多少走多少。
 */
function handleDragPoint(base, dx, dy) {
  return { x: base.x + dx, y: base.y + dy };
}

module.exports = {
  menuPosition, toLocalPoint, handleDragPoint,
  HIGHLIGHT_COLORS, highlightColor, comparePos, normalizeSelection,
  rangeStart, rangeEnd, selectionText, expandSelection, wrapLines,
  pointToOffset, rangeRects, highlightRange, hitTestRects,
};
