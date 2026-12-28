'use strict';
/** v0.4.7：真实行布局选区精度（模拟 onTextLayout 数据，落点误差须为 0 字） */
const assert = require('assert');
const {
  glyphWidth, glyphTextWidth, normalizeLayoutLines,
  pointToOffsetLayout, rangeRectsLayout, expandSelection,
} = require('../src/core/selection');

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };

// 模拟原生排版：按真实字形宽换行（行宽上限），产出 onTextLayout 式 lines
function nativeLayout(text, fontSize, maxW, linePx) {
  const lines = [];
  let start = 0, w = 0, y = 0;
  for (let i = 0; i < text.length; i++) {
    const cw = glyphWidth(text[i]) * fontSize;
    if (w + cw > maxW && i > start) {
      lines.push({ text: text.slice(start, i), x: 0, y, width: w, height: linePx });
      start = i; w = 0; y += linePx;
    }
    w += glyphWidth(text[i]) * fontSize;
  }
  lines.push({ text: text.slice(start), x: 0, y, width: w, height: linePx });
  return lines;
}

const fontSize = 19, linePx = 33, marginH = 22, topPad = 56;
const metrics = { fontSize, linePx, charsPerLine: 17, capacity: 17.4, marginH };
const para = '服务质量靠每次现场表现，AI时代的iPhone与Windows系统在2026年' +
  '完成了第3次迭代。“理解付费”是对劳动和价值的回报，mmmmm与iiiii宽度完全不同，' +
  '价格是¥1,299.50元，占比38.5%！真的吗？是的；继续读下去吧。';
const item = { para: 5, text: para, start: 0, end: para.length, first: true, last: true };
const raw = nativeLayout(para, fontSize, 331, linePx);
const lines = normalizeLayoutLines(raw, para);
ok(lines.map(l => l.text).join('') === para, '行文本拼回原文');
ok(lines.every((l, i) => i === 0 || l.start === lines[i - 1].end), '行偏移连续');
const frame = { x: marginH, y: topPad, w: 331, h: lines.length * linePx };

// 每个字符中心点 -> 必须精确命中该字前边界或该字（误差 0 字：offset ∈ {i, i+1} 且中心偏左命中 i）
let exact = 0, total = 0;
for (const line of lines) {
  let acc = 0;
  for (let i = 0; i < line.text.length; i++) {
    const cw = glyphWidth(line.text[i]) * fontSize;
    const cx = frame.x + acc + cw * 0.25; // 字左四分之一处
    const cy = frame.y + line.y + line.h / 2;
    const pos = pointToOffsetLayout([item], [frame], [lines], metrics, cx, cy);
    total++;
    if (pos.para === 5 && pos.offset === line.start + i) exact++;
    acc += cw;
  }
}
ok(exact === total, `落点逐字精确 ${exact}/${total}`);

// 行尾空格（原生常见）不影响偏移
const rawSp = raw.map((l, i) => i < raw.length - 1 ? { ...l, text: l.text + ' ' } : l);
const linesSp = normalizeLayoutLines(rawSp, para);
ok(linesSp.map(l => l.text).join('') === para, '行尾空格被剥离且偏移不错位');

// 高亮矩形与真实行对齐：整段选区矩形数=行数，首行 x=marginH
const rects = rangeRectsLayout([item], [frame], [lines], metrics,
  { startPara: 5, startOffset: 0, endPara: 5, endOffset: para.length });
ok(rects.length === lines.length, '整段矩形数=行数');
ok(Math.abs(rects[0].x - marginH) < 0.01, '首行矩形 x 对齐边距');
ok(Math.abs(rects[0].y - topPad) < 0.01, '首行矩形 y 对齐');
ok(rects.every((r, i) => Math.abs(r.w - lines[i].w) < 1), '矩形宽=真实行宽');

// 部分选区矩形：选第 10..20 字，只出现在对应行
const part = rangeRectsLayout([item], [frame], [lines], metrics,
  { startPara: 5, startOffset: 10, endPara: 5, endOffset: 20 });
ok(part.length >= 1 && part.every(r => r.w > 0), '部分选区有矩形');

// 无布局回退估算版不崩
const fb = pointToOffsetLayout([item], [frame], [null], metrics, marginH + 10, topPad + 5);
ok(fb.para === 5 && fb.offset >= 0, '无布局回退估算');

// 长按吸附：中文按分句、英文按词边界附近扩展
const sel = expandSelection([para], { para: 0, offset: 3 });
ok(sel.startOffset === 0 && sel.endOffset <= 40, '分句吸附');

console.log(`v047 ok (${n} assertions)`);
