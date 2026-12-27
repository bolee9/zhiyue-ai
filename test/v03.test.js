'use strict';
/* v0.3 纯逻辑测试：书架状态/排序/筛选、阅读统计、Open Library/IA 书源、AI 助手 */
const assert = require('assert');
const { bookStatus, sortBooks, filterBooks, relativeTime, progressRatio } = require('../src/core/library');
const { dayKey, addSeconds, summarize, monthCalendar, formatDuration } = require('../src/core/stats');
const {
  openLibraryUrl, normalizeOpenLibraryDoc, pickIaDownload,
  normalizeGutenbergItem, pushSearchHistory, toggleWishlist,
} = require('../src/core/sources');
const {
  isAiConfigured, chatCompletionsUrl, chapterContext, buildMessages, parseChatResponse,
} = require('../src/core/ai');

/* ---- 书架状态 ---- */
const mk = (patch) => ({
  id: 'b', title: '书', author: '作者', category: '未分类', addedAt: 1000,
  chapters: 10, chapterParas: Array(10).fill(10), totalParas: 100,
  progress: { chapter: 0, paragraph: 0, updatedAt: 1000 }, ...patch,
});
assert.strictEqual(bookStatus(mk({})), 'todo');
assert.strictEqual(bookStatus(mk({ progress: { chapter: 2, paragraph: 0, updatedAt: 1 } })), 'reading');
assert.strictEqual(bookStatus(mk({ progress: { chapter: 9, paragraph: 10, updatedAt: 1 } })), 'finished');
assert.strictEqual(bookStatus(mk({ finished: true })), 'finished');
assert.strictEqual(progressRatio(mk({ progress: { chapter: 5, paragraph: 5, updatedAt: 1 } })), 0.55);

/* ---- 排序：置顶优先 ---- */
const books = [
  mk({ id: 'a', title: '乙', addedAt: 300, progress: { chapter: 1, paragraph: 0, updatedAt: 300 } }),
  mk({ id: 'b', title: '甲', addedAt: 200, pinned: true, progress: { chapter: 0, paragraph: 0, updatedAt: 100 } }),
  mk({ id: 'c', title: '丙', addedAt: 100, progress: { chapter: 1, paragraph: 0, updatedAt: 500 } }),
];
assert.deepStrictEqual(sortBooks(books, 'recentRead').map(b => b.id), ['b', 'c', 'a']);
assert.deepStrictEqual(sortBooks(books, 'recentAdded').map(b => b.id), ['b', 'a', 'c']);
assert.strictEqual(sortBooks(books, 'title')[0].id, 'b'); // 置顶仍在前

/* ---- 筛选 ---- */
assert.strictEqual(filterBooks(books, { status: 'reading' }).length, 2);
assert.strictEqual(filterBooks(books, { status: 'todo' }).length, 1);
assert.strictEqual(filterBooks(books, { query: '甲' }).length, 1);

/* ---- 相对时间 ---- */
const now = new Date(2026, 11, 27, 12, 0).getTime();
assert.strictEqual(relativeTime(now - 30 * 1000, now), '刚刚');
assert.strictEqual(relativeTime(now - 5 * 60000, now), '5 分钟前');
assert.strictEqual(relativeTime(new Date(2026, 11, 26, 9, 0).getTime(), now), '昨天');

/* ---- 阅读统计 ---- */
let stats = { days: {} };
stats = addSeconds(stats, 1800, new Date(2026, 11, 27, 10, 0)); // 周日
stats = addSeconds(stats, 600, new Date(2026, 11, 26, 10, 0));
stats = addSeconds(stats, 600, new Date(2026, 11, 25, 10, 0));
stats = addSeconds(stats, 3600, new Date(2026, 11, 1, 10, 0));
const sum = summarize(stats, new Date(2026, 11, 27, 12, 0));
assert.strictEqual(sum.today, 1800);
assert.strictEqual(sum.month, 1800 + 600 + 600 + 3600);
assert.strictEqual(sum.activeDays, 4);
assert.strictEqual(sum.streak, 3);
assert.strictEqual(dayKey(new Date(2026, 0, 5)), '2026-01-05');
const cal = monthCalendar(stats, 2026, 11, new Date(2026, 11, 27));
assert.strictEqual(cal.length % 7, 0);
assert.strictEqual(cal.find(c => c.key === '2026-12-27').seconds, 1800);
assert.strictEqual(cal.find(c => c.key === '2026-12-27').isToday, true);
assert.strictEqual(formatDuration(3660), '1 小时 1 分');
assert.strictEqual(formatDuration(45), '45 秒');

/* ---- Open Library ---- */
assert.ok(openLibraryUrl('978-7-02-000220-7').includes('isbn=9787020002207'));
assert.ok(openLibraryUrl('红楼梦').includes('q=%E7%BA%A2%E6%A5%BC%E6%A2%A6'));
const olDoc = normalizeOpenLibraryDoc({
  key: '/works/OL1W', title: 'Pride and Prejudice', author_name: ['Jane Austen'],
  first_publish_year: 1813, cover_i: 123, ia: ['prideprejudice01aust'],
  language: ['eng'], edition_count: 100, has_fulltext: true, public_scan_b: true,
});
assert.strictEqual(olDoc.coverUrl, 'https://covers.openlibrary.org/b/id/123-M.jpg');
assert.strictEqual(olDoc.downloadable, true);
assert.strictEqual(olDoc.pageUrl, 'https://openlibrary.org/works/OL1W');
const olNoDl = normalizeOpenLibraryDoc({ key: '/works/OL2W', title: '三体', ia: [], has_fulltext: false });
assert.strictEqual(olNoDl.downloadable, false);
assert.ok(olNoDl.note.includes('无开放下载'));

/* ---- IA 下载挑选：受限书拒绝、公版优先 epub ---- */
const restricted = pickIaDownload({
  metadata: { identifier: 'x', 'access-restricted-item': true },
  files: [{ name: 'x.epub' }],
});
assert.strictEqual(restricted, null);
const pub = pickIaDownload({
  metadata: { identifier: 'prideprejudice01aust' },
  files: [{ name: 'prideprejudice01aust_djvu.txt' }, { name: 'prideprejudice01aust.epub' }],
});
assert.strictEqual(pub.ext, 'epub');
assert.strictEqual(pub.url,
  'https://archive.org/download/prideprejudice01aust/prideprejudice01aust.epub');
const txtOnly = pickIaDownload({
  metadata: { identifier: 'y' }, files: [{ name: 'y_djvu.txt' }, { name: 'y_meta.xml' }],
});
assert.strictEqual(txtOnly.ext, 'txt');

/* ---- Gutenberg 归一化 / 搜索历史 / 想读 ---- */
const g = normalizeGutenbergItem({
  id: 24264, title: '紅樓夢', authors: [{ name: 'Cao, Xueqin' }], languages: ['zh'],
  download_count: 9, formats: { 'application/epub+zip': 'https://g/x.epub' },
});
assert.strictEqual(g.source, 'gutenberg');
assert.strictEqual(g.downloadable, true);
assert.deepStrictEqual(pushSearchHistory(['a', 'b'], 'a'), ['a', 'b']);
assert.deepStrictEqual(pushSearchHistory(['a'], 'c'), ['c', 'a']);
let wish = toggleWishlist([], { id: 'ol-1', title: 'T' });
assert.strictEqual(wish.length, 1);
wish = toggleWishlist(wish, { id: 'ol-1', title: 'T' });
assert.strictEqual(wish.length, 0);

/* ---- AI 助手 ---- */
assert.strictEqual(isAiConfigured({ aiBaseUrl: 'https://x/v1', aiModel: 'm' }), true);
assert.strictEqual(isAiConfigured({ aiBaseUrl: '', aiModel: 'm' }), false);
assert.strictEqual(chatCompletionsUrl('https://api.example.com/v1/'),
  'https://api.example.com/v1/chat/completions');
assert.strictEqual(chatCompletionsUrl('https://api.example.com/v1/chat/completions'),
  'https://api.example.com/v1/chat/completions');
const content = { chapters: [{ title: '第一章', paragraphs: ['甲'.repeat(4000), '乙'.repeat(4000)] }] };
const ctx = chapterContext(content, 0, 1, 6000);
assert.ok(ctx.length <= 6100 && ctx.includes('乙'));
const msgs = buildMessages({
  book: { title: '认知觉醒', author: '周岭' }, chapterTitle: '第一章',
  contextText: '原文片段', history: [{ role: 'user', content: '上一个问题' }],
  userText: '总结本章',
});
assert.strictEqual(msgs[0].role, 'system');
assert.ok(msgs[0].content.includes('认知觉醒'));
assert.ok(msgs[1].content.includes('原文片段'));
assert.strictEqual(msgs[msgs.length - 1].content, '总结本章');
assert.strictEqual(parseChatResponse({ choices: [{ message: { content: ' 回答 ' } }] }), '回答');
assert.throws(() => parseChatResponse({ choices: [] }));

console.log('v0.3 纯逻辑测试通过 ✅');
