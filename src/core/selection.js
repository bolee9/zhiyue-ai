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
  range = snapSelection(paragraphs, range); // 复制源于选区索引且不切字形簇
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
  let start = snapToClusterBoundary(text, Math.min(pos.offset, text.length), -1);
  let end = snapToClusterBoundary(text, Math.min(pos.offset, text.length), 1);
  const anchor = start;
  while (start > 0 && anchor - start < 40) {
    const prev = snapToClusterBoundary(text, start - 1, -1);
    if (punct.includes(text[prev])) break;
    start = prev;
  }
  while (end < text.length && end - anchor < 40 && !punct.includes(text[end])) {
    end = snapToClusterBoundary(text, end + 1, 1);
  }
  if (end === start) end = snapToClusterBoundary(text, start + 1, 1);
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

/**
 * 精细字形宽度（相对字号 em）。旧模型 CJK=1/其余=0.5 太粗：
 * 拉丁字母比例宽差异大（i≈0.28em、m≈0.86em）、数字≈0.56em、空格≈0.28em，
 * 混排时 x 映射逐字漂移。配合真实行宽校准（见 pointToOffsetLayout）误差压到 0 字。
 */
const GLYPH_W = {
  i: 0.28, l: 0.28, j: 0.30, f: 0.33, t: 0.36, r: 0.39, I: 0.33,
  m: 0.86, w: 0.80, M: 0.88, W: 0.96, ' ': 0.28,
  '.': 0.30, ',': 0.30, ':': 0.32, ';': 0.32, '!': 0.34, '?': 0.52,
  "'": 0.26, '"': 0.38, '(': 0.36, ')': 0.36, '-': 0.36, '/': 0.34,
  '·': 0.30, '—': 1.0, '…': 1.0,
};
function glyphWidth(ch) {
  if (!ch) return 0;
  if (GLYPH_W[ch] != null) return GLYPH_W[ch];
  const code = ch.charCodeAt(0);
  if (code >= 0x30 && code <= 0x39) return 0.56; // 数字
  if (code >= 0x41 && code <= 0x5a) return 0.68; // 大写拉丁
  if (code >= 0x61 && code <= 0x7a) return 0.52; // 小写拉丁
  if (code >= 0x1100) return 1; // CJK/全角标点/假名/谚文
  return 0.5;
}
function glyphTextWidth(text) {
  let w = 0;
  for (const ch of String(text || '')) w += glyphWidth(ch);
  return w;
}

/**
 * onTextLayout 原生行 -> 带偏移的行 [{text,start,end,x,y,w,h}]（相对片段文本）。
 * 原生 lines[i].text 是真实换行结果（iOS/Android 可能带行尾空格），
 * 顺序在原文中定位每行起点；找不到时按游标+行长兜底。
 */
function normalizeLayoutLines(rawLines, itemText) {
  const text = String(itemText || '');
  const out = [];
  let cursor = 0;
  for (const raw of rawLines || []) {
    let lineText = String(raw.text || '');
    // 去行尾空白（原生常把换行点空格算进本行），偏移以原文为准
    const trimmed = lineText.replace(/[ \t\r\n]+$/, '');
    let start = text.indexOf(trimmed, cursor);
    // 匹配位置与游标之间只能隔空白，否则是重复短语误匹配（旧版错位根因之一）
    if (start > cursor && !/^[ \t\r\n]*$/.test(text.slice(cursor, start))) start = -1;
    if (start < 0 || !trimmed) { start = cursor; lineText = trimmed; }
    else lineText = trimmed;
    const end = Math.min(text.length, start + lineText.length);
    out.push({
      text: text.slice(start, end), start, end,
      x: raw.x || 0, y: raw.y || 0,
      w: raw.width || 0, h: raw.height || 0,
    });
    cursor = end;
    while (cursor < text.length && text[cursor] === ' ') cursor++; // 跳过行首被吞空格
  }
  return out;
}

/** 行内 x（相对行左）-> 行内字符下标：估算宽按真实行宽等比校准后取最近字界 */
function columnInLine(line, relX, fontSize) {
  const est = glyphTextWidth(line.text) * fontSize;
  const scale = est > 0 && line.w > 0 ? line.w / est : 1;
  let acc = 0;
  for (let i = 0; i < line.text.length; i++) {
    const cw = glyphWidth(line.text[i]) * fontSize * scale;
    if (relX < acc + cw / 2) return i;
    acc += cw;
  }
  return line.text.length;
}

/** 行内字符下标 -> 行内 x（校准后） */
function xInLine(line, col, fontSize) {
  const est = glyphTextWidth(line.text) * fontSize;
  const scale = est > 0 && line.w > 0 ? line.w / est : 1;
  return glyphTextWidth(line.text.slice(0, col)) * fontSize * scale;
}

/**
 * 真实行布局版 pointToOffset：layouts 与 items 平行（normalizeLayoutLines 结果或 null）。
 * 有真实行时：按行 y/h 定行（不再估算换行）、按真实行宽校准定列——落点误差 0 字级。
 * 无布局时回退估算版。
 */
function pointToOffsetLayout(items, frames, layouts, metrics, x, y) {
  if (!layouts || !layouts.some(l => l && l.length)) {
    return pointToOffset(items, frames, metrics, x, y);
  }
  let idx = items.findIndex((_, i) => frames[i] && y >= frames[i].y && y <= frames[i].y + frames[i].h);
  if (idx < 0) {
    let best = Infinity;
    items.forEach((_, i) => {
      if (!frames[i]) return;
      const d = y < frames[i].y ? frames[i].y - y : y - (frames[i].y + frames[i].h);
      if (d < best) { best = d; idx = i; }
    });
    if (idx < 0) idx = 0;
  }
  const item = items[idx];
  const frame = frames[idx] || { x: metrics.marginH, y: 0, h: metrics.linePx };
  const lines = layouts[idx];
  if (!lines || !lines.length) return pointToOffset(items, frames, metrics, x, y);
  const relY = y - frame.y;
  let line = lines[lines.length - 1];
  for (const l of lines) {
    if (relY < l.y + l.h) { line = l; break; }
  }
  const col = columnInLine(line, x - frame.x - line.x, metrics.fontSize);
  return { para: item.para, offset: item.start + line.start + col };
}

/** 真实行布局版 rangeRects：高亮矩形与真实行对齐，不再漂移 */
function rangeRectsLayout(items, frames, layouts, metrics, range) {
  if (!layouts || !layouts.some(l => l && l.length)) {
    return rangeRects(items, frames, metrics, range);
  }
  const rects = [];
  (items || []).forEach((item, i) => {
    const frame = frames[i];
    const lines = layouts[i];
    if (!frame || !lines || !lines.length) return;
    if (item.para < range.startPara || item.para > range.endPara) return;
    const from = item.para === range.startPara ? range.startOffset : 0;
    const to = item.para === range.endPara ? range.endOffset : Infinity;
    const a = Math.max(item.start, from) - item.start;
    const b = Math.min(item.end, to) - item.start;
    if (b <= a) return;
    for (const line of lines) {
      const segA = Math.max(a, line.start);
      const segB = Math.min(b, line.end);
      if (segB <= segA) continue;
      const x1 = xInLine(line, segA - line.start, metrics.fontSize);
      const x2 = xInLine(line, segB - line.start, metrics.fontSize);
      rects.push({
        x: frame.x + line.x + x1,
        y: frame.y + line.y,
        w: Math.max(2, x2 - x1),
        h: line.h || metrics.linePx,
      });
    }
  });
  return rects;
}


/* ================= v0.4.8 选区重构：字形片段真实布局帧引擎 =================
 * 故障根因（旧机制）：RN onTextLayout 只给行矩形、不给逐字形坐标，
 * 行内列位置只能用字宽模型估算（columnInLine 等比校准），中英/标点/数字
 * 混排时估算宽与真实字形宽逐字漂移，长按落点、手柄拖动、高亮矩形三者
 * 都不准，且三者用同一估算互相「自洽」掩盖了与视觉的偏差。
 * 新机制：正文按字形簇（grapheme cluster）拆成片段逐个渲染，
 * 每片段 onLayout 记录真实矩形；落点/拖动/高亮全部查真实帧，
 * 选区偏移恒为簇边界（不切开代理对/组合字符/Emoji 序列），
 * 视觉高亮、内部选区、剪贴板文本三者逐字一致。
 */

const COMBINING_RE = /[\u0300-\u036f\u0483-\u0489\u0591-\u05bd\u064b-\u065f\u0670\u20d0-\u20f0\ufe00-\ufe0f\ufe20-\ufe2f]/;
const SKIN_TONE_RE = /[\u{1f3fb}-\u{1f3ff}]/u;
const REGIONAL_RE = /[\u{1f1e6}-\u{1f1ff}]/u;

/** 文本拆字形簇：[{text,start,end}]，start/end 为 UTF-16 偏移且恒在簇边界 */
const segmentCache = new Map(); // v0.6.2 分段结果缓存：翻页/重渲染零重复切割
function segmentText(text) {
  const s = String(text || '');
  const cached = segmentCache.get(s);
  if (cached) return cached;
  const segs = [];
  let i = 0;
  while (i < s.length) {
    const cp = s.codePointAt(i);
    let j = i + (cp > 0xffff ? 2 : 1);
    // 国旗：两个区域指示符成一簇
    if (REGIONAL_RE.test(s.slice(i, j))) {
      const cp2 = s.codePointAt(j);
      if (cp2 != null && REGIONAL_RE.test(String.fromCodePoint(cp2))) {
        j += cp2 > 0xffff ? 2 : 1;
      }
    }
    // 吸收组合标记/变体选择符/肤色/键帽，以及 ZWJ 连接的后续簇
    for (;;) {
      if (j >= s.length) break;
      const ncp = s.codePointAt(j);
      const nch = String.fromCodePoint(ncp);
      const nlen = ncp > 0xffff ? 2 : 1;
      if (COMBINING_RE.test(nch) || SKIN_TONE_RE.test(nch) || nch === '\u20e3') {
        j += nlen; continue;
      }
      if (nch === '\u200d' && j + nlen < s.length) { // ZWJ：连同下一个字形一起
        const acp = s.codePointAt(j + nlen);
        j += nlen + (acp > 0xffff ? 2 : 1);
        continue;
      }
      break;
    }
    segs.push({ text: s.slice(i, j), start: i, end: j });
    i = j;
  }
  if (segmentCache.size > 600) segmentCache.clear();
  segmentCache.set(s, segs);
  return segs;
}

/** 偏移吸附到簇边界：dir<0 向前（簇首），dir>0 向后（簇尾） */
function snapToClusterBoundary(text, offset, dir) {
  const s = String(text || '');
  const off = Math.max(0, Math.min(s.length, Math.floor(offset) || 0));
  if (off === 0 || off === s.length) return off;
  for (const seg of segmentText(s)) {
    if (off > seg.start && off < seg.end) return dir > 0 ? seg.end : seg.start;
    if (seg.start >= off) break;
  }
  return off;
}

/** 选区两端吸附簇边界（start 向前、end 向后，绝不切开字形簇） */
function snapSelection(paragraphs, range) {
  if (!range) return range;
  const sp = String((paragraphs || [])[range.startPara] || '');
  const ep = String((paragraphs || [])[range.endPara] || '');
  return {
    ...range,
    startOffset: snapToClusterBoundary(sp, range.startOffset, -1),
    endOffset: snapToClusterBoundary(ep, range.endOffset, 1),
  };
}

/**
 * 片段帧索引：segments = [{para,start,end,rect:{x,y,w,h}}]（阅读顺序）。
 * 按行分组（y 中心接近视为同行），落点查找 O(行数+行内片段数)，
 * 快速拖手柄不卡顿。坐标系由调用方统一（页面坐标或内容坐标）。
 */
function buildSegmentIndex(segments) {
  const lines = [];
  for (const seg of segments || []) {
    if (!seg || !seg.rect) continue;
    const cy = seg.rect.y + seg.rect.h / 2;
    let line = lines[lines.length - 1];
    if (!line || Math.abs(cy - line.cy) > Math.max(4, seg.rect.h / 2)) {
      line = { y: seg.rect.y, h: seg.rect.h, cy, segments: [] };
      lines.push(line);
    }
    line.segments.push(seg);
    line.y = Math.min(line.y, seg.rect.y);
    line.h = Math.max(line.h, seg.rect.y + seg.rect.h - line.y);
  }
  return { lines, segments: segments || [] };
}

/**
 * 点 -> {para, offset}（真实帧命中，偏移恒为簇边界）。
 * 落在片段内：左半取簇首、右半取簇尾；落在行间/段间空白：取最近行最近边界；
 * 行首之前取行首、行尾之后取行尾。无估算、无写死偏移。
 */
function pointToSegmentOffset(index, x, y) {
  const lines = (index && index.lines) || [];
  if (!lines.length) return null;
  let line = lines[0];
  let bestD = Infinity;
  for (const l of lines) {
    const d = y < l.y ? l.y - y : y > l.y + l.h ? y - (l.y + l.h) : 0;
    if (d < bestD) { bestD = d; line = l; if (d === 0) break; }
  }
  const segs = line.segments;
  for (const seg of segs) {
    const { x: sx, w } = seg.rect;
    if (x < sx + w / 2) return { para: seg.para, offset: seg.start };
    if (x < sx + w) return { para: seg.para, offset: seg.end };
  }
  const last = segs[segs.length - 1];
  return { para: last.para, offset: last.end };
}

/** 选区范围 -> 高亮矩形（真实帧并集，同行相邻片段合并） */
function rangeRectsFromSegments(index, range) {
  const rects = [];
  if (!index || !range) return rects;
  for (const line of index.lines) {
    let cur = null;
    for (const seg of line.segments) {
      const inRange = seg.para >= range.startPara && seg.para <= range.endPara &&
        (seg.para > range.startPara || seg.end > range.startOffset) &&
        (seg.para < range.endPara || seg.start < range.endOffset);
      if (!inRange) { cur = null; continue; }
      if (cur && Math.abs(seg.rect.x - (cur.x + cur.w)) < 2) {
        cur.w = seg.rect.x + seg.rect.w - cur.x;
        cur.h = Math.max(cur.h, seg.rect.h);
      } else {
        cur = { x: seg.rect.x, y: seg.rect.y, w: seg.rect.w, h: seg.rect.h };
        rects.push(cur);
      }
    }
  }
  return rects;
}

module.exports = {
  menuPosition, toLocalPoint, handleDragPoint,
  glyphWidth, glyphTextWidth, normalizeLayoutLines,
  pointToOffsetLayout, rangeRectsLayout,
  HIGHLIGHT_COLORS, highlightColor, comparePos, normalizeSelection,
  rangeStart, rangeEnd, selectionText, expandSelection, wrapLines,
  pointToOffset, rangeRects, highlightRange, hitTestRects,
  segmentText, snapToClusterBoundary, snapSelection,
  buildSegmentIndex, pointToSegmentOffset, rangeRectsFromSegments,
};
