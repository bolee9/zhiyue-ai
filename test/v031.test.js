'use strict';
const assert = require('assert');
const { paginateChapter, pageOfParagraph, firstParaOfPage, paraLines } =
  require('../src/core/pagination');
const {
  wikisourceSearchUrl, normalizeWikisourceHit, cleanWikisourceText,
  buildWikisourceBook, archiveSearchUrl, normalizeArchiveDoc, PRESET_OPDS,
} = require('../src/core/sources');

/* ---- 分页映射 ---- */
const paras = Array.from({ length: 30 }, (_, i) => '第' + i + '段。' + '字'.repeat(120));
const pages = paginateChapter(paras, { charsPerLine: 18, linesPerPage: 16, firstPageLines: 13 });
assert(pages.length > 3, '应分成多页');
assert.strictEqual(firstParaOfPage(pages, 0), 0);
for (let i = 0; i < paras.length; i++) {
  const pg = pageOfParagraph(pages, i);
  assert(pages[pg].items.some(it => it.para === i && it.first), '段落' + i + '开头应在映射页');
}
// 跨页拆分不丢字
const joined = pages.flatMap(p => p.items).filter(it => it.para === 5).map(it => it.text).join('');
assert.strictEqual(joined, paras[5], '拆分拼接应还原原文');
// 每页行数不超容量（首页 13，其余 16，含段间距估算）
pages.forEach((p, idx) => {
  const cap = idx === 0 ? 13 : 16;
  let lines = 0;
  p.items.forEach((it, j) => { lines += paraLines(it.text, 18) + (it.first && j ? 0.45 : 0); });
  assert(lines <= cap + 0.01, '第' + idx + '页行数 ' + lines + ' 超容量 ' + cap);
});
// 空章节
assert.strictEqual(paginateChapter([], { charsPerLine: 18, linesPerPage: 16 }).length, 1);
// 字号变大（每行字数变少）页数变多，当前段落仍可定位
const pagesBig = paginateChapter(paras, { charsPerLine: 12, linesPerPage: 12 });
assert(pagesBig.length > pages.length);
assert(pagesBig[pageOfParagraph(pagesBig, 20)].items.some(it => it.para === 20 && it.first));

/* ---- 维基文库 ---- */
assert(wikisourceSearchUrl('紅樓夢').includes('zh.wikisource.org'));
assert(wikisourceSearchUrl('紅樓夢').includes(encodeURIComponent('紅樓夢')));
const hit = normalizeWikisourceHit({ title: '紅樓夢', snippet: '曹雪芹<span class="searchmatch">著</span>' });
assert.strictEqual(hit.source, 'wikisource');
assert.strictEqual(hit.summary, '曹雪芹著');
assert.strictEqual(hit.downloadable, true);
assert.strictEqual(cleanWikisourceText('回目录　下一回\n正文第一行\n\n\n\n正文第二行'),
  '正文第一行\n\n正文第二行');
const book = buildWikisourceBook('紅樓夢',
  ['紅樓夢/第001回', '紅樓夢/第002回'],
  { '紅樓夢/第001回': '回目录\n' + '甲'.repeat(80), '紅樓夢/第002回': '乙'.repeat(80) });
assert(book.includes('第1章 第001回') && book.includes('第2章 第002回'));
assert(!book.includes('回目录'));
const single = buildWikisourceBook('論語', [], { '論語': '子曰學而時習之'.repeat(20) });
assert(single.includes('子曰'));

/* ---- Internet Archive 直搜 ---- */
const iaUrl = archiveSearchUrl('Pride and Prejudice');
assert(iaUrl.includes('archive.org/advancedsearch.php'));
assert(decodeURIComponent(iaUrl).includes('mediatype:texts'));
const doc = normalizeArchiveDoc({ identifier: 'prideprejudice00aust', title: 'Pride and Prejudice',
  creator: ['Jane Austen'], date: '1813-01-28', language: 'eng' });
assert.deepStrictEqual(doc.iaIds, ['prideprejudice00aust']);
assert.strictEqual(doc.year, '1813');
assert(doc.coverUrl.includes('prideprejudice00aust'));

/* ---- 预置 OPDS ---- */
assert(PRESET_OPDS.length >= 1 && PRESET_OPDS[0].url.startsWith('https://'));

console.log('v031 tests passed');
