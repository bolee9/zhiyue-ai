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

/* ---- 统一搜索归一化 / Google Books / 书源管理 ---- */
const {
  googleBooksUrl, normalizeGoogleBook, gutenbergOpdsSearchUrl,
  normalizeGutenbergOpdsEntry, availabilityOf, buildSourceList,
  addCustomSource, removeCustomSource, setSourceEnabled, recordSourceStatus,
  sourceTestUrl,
} = require('../src/core/sources');

assert(googleBooksUrl('austen', 20).includes('startIndex=20'));
const gbPublic = normalizeGoogleBook({ id: 'x1',
  volumeInfo: { title: 'Pride and Prejudice', authors: ['Jane Austen'], publishedDate: '1813',
    imageLinks: { thumbnail: 'http://books.google.com/thumb.jpg' } },
  accessInfo: { publicDomain: true, epub: { downloadLink: 'https://books.google.com/epub' } },
  saleInfo: {} });
assert.strictEqual(gbPublic.download.ext, 'epub');
assert(gbPublic.coverUrl.startsWith('https:'));
assert.strictEqual(availabilityOf(gbPublic).kind, 'download');
const gbPaid = normalizeGoogleBook({ id: 'x2',
  volumeInfo: { title: '新书', previewLink: 'https://books.google.com/preview' },
  accessInfo: { publicDomain: false, epub: { downloadLink: 'https://should.not/use' } },
  saleInfo: { buyLink: 'https://books.google.com/buy' } });
assert.strictEqual(gbPaid.download, null, '非公版绝不可下载');
assert.strictEqual(availabilityOf(gbPaid).kind, 'metadata');
assert.strictEqual(gbPaid.pageUrl, 'https://books.google.com/buy');
const gbNoLink = normalizeGoogleBook({ id: 'x3', volumeInfo: { title: '公版无链' },
  accessInfo: { publicDomain: true }, saleInfo: {} });
assert.strictEqual(gbNoLink.download, null);

assert(gutenbergOpdsSearchUrl('pride').includes('search.opds/?query=pride'));
const gopds = normalizeGutenbergOpdsEntry({ id: 'e1', title: 'Pride', author: 'Austen',
  summary: '', download: { url: 'https://www.gutenberg.org/files/1342.epub', ext: 'epub' }, navUrl: '' });
assert.strictEqual(gopds.source, 'gutenbergOpds');
assert.strictEqual(availabilityOf(gopds).kind, 'download');
assert.strictEqual(availabilityOf({ source: 'archive', iaIds: ['a'] }).kind, 'check');
assert.strictEqual(availabilityOf({ source: 'openlibrary', downloadable: false }).kind, 'metadata');

let st = { sourcesEnabled: {}, customSources: [], sourceStatus: {}, opdsUrl: '' };
let list = buildSourceList(st);
assert(list.length >= 7 && list.every(x => x.builtin && x.enabled && !x.status));
st = addCustomSource(st, '我的 Calibre', 'https://example.com/opds');
st = addCustomSource(st, '重复', 'https://example.com/opds');
assert.strictEqual(st.customSources.length, 1, '重复 URL 不重复添加');
const cid = st.customSources[0].id;
st = setSourceEnabled(st, 'googlebooks', false);
st = recordSourceStatus(st, 'gutenberg', true, 123, 'HTTP 200');
list = buildSourceList(st);
assert.strictEqual(list.find(x => x.key === 'googlebooks').enabled, false);
assert.strictEqual(list.find(x => x.key === 'gutenberg').status.ms, 123);
assert.strictEqual(list.find(x => x.key === cid).builtin, false);
assert.strictEqual(sourceTestUrl(cid, st), 'https://example.com/opds');
assert(sourceTestUrl('googlebooks', st).includes('googleapis.com'));
st = removeCustomSource(st, cid);
assert.strictEqual(st.customSources.length, 0);
console.log('v031 sources tests passed');

/* ---- 书源中心：REST 映射 / 导入导出 / 优先级 / 失效判定 ---- */
const {
  parseRestResults, restSearchUrl, exportSourceConfig, validateSourceConfig,
  importSourceConfig, moveSource, sortByPriority, sourceHealth,
  refreshBuiltinSources, updateCustomSource, duplicateCustomSource,
} = require('../src/core/sources');

assert.strictEqual(restSearchUrl('https://api.x.com/s?q={query}', '红 楼'),
  'https://api.x.com/s?q=' + encodeURIComponent('红 楼'));
const restMapped = parseRestResults(
  { data: { results: [{ bookName: '甲书', writer: '作者甲', img: 'https://x/c.jpg',
    epub: 'https://x/a.epub' }, { bookName: '乙书', writer: '作者乙', epub: 'https://x/b.html' }] } },
  { listPath: 'data.results', titleField: 'bookName', authorField: 'writer',
    coverField: 'img', downloadField: 'epub' }, 'custom-1', '我的源');
assert.strictEqual(restMapped[0].title, '甲书');
assert.strictEqual(restMapped[0].download.ext, 'epub');
assert.strictEqual(restMapped[1].download, null, '非 epub/txt 链接不作下载');
const restAuto = parseRestResults(
  { items: [{ title: '丙书', author: ['作者丙'], downloadUrl: 'https://x/c.txt' }] },
  {}, 'custom-2', '自动源');
assert.strictEqual(restAuto[0].author, '作者丙');
assert.strictEqual(restAuto[0].download.ext, 'txt');
assert.strictEqual(parseRestResults({ foo: 1 }, {}, 'c', 'n').length, 0);

let cfg = { sourcesEnabled: { googlebooks: false }, sourceOrder: ['wikisource'],
  customSources: [{ id: 'custom-a', name: '源A', kind: 'rest', url: 'https://api.x.com/?q={query}' }] };
const exported = exportSourceConfig(cfg);
assert.strictEqual(validateSourceConfig(exported).ok, true);
assert.strictEqual(validateSourceConfig('not json').ok, false);
assert.strictEqual(validateSourceConfig('{"kind":"other"}').ok, false);
assert.strictEqual(validateSourceConfig(JSON.stringify({ kind: 'source-config',
  customSources: [{ name: 'x', url: 'ftp://bad' }] })).ok, false);
const imported = importSourceConfig({ customSources: [], sourcesEnabled: {} }, exported);
assert.strictEqual(imported.error, null);
assert.strictEqual(imported.settings.customSources.length, 1);
assert.strictEqual(imported.settings.sourcesEnabled.googlebooks, false);
const reimported = importSourceConfig(imported.settings, exported);
assert.strictEqual(reimported.settings.customSources.length, 1, '重复导入不重复添加');

let prio = { sourcesEnabled: {}, customSources: [], sourceOrder: [] };
prio = moveSource(prio, 'wikisource', -1);
assert.strictEqual(buildSourceList(prio)[1].key, 'wikisource');
const sortedItems = sortByPriority([
  { source: 'archive', title: 'a', iaIds: ['1'] },
  { source: 'gutenberg', title: 'g', download: { url: 'u', ext: 'epub' } },
], { sourcesEnabled: {}, customSources: [], sourceOrder: ['archive', 'gutenberg'] });
assert.strictEqual(sortedItems[0].source, 'archive', '按优先级排序');

assert.strictEqual(sourceHealth(null), 'untested');
assert.strictEqual(sourceHealth({ ok: true }), 'ok');
assert.strictEqual(sourceHealth({ ok: false }), 'failed');

let upd = updateCustomSource(cfg, 'custom-a', { name: '源A改' });
assert.strictEqual(upd.customSources[0].name, '源A改');
upd = duplicateCustomSource(upd, 'custom-a');
assert.strictEqual(upd.customSources.length, 2);
const refreshed = refreshBuiltinSources({ ...cfg,
  sourceStatus: { gutenberg: { ok: true }, ghost: { ok: false } },
  sourceOrder: ['gutenberg', 'ghost'] });
assert(!refreshed.sourceStatus.ghost && refreshed.sourceOrder.length === 1);
console.log('v031 source-center tests passed');
