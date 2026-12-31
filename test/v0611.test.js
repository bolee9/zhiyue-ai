'use strict';
/** v0.6.11 完整原生阅读器：载荷构建/哨兵映射/事件规范化单测 */
const assert = require('assert');
const {
  buildNativePages, buildNativeStyle, buildNativeHighlights,
  buildNativeSelection, settledAction, nativeIndexOfPage,
  parseNativeRects, nativePos,
} = require('../src/core/nativeReader');
const { IMG_PREFIX } = require('../src/core/nativeReader');

let n = 0;
const eq = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); n++; };
const ok = (v, msg) => { assert.ok(v, msg); n++; };

const paragraphs = ['第一章', '正文第一段内容。', IMG_PREFIX + 'a.jpg', '## 小节', '正文第二段。'];
const pages = [
  { items: [
    { para: 0, text: '第一章', start: 0, end: 3, first: true, last: true },
    { para: 1, text: '正文第一段内容。', start: 0, end: 8, first: true, last: true },
    { para: 2, text: IMG_PREFIX + 'a.jpg', start: 0, end: 10, first: true, last: true },
  ] },
  { items: [
    { para: 3, text: '## 小节', start: 0, end: 5, first: true, last: true },
    { para: 4, text: '正文第二', start: 0, end: 4, first: true, last: false },
  ] },
];

// 无哨兵（首章）：页数=本章页，首标题带章名、与标题重复首段过滤
let out = buildNativePages({ pages, paragraphs, title: '第一章', imageDir: 'file:///img/' });
eq(out.length, 2, 'no sentinel page count');
eq(out[0].title, '第一章', 'first page title');
eq(out[1].title, '', 'second page no title');
ok(!out[0].items.some(it => it.para === 0), 'dup title para filtered');
const img = out[0].items.find(it => it.imageName === 'a.jpg');
ok(img && img.image === 'file:///img/a.jpg', 'image item path');
eq(out[1].items[0].heading, 2, 'heading level');
eq(out[1].items[1].last, false, 'continuation last flag');

// 双哨兵（中间章）
out = buildNativePages({
  pages, paragraphs, title: '第一章', imageDir: '',
  prev: { items: [{ para: 9, text: '上章末', start: 0, end: 3, first: true, last: true }],
    paragraphs: [], title: '上一章', pageIndex: 5 },
  next: { items: [{ para: 0, text: '下章首', start: 0, end: 3, first: true, last: true }],
    paragraphs: ['下章首'], title: '下一章', pageIndex: 0 },
});
eq(out.length, 4, 'sentinel page count');
eq(out[0].sentinel, -1, 'prev sentinel');
eq(out[0].title, '', 'prev sentinel not first page no title');
eq(out[3].sentinel, 1, 'next sentinel');
eq(out[3].title, '下一章', 'next sentinel first page title');

// 空章兜底一页
out = buildNativePages({ pages: [], paragraphs: [], title: '空' });
eq(out.length, 1, 'empty chapter one page');

// 落定映射：中间章 10 页
eq(settledAction(0, { chapter: 3, chapterCount: 9, pageCount: 10 }),
  { kind: 'prevChapter' }, 'settle prev sentinel');
eq(settledAction(11, { chapter: 3, chapterCount: 9, pageCount: 10 }),
  { kind: 'nextChapter' }, 'settle next sentinel');
eq(settledAction(1, { chapter: 3, chapterCount: 9, pageCount: 10 }),
  { kind: 'page', page: 0 }, 'settle first page');
eq(settledAction(10, { chapter: 3, chapterCount: 9, pageCount: 10 }),
  { kind: 'page', page: 9 }, 'settle last page');
eq(settledAction(0, { chapter: 0, chapterCount: 9, pageCount: 10 }),
  { kind: 'page', page: 0 }, 'first chapter no prev sentinel');
eq(settledAction(10, { chapter: 8, chapterCount: 9, pageCount: 10 }),
  { kind: 'page', page: 9 }, 'last chapter no next sentinel');
eq(settledAction(99, { chapter: 3, chapterCount: 9, pageCount: 10 }),
  { kind: 'nextChapter' }, 'settle clamp high');
eq(nativeIndexOfPage(0, 0), 0, 'index first chapter');
eq(nativeIndexOfPage(0, 3), 1, 'index with prev sentinel');
eq(nativeIndexOfPage(9, 3), 10, 'index last page');

// 划线载荷：只本章 highlight，旧数据缺 endParagraph 兼容
const hl = buildNativeHighlights([
  { id: 1, kind: 'highlight', chapter: 2, paragraph: 3, startOffset: 1,
    endParagraph: 4, endOffset: 5, color: 'green', excerpt: 'x' },
  { id: 2, kind: 'highlight', chapter: 1, paragraph: 0, color: 'gold', excerpt: 'y' },
  { id: 3, kind: 'note', chapter: 2, paragraph: 0, excerpt: 'z' },
  { id: 4, kind: 'highlight', chapter: 2, paragraph: 7, excerpt: '旧划线' },
], 2);
eq(hl.length, 2, 'highlight filter');
eq(hl[0].id, '1', 'highlight id string');
ok(hl[0].bg.includes('rgba'), 'highlight bg resolved');
eq(hl[1].endParagraph, undefined, 'no endParagraph key leak');
eq(hl[1].endPara, 7, 'legacy endPara = paragraph');
eq(hl[1].endOffset, 3, 'legacy endOffset = excerpt length');

// 选区/样式载荷
eq(buildNativeSelection(null), null, 'null selection');
eq(buildNativeSelection({ startPara: 1, startOffset: 2, endPara: 3, endOffset: 4 }),
  { startPara: 1, startOffset: 2, endPara: 3, endOffset: 4 }, 'selection payload');
const st = buildNativeStyle({
  fontSize: 19, lineHeight: 1.8, fontFamily: 'serif', fontWeight: '600',
  textColor: '#222', bgColor: '#fff', accentColor: '#173',
  marginH: 24, topPad: 76, bottomReserve: 44, paraSpacing: 14, indentPx: 38,
});
eq(st.fontWeight, 600, 'style weight number');
eq(st.indentPx, 38, 'style indent');

// 事件规范化
eq(parseNativeRects('[{"x":1,"y":2,"w":3,"h":4},{"x":0,"y":0,"w":0,"h":5}]'),
  [{ x: 1, y: 2, w: 3, h: 4 }], 'rects filter zero width');
eq(parseNativeRects('bad json'), [], 'rects bad json');
eq(parseNativeRects(null), [], 'rects null');
eq(nativePos({ para: 3.9, offset: -2 }), { para: 3, offset: 0 }, 'pos clamp');
eq(nativePos(null), null, 'pos null');

console.log(`v0611 native reader tests passed (${n} assertions)`);
