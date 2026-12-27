'use strict';
/* v0.3.5 单测：翻页状态机（一次手势翻一页）/ 微信读书式版式留白 / 颜色自定义 */
const assert = require('assert');
const {
  paginateChapter, pageOfParagraph, firstParaOfPage, pageContainsParagraph,
  resolvePageSync, turnTarget, classifyPageGesture,
  READER_LAYOUT, pageCapacity, migrateReaderLayout, paraLines,
} = require('../src/core/pagination');
const {
  BG_PRESETS, TEXT_PRESETS, normalizeHex, isValidHex, contrastRatio, applyCustomColors,
} = require('../src/core/colors');

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };

// ---------- 翻页状态机：长段落跨页，页以续段开头（旧 bug 场景） ----------
const longParas = Array.from({ length: 12 }, (_, i) =>
  ('第' + i + '段：' + '山重水复疑无路，柳暗花明又一村。'.repeat(30)));
const { linesPerPage, firstPageLines } = pageCapacity(896, 19, 1.75);
const pages = paginateChapter(longParas, {
  charsPerLine: 19, linesPerPage, firstPageLines, paraGapLines: 14 / (19 * 1.75),
});
ok(pages.length >= 4, '长段落产生多页: ' + pages.length);
ok(pages.some(pg => pg.items.length && !pg.items[0].first), '存在以跨页续段开头的页（旧 bug 触发条件）');

// 模拟 ReaderScreen：turnPage 设页码+跳段落，随后位置同步 effect 跑 resolvePageSync
function simulateTurn(state, dir) {
  const target = turnTarget(state.page, dir, pages.length);
  assert.strictEqual(target.kind, 'page');
  const next = { page: target.page, paragraph: firstParaOfPage(pages, target.page) };
  next.page = resolvePageSync(pages, next.paragraph, next.page, { force: false });
  return next;
}
let state = { page: 0, paragraph: firstParaOfPage(pages, 0) };
for (let i = 1; i < pages.length; i++) {
  state = simulateTurn(state, 1);
  ok(state.page === i, '一次手势翻到第 ' + (i + 1) + ' 页（实际 ' + (state.page + 1) + '），不需翻两次');
}
for (let i = pages.length - 2; i >= 0; i--) {
  state = simulateTurn(state, -1);
  ok(state.page === i, '一次手势翻回第 ' + (i + 1) + ' 页（实际 ' + (state.page + 1) + '）');
}
// 旧逻辑对照：pageOfParagraph 对续段会拉回上一页（证明根因）
const contPage = pages.findIndex(pg => pg.items.length && !pg.items[0].first);
ok(pageOfParagraph(pages, firstParaOfPage(pages, contPage)) < contPage,
  '旧同步按段落开头找页确实会拉回上一页');
ok(resolvePageSync(pages, firstParaOfPage(pages, contPage), contPage) === contPage,
  '新同步：当前页含续段则页码不动');

// 外部跳转（目录/搜索/书签）：段落不在当前页 -> 跳到段落开头页
const farPara = longParas.length - 1;
ok(resolvePageSync(pages, farPara, 0) === pageOfParagraph(pages, farPara), '外部跳转到远段落正确跳页');
// 朗读推进：下一段开头在下一页 -> 自动跟随
const nextParaPage = pages.findIndex((pg, i) => i > 0 && pg.items.some(it => it.first));
if (nextParaPage > 0) {
  const para = pages[nextParaPage].items.find(it => it.first).para;
  ok(!pageContainsParagraph(pages, nextParaPage - 1, para) ||
     resolvePageSync(pages, para, nextParaPage - 1) === nextParaPage - 1,
     '朗读推进不回拉页码');
}
// 切章强制同步：即使当前页含同号段落也按新章位置同步
ok(resolvePageSync(pages, 0, 3, { force: true }) === 0, '切章 force 同步到段落所在页');
// 跨章目标
ok(turnTarget(pages.length - 1, 1, pages.length).kind === 'nextChapter', '末页再翻=下一章');
ok(turnTarget(0, -1, pages.length).kind === 'prevChapter', '首页回翻=上一章');

// ---------- 手势分类：点按/滑动都一次翻一页 ----------
ok(classifyPageGesture({ dx: -80, dy: 5, vx: -0.2, x0: 200, width: 414 }) === 'next', '左滑翻下一页');
ok(classifyPageGesture({ dx: 80, dy: 5, vx: 0.2, x0: 200, width: 414 }) === 'prev', '右滑翻上一页');
ok(classifyPageGesture({ dx: -20, dy: 2, vx: -0.8, x0: 200, width: 414 }) === 'next', '快速甩动翻页');
ok(classifyPageGesture({ dx: 2, dy: 1, vx: 0, x0: 380, width: 414 }) === 'next', '点按右侧翻下一页');
ok(classifyPageGesture({ dx: 2, dy: 1, vx: 0, x0: 30, width: 414 }) === 'prev', '点按左侧翻上一页');
ok(classifyPageGesture({ dx: 2, dy: 1, vx: 0, x0: 207, width: 414 }) === 'bars', '点按中央呼出工具栏');
ok(classifyPageGesture({ dx: 2, dy: 1, vx: 0, x0: 380, width: 414, wasLong: true }) === null, '长按不翻页');
ok(classifyPageGesture({ dx: 5, dy: 90, vx: 0, x0: 380, width: 414 }) === null, '竖向滑动不翻页');

// ---------- 微信读书式版式：各字号/行距页底留白 <= 1.5 行 ----------
ok(READER_LAYOUT.marginH >= 20 && READER_LAYOUT.marginH <= 24, '左右边距 20-24pt');
// 顶部页眉（章节/书名小字）状态栏下 8pt 起，正文紧随页眉下 8pt，不挤占过多
ok(READER_LAYOUT.headerTop - 44 === 8, '页眉在状态栏下 8pt');
ok(READER_LAYOUT.topPad === READER_LAYOUT.headerTop + READER_LAYOUT.headerHeight + 8,
  '正文在页眉下 8pt 开始');
ok(READER_LAYOUT.topPad + READER_LAYOUT.bottomReserve <= 114,
  '上下预留合计克制（页眉+极简页脚），正文高度充足');
ok(READER_LAYOUT.defaultLineHeight >= 1.6 && READER_LAYOUT.defaultLineHeight <= 1.8, '默认行距 1.6-1.8');
const mixedParas = Array.from({ length: 80 }, (_, i) =>
  ('这是第' + i + '段的测试文字，用来验证分页填充程度是否足够饱满，避免页底出现大片空白。').repeat(2 + (i % 3)));
for (const fontSize of [14, 16, 19, 21, 24, 28]) {
  for (const lineHeight of [1.6, 1.75, 1.9]) {
    const cap = pageCapacity(896, fontSize, lineHeight); // iPhone 11: 414x896
    const cpl = Math.floor((414 - READER_LAYOUT.marginH * 2) / fontSize);
    const gapLines = READER_LAYOUT.defaultParaSpacing / (fontSize * lineHeight);
    const pgs = paginateChapter(mixedParas, {
      charsPerLine: cpl, linesPerPage: cap.linesPerPage,
      firstPageLines: cap.firstPageLines, paraGapLines: gapLines,
    });
    pgs.slice(0, -1).forEach((pg, idx) => {
      let used = 0;
      pg.items.forEach((it, i) => {
        if (it.first && i > 0) used += gapLines;
        used += paraLines(it.text, cpl);
      });
      const capacity = idx === 0 ? cap.firstPageLines : cap.linesPerPage;
      ok(capacity - used <= 1.51,
        '字号' + fontSize + '/行距' + lineHeight + ' 第' + (idx + 1) + '页留白 ' +
        (capacity - used).toFixed(2) + ' 行 <=1.5');
      ok(used <= capacity + 0.01, '字号' + fontSize + ' 第' + (idx + 1) + '页不溢出容量');
    });
  }
}

// 版式迁移：旧默认调整、用户改过的不动、幂等
const migrated = migrateReaderLayout({ lineHeight: 1.9, marginH: 24, paraSpacing: 16 });
ok(migrated.lineHeight === 1.75 && migrated.marginH === 22 && migrated.paraSpacing === 14,
  '旧默认迁移为微信读书式版式');
const custom = migrateReaderLayout({ lineHeight: 2.2, marginH: 36, paraSpacing: 26 });
ok(custom.lineHeight === 2.2 && custom.marginH === 36 && custom.paraSpacing === 26,
  '用户自定义版式不被迁移覆盖');
ok(migrateReaderLayout({ ...migrated, lineHeight: 1.9 }).lineHeight === 1.9,
  '迁移后用户再选宽松行距不被重复迁移');

// ---------- 颜色自定义 ----------
ok(normalizeHex('#f7f3ea') === '#F7F3EA', '小写 hex 规范化');
ok(normalizeHex('F7F3EA') === '#F7F3EA', '无 # 前缀可识别');
ok(normalizeHex('#abc') === '#AABBCC', '三位 hex 展开');
ok(normalizeHex('') === '' && normalizeHex(null) === '', '空=跟随主题');
ok(normalizeHex('#GGGGGG') === null && normalizeHex('红色') === null && normalizeHex('#12345') === null,
  '非法颜色返回 null');
ok(isValidHex('#26221C') && !isValidHex('xyz'), 'isValidHex');
ok(contrastRatio('#000000', '#FFFFFF') > 20, '黑白对比度最高');
ok(contrastRatio('#F7F3EA', '#F7F3EA') === 1, '同色对比度=1');
ok(contrastRatio('#26221C', '#F7F3EA') > 7, '墨黑/米白对比度充足');
ok(BG_PRESETS.length >= 10 && TEXT_PRESETS.length >= 8, '背景/文字色板数量充足');
ok(BG_PRESETS[0].key === '' && TEXT_PRESETS[0].key === '', '色板含跟随主题选项');
// 自定义覆盖主题（含夜间），清空跟随主题，非法值忽略
const night = { key: 'night', bg: '#14181A', bar: '#1E2427', text: '#C9CFD1' };
const overridden = applyCustomColors(night, { bgCustom: '#F3E9D2', textCustom: '#26221C' });
ok(overridden.bg === '#F3E9D2' && overridden.bar === '#F3E9D2' && overridden.text === '#26221C',
  '自定义色覆盖夜间主题背景与文字');
const followed = applyCustomColors(night, { bgCustom: '', textCustom: '' });
ok(followed.bg === night.bg && followed.text === night.text, '清空自定义跟随主题');
const ignored = applyCustomColors(night, { bgCustom: 'not-a-color', textCustom: '#12' });
ok(ignored.bg === night.bg && ignored.text === night.text, '非法自定义色被忽略不崩溃');

console.log('v035.test.js 全部通过（' + n + ' 项断言）');

// ---------- 文字选区与划线偏移（微信读书式） ----------
const {
  HIGHLIGHT_COLORS, highlightColor, normalizeSelection, selectionText, expandSelection,
  wrapLines, pointToOffset, rangeRects, highlightRange, hitTestRects,
} = require('../src/core/selection');
const selParas = [
  '山重水复疑无路，柳暗花明又一村。箫鼓追随春社近，衣冠简朴古风存。',
  '从今若许闲乘月，拄杖无时夜叩门。这是一个跨段落的测试段落，用来验证选区跨段。',
  '第三段文字，继续验证划线还原位置准确，不因分页变化错位。',
];
const selMetrics = { fontSize: 19, linePx: 19 * 1.75, charsPerLine: 19, marginH: 22 };
// 构造一页片段+frames（模拟渲染布局）
const selPages = paginateChapter(selParas, {
  charsPerLine: 19, linesPerPage: 20, firstPageLines: 20, paraGapLines: 14 / selMetrics.linePx,
});
const selItems = selPages[0].items;
let fy = READER_LAYOUT.topPad;
const selFrames = selItems.map(it => {
  const h = wrapLines(it.text, 19).length * selMetrics.linePx;
  const f = { x: 22, y: fy, w: 370, h };
  fy += h + (it.last ? 14 : 0);
  return f;
});
// 点 -> 偏移 -> 矩形 -> 矩形内点 往返一致
for (const [para, offset] of [[0, 0], [0, 8], [0, 15], [1, 3], [1, 20], [2, 10]]) {
  const range = { startPara: para, startOffset: offset, endPara: para, endOffset: offset + 4 };
  const rects = rangeRects(selItems, selFrames, selMetrics, range);
  ok(rects.length >= 1, '偏移 ' + para + ':' + offset + ' 生成高亮矩形');
  const r = rects[0];
  const back = pointToOffset(selItems, selFrames, selMetrics, r.x + 2, r.y + r.h / 2);
  ok(back.para === para && Math.abs(back.offset - offset) <= 1,
    '点->偏移往返 ' + para + ':' + offset + ' -> ' + back.para + ':' + back.offset);
  ok(hitTestRects(rects, r.x + r.w / 2, r.y + r.h / 2), '矩形命中测试');
  ok(!hitTestRects(rects, r.x + r.w / 2, r.y - 40), '矩形外不命中');
}
// 跨段选区文字与规范化（反向拖动）
const cross = normalizeSelection({ para: 2, offset: 5 }, { para: 0, offset: 8 });
ok(cross.startPara === 0 && cross.endPara === 2, '反向拖动规范化起止');
ok(selectionText(selParas, cross).includes('\n'), '跨段选区文字含换行');
ok(selectionText(selParas, { startPara: 0, startOffset: 8, endPara: 0, endOffset: 15 }) === '柳暗花明又一村',
  '选区文字精确截取');
// 长按初始选区扩展到标点
const expanded = expandSelection(selParas, { para: 0, offset: 10 });
ok(selectionText(selParas, expanded) === '柳暗花明又一村', '长按按分句扩展选区: ' + selectionText(selParas, expanded));
// 划线还原：偏移定位与分页无关，改字号重分页后矩形仍对应同一文字
const note = { kind: 'highlight', chapter: 0, paragraph: 0, startOffset: 8,
  endParagraph: 1, endOffset: 6, color: 'blue', excerpt: 'x' };
const noteRange = highlightRange(note, selParas);
ok(selectionText(selParas, noteRange).startsWith('柳暗花明'), '划线偏移还原文字正确');
for (const fs2 of [16, 24]) {
  const m2 = { fontSize: fs2, linePx: fs2 * 1.75, charsPerLine: Math.floor(370 / fs2), marginH: 22 };
  const pgs2 = paginateChapter(selParas, { charsPerLine: m2.charsPerLine, linesPerPage: 20,
    firstPageLines: 20, paraGapLines: 14 / m2.linePx });
  const items2 = pgs2[0].items;
  let y2 = READER_LAYOUT.topPad;
  const frames2 = items2.map(it => {
    const h = wrapLines(it.text, m2.charsPerLine).length * m2.linePx;
    const f = { x: 22, y: y2, w: 370, h }; y2 += h + (it.last ? 14 : 0); return f;
  });
  const rects2 = rangeRects(items2, frames2, m2, noteRange);
  ok(rects2.length >= 2, '字号' + fs2 + ' 重分页后跨段划线矩形完整');
  const back2 = pointToOffset(items2, frames2, m2, rects2[0].x + 2, rects2[0].y + rects2[0].h / 2);
  ok(back2.para === 0 && Math.abs(back2.offset - 8) <= 1, '字号' + fs2 + ' 还原偏移不漂移');
}
// 旧版整段划线兼容 + 多色
const legacy = highlightRange({ kind: 'highlight', paragraph: 2 }, selParas);
ok(legacy.startOffset === 0 && legacy.endOffset === selParas[2].length, '旧整段划线按整段还原');
ok(HIGHLIGHT_COLORS.length >= 5 && highlightColor('blue').dot !== highlightColor('gold').dot,
  '划线多色可选');
ok(highlightColor(undefined).key === 'gold', '旧划线无颜色默认金色');
console.log('v035 选区部分通过，累计 ' + n + ' 项断言');
