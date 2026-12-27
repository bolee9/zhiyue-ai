'use strict';
const assert = require('assert');
const { paginateChapter, pageOfParagraph, firstParaOfPage, paraLines } =
  require('../src/core/pagination');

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

console.log('v031 pagination tests passed');

/* ---- 书源管理（v0.3.3：无内置源，全部手动添加） ---- */
const {
  availabilityOf, buildSourceList, addCustomSource, removeCustomSource,
  setSourceEnabled, recordSourceStatus, sourceTestUrl, migrateSettings,
  LEGACY_BUILTIN_KEYS,
} = require('../src/core/sources');

assert.strictEqual(buildSourceList({ customSources: [] }).length, 0, '无内置书源');
assert.strictEqual(availabilityOf({ download: { url: 'u', ext: 'epub' } }).kind, 'download');
assert.strictEqual(availabilityOf({ navUrl: 'https://x/opds' }).kind, 'metadata');
assert.strictEqual(availabilityOf({ webImportUrl: 'https://x/a' }).kind, 'download');
assert.strictEqual(availabilityOf({}).kind, 'metadata');

let st = { sourcesEnabled: {}, customSources: [], sourceStatus: {}, sourceOrder: [] };
st = addCustomSource(st, '我的 Calibre', 'https://example.com/opds');
st = addCustomSource(st, '重复', 'https://example.com/opds');
assert.strictEqual(st.customSources.length, 1, '重复 URL 不重复添加');
const cid = st.customSources[0].id;
st = setSourceEnabled(st, cid, false);
st = recordSourceStatus(st, cid, true, 123, 'HTTP 200');
const list = buildSourceList(st);
assert.strictEqual(list.length, 1);
assert.strictEqual(list[0].enabled, false);
assert.strictEqual(list[0].status.ms, 123);
assert.strictEqual(sourceTestUrl(cid, st), 'https://example.com/opds');
st = removeCustomSource(st, cid);
assert.strictEqual(st.customSources.length, 0);
assert.strictEqual(st.sourceStatus[cid], undefined);
console.log('v031 sources tests passed');

/* ---- v0.3.3 迁移：清内置源、保留手动源 ---- */
const legacy = {
  sourcesEnabled: { gutenberg: true, openlibrary: false, 'custom-a': false },
  sourceStatus: { gutenberg: { ok: true }, 'custom-a': { ok: false } },
  sourceOrder: ['wikisource', 'custom-a', 'archive'],
  customSources: [{ id: 'custom-a', name: '我的源', kind: 'opds', url: 'https://nas.example.com/opds' }],
  opdsUrl: 'https://www.gutenberg.org/ebooks.opds/',
  fontSize: 19,
};
const migrated = migrateSettings(legacy);
LEGACY_BUILTIN_KEYS.forEach(k => {
  assert(!(k in migrated.sourcesEnabled), '启停记录应清除 ' + k);
  assert(!(k in migrated.sourceStatus), '状态记录应清除 ' + k);
  assert(!migrated.sourceOrder.includes(k), '排序记录应清除 ' + k);
});
assert.strictEqual(migrated.customSources.length, 1, '手动源保留');
assert.strictEqual(migrated.sourcesEnabled['custom-a'], false, '手动源启停保留');
assert.deepStrictEqual(migrated.sourceOrder, ['custom-a']);
assert.strictEqual(migrated.opdsUrl, undefined, '预置 OPDS 地址清除');
assert.strictEqual(migrated.fontSize, 19, '其他设置不受影响');
assert.deepStrictEqual(migrateSettings(migrated), migrated, '迁移幂等');
// 用户自己填的旧 OPDS 地址转成手动源保留
const ownOpds = migrateSettings({ customSources: [], opdsUrl: 'https://nas.example.com/opds' });
assert.strictEqual(ownOpds.customSources.length, 1);
assert.strictEqual(ownOpds.customSources[0].url, 'https://nas.example.com/opds');
assert.strictEqual(ownOpds.customSources[0].kind, 'opds');
console.log('v033 migration tests passed');

/* ---- 书源中心：REST 映射 / 导入导出 / 优先级 / 失效判定 ---- */
const {
  parseRestResults, restSearchUrl, exportSourceConfig, validateSourceConfig,
  importSourceConfig, moveSource, sortByPriority, sourceHealth,
  updateCustomSource, duplicateCustomSource,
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

let cfg = { sourcesEnabled: { 'custom-a': false }, sourceOrder: ['custom-a'],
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
const reimported = importSourceConfig(imported.settings, exported);
assert.strictEqual(reimported.settings.customSources.length, 1, '重复导入不重复添加');
// 旧配置导入：内置源键不带入
const legacyCfg = JSON.stringify({ kind: 'source-config',
  sourcesEnabled: { gutenberg: false }, sourceOrder: ['gutenberg'],
  customSources: [{ name: '源B', kind: 'opds', url: 'https://b.example.com/opds' }] });
const legacyImported = importSourceConfig({ customSources: [], sourcesEnabled: {}, sourceOrder: [] }, legacyCfg);
assert.strictEqual(legacyImported.error, null);
assert(!('gutenberg' in legacyImported.settings.sourcesEnabled));
assert(!legacyImported.settings.sourceOrder.includes('gutenberg'));

let prio = { sourcesEnabled: {}, sourceOrder: [], customSources: [
  { id: 'custom-a', name: 'A', kind: 'opds', url: 'https://a.example.com/opds' },
  { id: 'custom-b', name: 'B', kind: 'opds', url: 'https://b.example.com/opds' },
] };
prio = moveSource(prio, 'custom-b', -1);
assert.strictEqual(buildSourceList(prio)[0].key, 'custom-b');
const sortedItems = sortByPriority([
  { source: 'custom-b', title: 'b', download: { url: 'u', ext: 'epub' } },
  { source: 'custom-a', title: 'a', download: { url: 'u', ext: 'epub' } },
], prio);
assert.strictEqual(sortedItems[0].source, 'custom-b', '按优先级排序');

assert.strictEqual(sourceHealth(null), 'untested');
assert.strictEqual(sourceHealth({ ok: true }), 'ok');
assert.strictEqual(sourceHealth({ ok: false }), 'failed');

let upd = updateCustomSource(cfg, 'custom-a', { name: '源A改' });
assert.strictEqual(upd.customSources[0].name, '源A改');
upd = duplicateCustomSource(upd, 'custom-a');
assert.strictEqual(upd.customSources.length, 2);
console.log('v031 source-center tests passed');
