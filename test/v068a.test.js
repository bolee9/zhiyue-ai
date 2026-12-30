'use strict';
/* v0.6.8 书架八项 + 发现七项纯逻辑测试 */
const assert = require('assert');
const shelf = require('../src/core/shelf068');
const disc = require('../src/core/discover068');
const { parseOpds } = require('../src/core/discover');
const { normalizeOpdsEntry, parseRestResults } = require('../src/core/sources');

const book = (over) => ({
  id: 'b1', title: '三体', author: '刘慈欣', category: '小说', addedAt: 1000,
  chapters: 10, chars: 500000, chapterParas: Array(10).fill(10), totalParas: 100,
  progress: { chapter: 0, paragraph: 0, updatedAt: 1000 }, notes: [], bookmarks: [],
  ...(over || {}),
});

/* 书架1 继续阅读：取最近在读，读完/未开始不算，syncedOnly 靠后 */
{
  const a = book({ id: 'a', lastReadAt: 5000, progress: { chapter: 3, paragraph: 0, updatedAt: 5000 } });
  const b = book({ id: 'b', title: '活着', lastReadAt: 9000, progress: { chapter: 1, paragraph: 0, updatedAt: 9000 } });
  const done = book({ id: 'c', finished: true, lastReadAt: 99999, progress: { chapter: 9, paragraph: 0 } });
  const todo = book({ id: 'd', title: '围城' });
  assert.strictEqual(shelf.continueReadingBook([a, b, done, todo]).id, 'b');
  const synced = { ...b, id: 's', syncedOnly: true };
  assert.strictEqual(shelf.continueReadingBook([a, synced]).id, 'a');
  assert.strictEqual(shelf.continueReadingBook([done, todo]), null);
  const model = shelf.continueReadingModel(a);
  assert.strictEqual(model.percent, 30);
  assert.ok(model.positionLabel.includes('第 4 / 10 章'));
}

/* 书架2 进度角标 */
{
  assert.deepStrictEqual(
    (({ kind, showBar, check }) => ({ kind, showBar, check }))(shelf.progressBadge(book())),
    { kind: 'todo', showBar: false, check: false });
  const reading = shelf.progressBadge(book({ progress: { chapter: 2, paragraph: 5 } }));
  assert.strictEqual(reading.kind, 'reading');
  assert.strictEqual(reading.percent, 25);
  assert.strictEqual(reading.showBar, true);
  const finished = shelf.progressBadge(book({ finished: true }));
  assert.strictEqual(finished.check, true);
  assert.strictEqual(finished.percent, 100);
}

/* 书架8 同步角标推导 */
{
  assert.strictEqual(shelf.syncBadge(book({ syncedOnly: true })).label, '正文未下载');
  assert.strictEqual(shelf.syncBadge(book({ fingerprint: 'fp1' }), { fileSyncedFps: ['fp1'] }).label, '已同步');
  assert.strictEqual(shelf.syncBadge(book({ r2FileKey: 'k' })).label, '已同步');
  assert.strictEqual(shelf.syncBadge(book({ fingerprint: 'fp2' }), { fileSyncedFps: ['fp1'] }).label, '仅本地');
  assert.strictEqual(shelf.syncBadge(book({ r2FileKey: 'k' }), { syncEnabled: false }).label, '仅本地');
}

/* 书架5 系列识别与分组折叠 */
{
  assert.deepStrictEqual(shelf.parseSeries(book({ title: '三体 第2卷 黑暗森林' })).index, 2);
  assert.strictEqual(shelf.parseSeries(book({ title: '三体 第2卷 黑暗森林' })).name, '三体');
  assert.strictEqual(shelf.parseSeries(book({ title: '明朝那些事儿（3）' })).index, 3);
  assert.strictEqual(shelf.parseSeries(book({ title: '红楼梦 上册' })).index, 1);
  assert.strictEqual(shelf.parseSeries(book({ title: '平凡的世界·下' })).index, 3);
  assert.strictEqual(shelf.parseSeries(book({ title: '活着' })), null);
  assert.strictEqual(shelf.parseSeries(book({ title: '某书', series: '我的系列', seriesIndex: 5 })).name, '我的系列');

  const books = [
    book({ id: '1', title: '三体 第2卷' }), book({ id: '2', title: '活着' }),
    book({ id: '3', title: '三体 第1卷' }), book({ id: '4', title: '围城（1）' }),
  ];
  const groups = shelf.groupBooksBySeries(books);
  assert.strictEqual(groups.length, 3); // 三体组 + 活着 + 围城（单本不组）
  assert.strictEqual(groups[0].type, 'series');
  assert.deepStrictEqual(groups[0].books.map(b => b.id), ['3', '1']); // 册序
  const expanded = shelf.shelfRows(groups, new Set(), 3);
  assert.strictEqual(expanded[0].type, 'seriesHeader');
  const collapsed = shelf.shelfRows(groups, new Set([groups[0].key]), 3);
  assert.ok(collapsed.length < expanded.length);
  assert.strictEqual(collapsed[0].collapsed, true);
  // 单本在网格行合并填满 3 列
  const singles = shelf.shelfRows(
    shelf.groupBooksBySeries([book({ id: 'x' }), book({ id: 'y', title: '活着' }),
      book({ id: 'z', title: '围城' }), book({ id: 'w', title: '许三观' })]), new Set(), 3);
  assert.strictEqual(singles.length, 2);
  assert.strictEqual(singles[0].books.length, 3);
  assert.strictEqual(shelf.seriesSummary(groups[0]).count, 2);
}

/* 书架6 重复检测与合并 patch（不覆盖进度/笔记） */
{
  const shelfBooks = [book({ id: 'a', fingerprint: 'fp-a' }), book({ id: 'b', title: '活着', author: '余华' })];
  assert.strictEqual(shelf.findDuplicateCandidates({ fingerprint: 'fp-a' }, shelfBooks)[0].level, 'exact');
  assert.strictEqual(shelf.findDuplicateCandidates({ title: '三体', author: '刘慈欣' }, shelfBooks)[0].level, 'exact');
  assert.strictEqual(shelf.findDuplicateCandidates({ fileName: '活着.epub' }, shelfBooks)[0].book.id, 'b');
  assert.strictEqual(shelf.findDuplicateCandidates({ title: '完全不同的书', author: '某人' }, shelfBooks).length, 0);
  const patch = shelf.mergeDuplicatePatch(
    book({ author: '刘慈欣', notes: [{ id: 'n' }], progress: { chapter: 5, paragraph: 0 } }),
    { author: '别人', coverFile: 'c.jpg', hasContent: true });
  assert.strictEqual(patch.author, undefined);
  assert.strictEqual(patch.coverFile, 'c.jpg');
  assert.strictEqual(patch.progress, undefined);
  assert.strictEqual(patch.notes, undefined);
}

/* 书架7 导入队列 */
{
  let q = shelf.createImportQueue([{ name: 'a.epub', uri: 'u1' }, { name: 'b.txt', uri: 'u2' }, { name: 'c.pdf', uri: 'u3' }]);
  assert.strictEqual(shelf.queueSummary(q).queued, 3);
  q = shelf.startQueueItem(q, q[0].id);
  q = shelf.completeQueueItem(q, q[0].id, { bookTitle: 'A' });
  q = shelf.startQueueItem(q, q[1].id);
  q = shelf.failQueueItem(q, q[1].id, '解析失败：格式损坏');
  assert.strictEqual(q[1].error, '解析失败：格式损坏');
  q = shelf.cancelQueueItem(q, q[2].id);
  assert.strictEqual(q[2].status, 'cancelled');
  // 导入中的不能取消
  let q2 = shelf.startQueueItem(shelf.createImportQueue([{ name: 'x.epub' }]), 'imp-0-x.epub');
  assert.strictEqual(shelf.cancelQueueItem(q2, q2[0].id)[0].status, 'importing');
  q = shelf.retryFailedQueue(q);
  assert.strictEqual(q[1].status, 'queued');
  q = shelf.cancelPendingQueue(q);
  assert.strictEqual(shelf.queueSummary(q).finished, true);
  const dup = shelf.completeQueueItem(shelf.createImportQueue([{ name: 'd.epub' }]),
    'imp-0-d.epub', { duplicate: true });
  assert.strictEqual(dup[0].status, 'duplicate');
}

/* 书架3/4 筛选计数、编辑校验、封面名、详情行、导出文本 */
{
  assert.strictEqual(shelf.activeFilterCount({ status: 'all', category: '全部', query: '' }), 0);
  assert.strictEqual(shelf.activeFilterCount({ status: 'reading', category: '小说', query: '三' }), 3);
  assert.strictEqual(shelf.validateBookEdit({ title: '  ', author: 'x' }).ok, false);
  assert.deepStrictEqual(shelf.validateBookEdit({ title: ' 新名 ', author: ' 作者 ' }).patch,
    { title: '新名', author: '作者' });
  assert.ok(shelf.coverFileName('b1', 'file:///tmp/pic.PNG').endsWith('.png'));
  assert.strictEqual(shelf.coverFileName('b1', 'file:///tmp/doc.pdf'), '');
  const rows = shelf.bookDetailRows(book({ notes: [{}, {}], bookmarks: [{}] }), { fileSize: 2048 });
  const byLabel = Object.fromEntries(rows.map(r => [r.label, r.value]));
  assert.strictEqual(byLabel['笔记'], '2 条');
  assert.strictEqual(byLabel['正文大小'], '2.0 KB');
  assert.strictEqual(shelf.bookDetailRows(book()).find(r => r.label === '正文大小').value, '暂无记录');
  const text = shelf.buildBookExportText(book(), {
    chapters: [{ title: '第一章', paragraphs: ['正文一', '正文二'] }] });
  assert.ok(text.includes('《三体》') && text.includes('第一章') && text.includes('正文二'));
  assert.strictEqual(shelf.exportFileName(book({ title: 'a/b c' })), 'a_b_c.txt');
}

/* 发现5 ISBN 校验位 */
{
  assert.strictEqual(disc.isValidIsbn13('978-7-5366-9293-0'), true);
  assert.strictEqual(disc.isValidIsbn13('9787536692931'), false);
  assert.strictEqual(disc.isValidIsbn10('7-5366-9293-X') || disc.isValidIsbn10('0306406152'), true);
  assert.strictEqual(disc.parseIsbnInput('978 7 5366 9293 0').isbn13, '9787536692930');
  assert.strictEqual(disc.parseIsbnInput('9787536692931').ok, false);
  assert.ok(disc.parseIsbnInput('123').error.includes('10 位或 13 位'));
  assert.strictEqual(disc.isbn10To13('0306406152'), '9780306406157');
  assert.strictEqual(disc.looksLikeIsbn('9787536692930'), true);
  assert.strictEqual(disc.looksLikeIsbn('三体'), false);
}

/* 发现1 多源合并：同书合一、最快可下载优先、目录不合并 */
{
  const items = [
    { id: '1', source: 's1', sourceName: '慢源', title: '三体', author: '刘慈欣',
      download: { url: 'u1', ext: 'txt', size: 900 }, summary: '' },
    { id: '2', source: 's2', sourceName: '快源', title: '《三体》', author: '刘慈欣',
      download: { url: 'u2', ext: 'epub', size: 500 }, summary: '简介' },
    { id: '3', source: 's3', sourceName: '无下载源', title: '三体', author: '刘慈欣', download: null },
    { id: '4', source: 's1', sourceName: '慢源', title: '活着', author: '余华', download: null },
    { id: '5', source: 's1', sourceName: '慢源', title: '科幻分类', kind: 'catalog', navUrl: 'u' },
  ];
  const statusMap = { s1: { ok: true, ms: 2000 }, s2: { ok: true, ms: 300 }, s3: { ok: true, ms: 100 } };
  const merged = disc.mergeSearchResults(items, { statusMap });
  assert.strictEqual(merged.length, 3);
  const santi = merged[0];
  assert.strictEqual(santi.merged, true);
  assert.strictEqual(santi.sourceCount, 3);
  assert.strictEqual(santi.id, '2'); // 可下载里延迟最低
  assert.deepStrictEqual(santi.formats.sort(), ['epub', 'txt']);
  assert.strictEqual(santi.fastestMs, 100);
  assert.ok(disc.variantLabel(santi.variants[0], statusMap).includes('快源'));
  assert.strictEqual(merged[2].kind, 'catalog');
}

/* 发现2 健康徽标与失效跳过 */
{
  assert.strictEqual(disc.sourceHealthBadge(null).label, '未检测');
  assert.strictEqual(disc.sourceHealthBadge({ ok: true, ms: 320 }).label, '正常 · 320ms');
  assert.strictEqual(disc.sourceHealthBadge({ ok: true, ms: 2400 }).kind, 'slow');
  assert.strictEqual(disc.sourceHealthBadge({ ok: false, failStreak: 2 }).failed, true);
  const part = disc.partitionSourcesByHealth([
    { key: 'a', name: '好源', enabled: true, status: { ok: true, ms: 100 } },
    { key: 'b', name: '坏源', enabled: true, status: { ok: false, msg: '超时' } },
    { key: 'c', name: '停用源', enabled: false, status: { ok: false } },
  ]);
  assert.deepStrictEqual(part.active.map(s => s.key), ['a']);
  assert.strictEqual(part.skipped[0].source.name, '坏源');
  const allBad = disc.partitionSourcesByHealth([
    { key: 'b', name: '坏源', enabled: true, status: { ok: false } }]);
  assert.strictEqual(allBad.fallbackAll, true);
  assert.strictEqual(allBad.active.length, 1);
}

/* 发现3 下载队列 + 已在书架 */
{
  let q = [];
  let r = disc.enqueueDownload(q, { id: 'i1', title: '三体' });
  assert.strictEqual(r.added, true); q = r.queue;
  r = disc.enqueueDownload(q, { id: 'i1', title: '三体' });
  assert.strictEqual(r.added, false); // 防重复入队
  q = disc.startDownload(q, q[0].id);
  q = disc.setDownloadProgress(q, q[0].id, 0.5);
  assert.strictEqual(q[0].progress, 0.5);
  q = disc.failDownload(q, q[0].id, 'HTTP 500');
  assert.strictEqual(q[0].error, 'HTTP 500');
  q = disc.retryDownload(q, q[0].id);
  assert.strictEqual(q[0].status, 'queued');
  q = disc.cancelDownload(q, q[0].id);
  assert.strictEqual(disc.downloadQueueSummary(q).cancelled, 1);
  const marked = disc.markInShelf(
    [{ id: 'x', title: '三体', author: '刘慈欣' }, { id: 'y', title: '活着', author: '余华' }],
    [book({ id: 'shelf1' })]);
  assert.strictEqual(marked[0].inShelf, true);
  assert.strictEqual(marked[0].shelfBookId, 'shelf1');
  assert.strictEqual(marked[1].inShelf, false);
}

/* 发现4 详情预览如实暂无 */
{
  const p = disc.bookDetailPreview({ title: '无名书', author: '', download: { url: 'u', ext: 'epub' } });
  assert.strictEqual(p.summaryLabel, '暂无简介');
  assert.ok(p.tocLabel.includes('暂无目录'));
  assert.strictEqual(p.formats[0].sizeLabel, '大小未知');
  const p2 = disc.bookDetailPreview({ title: '三体', summary: '简介', toc: ['第一章'],
    variants: [{ sourceName: '源A', download: { url: 'u', ext: 'epub', size: 1048576 } }] });
  assert.strictEqual(p2.summary, '简介');
  assert.strictEqual(p2.formats[0].sizeLabel, '1.0 MB');
}

/* 发现5 联想 + 历史单删 */
{
  const sug = disc.searchSuggestions('三', {
    history: ['三体', '活着'], wishlist: [{ title: '三体Ⅱ', author: '刘慈欣' }], titles: ['三体全集'] });
  assert.deepStrictEqual(sug, ['三体', '三体Ⅱ', '三体全集']);
  assert.deepStrictEqual(disc.removeHistoryItem(['a', 'b', 'c'], 'b'), ['a', 'c']);
}

/* 发现6 OPDS 解析增补 + 分类/最新 */
{
  const xml = `<feed><title>源</title>
  <entry><title>旧书</title><author><name>甲</name></author>
    <updated>2024-01-01T00:00:00Z</updated>
    <category term="小说" label="小说"/>
    <dc:identifier>urn:isbn:9787536692930</dc:identifier>
    <link rel="http://opds-spec.org/acquisition" type="application/epub+zip" href="/a.epub" length="2048"/>
    <link rel="http://opds-spec.org/acquisition" type="text/plain" href="/a.txt" length="1024"/>
    <link rel="http://opds-spec.org/image" type="image/jpeg" href="/a.jpg"/>
  </entry>
  <entry><title>新书</title><updated>2026-06-01T00:00:00Z</updated>
    <link rel="http://opds-spec.org/acquisition" type="application/epub+zip" href="/b.epub"/>
  </entry>
  <entry><title>科幻</title>
    <link rel="subsection" type="application/atom+xml;profile=opds-catalog" href="/cat.xml"/>
  </entry></feed>`;
  const feed = parseOpds(xml, 'https://example.com/opds/');
  assert.strictEqual(feed.entries[0].downloads.length, 2);
  assert.strictEqual(feed.entries[0].download.size, 2048);
  assert.strictEqual(feed.entries[0].coverUrl, 'https://example.com/a.jpg');
  assert.strictEqual(feed.entries[0].isbn, '9787536692930');
  assert.deepStrictEqual(feed.entries[0].categories, ['小说']);
  const norm = normalizeOpdsEntry(feed.entries[0], 's1', '源一');
  assert.strictEqual(norm.isbn, '9787536692930');
  assert.strictEqual(norm.coverUrl, 'https://example.com/a.jpg');
  const cls = disc.classifyOpdsEntries(feed.entries.map(e => normalizeOpdsEntry(e, 's1', '源一')));
  assert.strictEqual(cls.catalogs.length, 1);
  assert.strictEqual(cls.latest[0].title, '新书');
  assert.strictEqual(cls.categories[0].name, '小说');
  assert.strictEqual(disc.filterByCategory(cls.books, '小说').length, 1);
  assert.strictEqual(disc.sortOpdsEntries(cls.books, 'latest')[0].title, '新书');
}

/* REST 结果带 isbn/大小/目录 */
{
  const items = parseRestResults({ results: [{
    title: '三体', author: '刘慈欣', isbn: '9787536692930', size: 4096,
    toc: ['第一章'], download: 'https://x/a.epub' }] }, null, 's1', '源');
  assert.strictEqual(items[0].isbn, '9787536692930');
  assert.strictEqual(items[0].download.size, 4096);
  assert.deepStrictEqual(items[0].toc, ['第一章']);
}

/* 发现7 想读出现可下载版提醒 */
{
  const wishlist = [
    { id: 'w1', title: '三体', author: '刘慈欣', download: null },
    { id: 'w2', title: '活着', author: '余华', download: { url: 'u', ext: 'epub' } },
    { id: 'w3', title: '围城', author: '钱钟书', download: null },
  ];
  const results = disc.mergeSearchResults([
    { id: 'r1', source: 's1', sourceName: '源', title: '三体', author: '刘慈欣',
      download: { url: 'u', ext: 'epub' } },
    { id: 'r2', source: 's1', sourceName: '源', title: '围城', author: '钱钟书', download: null },
  ]);
  const alerts = disc.wishlistDownloadAlerts(wishlist, results);
  assert.strictEqual(alerts.length, 1);
  assert.strictEqual(alerts[0].wish.id, 'w1');
}

console.log('v0.6.8 书架+发现纯逻辑测试通过 ✅');
