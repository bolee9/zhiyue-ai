'use strict';
/** v0.6.8 第二批单测：阅读页七项 + 听书八项 + 播放历史八项纯逻辑。
 * 预计剩余/每日回顾种子/队列推荐/历史分组/音量渐弱/跳过停顿/书签/
 * 章节已听缓存/缓存计划/合并统计/三源统一/筛选搜索/去重/批量清理/自动接队列。 */
const assert = require('assert');
const R = require('../src/core/reading068');
const L = require('../src/core/listen068');
const H = require('../src/core/history068');
const stats = require('../src/core/stats');
const playHistory = require('../src/core/playHistory');
const listen = require('../src/core/listen');
const listenCenter = require('../src/core/listenCenter');

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.strictEqual(a, b, m); n++; };
const deep = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };

const book = (id, extra) => ({
  id, title: '书' + id, author: '作者', addedAt: 1000, chars: 100000,
  chapters: 10, chapterParas: Array(10).fill(10), totalParas: 100,
  progress: { chapter: 0, paragraph: 0, updatedAt: 0 }, notes: [], ...extra,
});

/* ---------- 阅读2 速度推导与预计剩余 ---------- */
{
  const half = book('a', { progress: { chapter: 5, paragraph: 0, updatedAt: 1 } });
  // 实测：读了 5 万字用 100 分钟 => 500 字/分
  const measured = R.readingSpeed(
    { days: { '2026-12-30': 6000 }, readDays: { '2026-12-30': 6000 } }, [half]);
  eq(measured.cpm, 500, '实测速度');
  eq(measured.source, 'measured');
  const est = R.estimateRemaining(half, measured);
  eq(est.remainingChars, 50000);
  eq(est.minutes, 100);
  eq(est.text, '约剩 1 小时 40 分');
  ok(est.basis.includes('你的阅读速度'), '实测口径标注');
  // 数据不足回落默认并标注
  const def = R.readingSpeed({ days: {} }, [half]);
  eq(def.source, 'default'); eq(def.cpm, R.DEFAULT_CPM);
  ok(R.estimateRemaining(half, def).basis.includes('估算'), '默认口径标注估算');
  // 无字数退化章节
  const noChars = R.estimateRemaining(
    book('b', { chars: 0, progress: { chapter: 3, paragraph: 2, updatedAt: 1 } }), def);
  eq(noChars.minutes, null); ok(noChars.text.includes('章'), '无字数按章');
  eq(R.formatRemaining(30), '约剩 30 分钟');
  eq(R.formatRemaining(0), '已读完');
  const reading = R.inReadingBooks([
    book('x', { progress: { chapter: 1, paragraph: 0, updatedAt: 5 }, lastReadAt: 5 }),
    book('y'), // 待读不进在读
    book('z', { progress: { chapter: 2, paragraph: 0, updatedAt: 9 }, lastReadAt: 9 }),
  ]);
  deep(reading.map(b => b.id), ['z', 'x'], '在读按最近排序');
}

/* ---------- 阅读3 今日目标 + 连续日历 ---------- */
{
  const g = R.goalProgress(900, 30);
  eq(g.doneMin, 15); eq(g.leftMin, 15); eq(g.ratio, 0.5); eq(g.reached, false);
  eq(R.goalProgress(3600, 30).reached, true);
  const now = new Date(2026, 11, 31, 12); // 2026-12-31
  const st = { days: { '2026-12-31': 600, '2026-12-30': 600, '2026-12-29': 600, '2026-12-20': 600 } };
  const cal = R.streakCalendar(st, now, 14);
  eq(cal.cells.length, 14);
  eq(cal.cells[13].isToday, true);
  eq(cal.cells[13].active, true);
  eq(cal.streak, 3, '连续天数');
}

/* ---------- 阅读4 每日回顾种子 + 生词到期 ---------- */
{
  const books = [book('a', { notes: [
    { id: 'n1', kind: 'highlight', chapter: 0, paragraph: 1, excerpt: '划线一', at: 1 },
    { id: 'n2', kind: 'highlight', chapter: 1, paragraph: 2, excerpt: '划线二', at: 2 },
    { id: 'n3', kind: 'highlight', chapter: 2, paragraph: 3, excerpt: '划线三', at: 3 },
  ] })];
  const vocab = [
    { id: 'v1', word: '甲', dueAt: 100, mastered: false },
    { id: 'v2', word: '乙', dueAt: Date.now() + 86400000, mastered: false },
    { id: 'v3', word: '丙', dueAt: 100, mastered: true },
  ];
  const r1 = R.dailyReview({ books, vocab, date: '2026-12-31', now: 1000 });
  const r2 = R.dailyReview({ books, vocab, date: '2026-12-31', now: 2000 });
  eq(r1.highlight.noteId, r2.highlight.noteId, '同一天划线稳定');
  eq(r1.vocabItem.id, r2.vocabItem.id, '同一天生词稳定');
  eq(r1.dueCount, 1, '到期只算未掌握且到期');
  ok(r1.vocabItem.id !== 'v3', '生词优先未掌握');
  // 不同日期种子不同（多日采样应出现不止一条）
  const seen = new Set();
  for (let d = 1; d <= 28; d++) {
    seen.add(R.dailyReview({ books, vocab, date: '2026-12-' + String(d).padStart(2, '0') })
      .highlight.noteId);
  }
  ok(seen.size > 1, '跨天会换划线');
  const empty = R.dailyReview({ books: [], vocab: [], date: '2026-12-31' });
  eq(empty.highlight, null); eq(empty.vocabItem, null); eq(empty.dueCount, 0);
  deep(R.seededPick([1, 2, 3], 's', 2), R.seededPick([1, 2, 3], 's', 2), '种子可复现');
}

/* ---------- 阅读5 队列排序与下一本推荐 ---------- */
{
  const books = [
    book('a', { addedAt: 300 }),
    book('b', { addedAt: 100 }),
    book('c', { addedAt: 200, finished: true }),
    book('d', { addedAt: 50, progress: { chapter: 8, paragraph: 0, updatedAt: 1 } }),
  ];
  deep(R.orderQueue(books, []).map(b => b.id), ['d', 'b', 'a'], '无保存顺序按添加时间，已读完不入队');
  deep(R.orderQueue(books, ['a', 'd', 'gone']).map(b => b.id), ['a', 'd', 'b'], '保存顺序优先，新书补后');
  deep(R.moveInQueue(['a', 'b', 'c'], 'b', -1), ['b', 'a', 'c']);
  deep(R.moveInQueue(['a', 'b'], 'a', -1), ['a', 'b'], '越界不动');
  const rec = R.nextBookRecommendation(books, ['a', 'd'], 'c');
  eq(rec.book.id, 'a'); eq(rec.reason, '阅读队列下一本');
  const rec2 = R.nextBookRecommendation([books[3]], [], null);
  eq(rec2.book.id, 'd'); ok(rec2.reason.includes('进度'), '全在读推荐进度最靠前');
  eq(R.nextBookRecommendation([], [], null), null);
}

/* ---------- 阅读7 历史分组 / 墓碑 / 派生 ---------- */
{
  const now = new Date(2026, 11, 31, 12).getTime();
  const entries = [
    { key: 'a', title: 'A', at: now - 3600000, seconds: 1800, pages: 20 },
    { key: 'b', title: 'B', at: now - 7200000, seconds: 600, pages: 5 },
    { key: 'c', title: 'C', at: now - 86400000, seconds: null, pages: null },
    { key: 'd', title: 'D', at: new Date(2026, 11, 20).getTime() },
  ];
  const groups = R.groupReadingHistory(entries, now);
  deep(groups.map(g => g.label), ['今天', '昨天', '12月20日']);
  eq(groups[0].totalSeconds, 2400); eq(groups[0].totalPages, 25);
  eq(groups[1].totalSeconds, null, '未知时长不编造');
  // 墓碑：删后隐藏；之后又读（at 更新）则重现
  eq(R.applyHistoryTombstones(entries, { a: now }).length, 3);
  eq(R.applyHistoryTombstones(
    [{ key: 'a', at: now + 1000 }], { a: now }).length, 1, '又读过则重现');
  const derived = R.deriveReadingHistory([
    book('a', { lastReadAt: 500, progress: { chapter: 1, paragraph: 0, updatedAt: 500 } }),
    book('b'), // 待读不进历史
  ]);
  eq(derived.length, 1); eq(derived[0].key, 'a'); ok(derived[0].ratio > 0);
}

/* ---------- 阅读1 前情回顾输入/提示/费用 ---------- */
{
  const content = { chapters: [
    { title: '第一章', paragraphs: ['开头。', '发展。'] },
    { title: '第二章', paragraphs: ['转折。'] },
    { title: '第三章', paragraphs: ['当前章已读段。', '未读段。'] },
  ] };
  const b = book('a', { progress: { chapter: 2, paragraph: 1, updatedAt: 1 } });
  const input = R.buildRecapInput(b, content);
  ok(input.text.includes('转折'), '含上一章');
  ok(input.text.includes('当前章已读段'), '含当前章已读部分');
  ok(!input.text.includes('未读段'), '不含未读部分防剧透');
  eq(R.buildRecapInput(book('x'), content), null, '第一章开头无可回顾');
  ok(R.recapPrompt(b, input).includes('前情回顾'));
  ok(R.recapCostNote(input).includes('计费'), '费用口径明示');
}

/* ---------- 听书1 章节已听/缓存状态 ---------- */
{
  const chapters = [{ title: '一' }, { title: '二' }, { title: '三' }, {}];
  const rows = L.chapterRows(chapters, { chapter: 1, paragraph: 0 },
    { 0: { cached: 5, total: 5 }, 1: { cached: 2, total: 5 }, 2: { cached: 0, total: 5 } });
  deep(rows.map(r => r.state), ['heard', 'current', 'todo', 'todo']);
  deep(rows.map(r => r.cache), ['full', 'partial', 'none', 'unknown']);
  eq(rows[3].title, '第 4 章');
  eq(L.chapterRows(chapters, { chapter: 0 }, null, { systemVoice: true })[0].cache, 'system');
  eq(L.cacheBadgeText('full'), '已缓存');
  eq(listen.chapterListenState(
    { listenProgress: { chapter: 2, paragraph: 0 } }, 1), 'heard');
  eq(listen.chapterListenState(
    { listenProgress: { chapter: 2, paragraph: 0 } }, 2), 'current');
}

/* ---------- 听书2 缓存计划/占用 ---------- */
{
  deep(L.cacheNextPlan(20, 3, 5), [3, 4, 5, 6, 7], '含当前章往后5章');
  deep(L.cacheNextPlan(6, 4, 5), [4, 5], '越界截断');
  deep(L.cacheNextPlan(0, 0, 5), []);
  eq(L.formatBytes(1536), '1.5 KB');
  eq(L.formatBytes(5 * 1024 * 1024), '5.0 MB');
  eq(L.cacheUsageText({ bytes: 0, files: 0 }), '暂无语音缓存');
  ok(L.cacheUsageText({ bytes: 1048576, files: 10 }).includes('10 个片段'));
  eq(L.chaptersChars(
    [{ paragraphs: ['abcd', '\u0001IMG:x'] }, { paragraphs: ['ef'] }], [0, 1]), 6);
  ok(L.estimateCacheBytes(10000) > 0);
}

/* ---------- 听书4 睡眠渐弱曲线 ---------- */
{
  const total = 20 * 60000;
  eq(L.sleepVolumeAt(0, total), 1, '渐弱窗前满音量');
  eq(L.sleepVolumeAt(total - L.sleepFadeMs(total) - 1000, total), 1);
  const mid = L.sleepVolumeAt(total - L.sleepFadeMs(total) / 2, total);
  ok(mid < 1 && mid > 0.05, '窗内渐弱中');
  eq(L.sleepVolumeAt(total, total), 0.05, '到时降到下限');
  ok(L.sleepVolumeAt(total * 0.99, total) < L.sleepVolumeAt(total * 0.95, total), '单调下降');
  const tick = L.sleepTickState(1000, total, 1000 + total);
  eq(tick.done, true); eq(tick.remainingMs, 0);
  eq(L.sleepTickState(0, total, 60000).fading, false);
  deep(L.SLEEP_FADE_OPTIONS, [10, 20, 30, 45]);
}

/* ---------- 听书5 跳过长停顿/标题重复 ---------- */
{
  eq(L.preprocessSpeechText('他沉默了……然后开口———继续',
    { skipLongPause: true }).text, '他沉默了，然后开口，继续');
  eq(L.preprocessSpeechText('第三章 风起\n正文开始',
    { skipTitleRepeat: true, chapterTitle: '第三章 风起' }).text, '正文开始');
  eq(L.preprocessSpeechText('第三章 风起',
    { skipTitleRepeat: true, chapterTitle: '第三章 风起' }).skip, true, '整段标题跳过');
  eq(L.preprocessSpeechText('……', { skipLongPause: true }).skip, true, '纯标点跳过');
  eq(L.preprocessSpeechText('正常一句话。', {}).skip, false);
  eq(L.preprocessSpeechText('保留……停顿', {}).text, '保留……停顿', '开关关不处理');
  eq(L.effectiveParaPauseMs({ ttsParaPauseMs: 1000, ttsSkipLongPause: true }), 300, '段间停顿封顶');
  eq(L.effectiveParaPauseMs({ ttsParaPauseMs: 1000 }), 1000);
  ok(L.voiceSwitchNote(false).includes('重新合成当前段'), '换音色如实说明');
}

/* ---------- 听书6 时间戳书签 ---------- */
{
  let r = L.addAudioBookmark([], {
    chapter: 2, paragraph: 5, chapterTitle: '风起', excerpt: '摘录', atSec: 754,
  });
  eq(r.added, true);
  r = L.addAudioBookmark(r.list, { chapter: 2, paragraph: 5, excerpt: '重复' });
  eq(r.added, false, '同位置不重复');
  eq(r.list.length, 1);
  eq(L.bookmarkLabel(r.list[0]), '第 3 章 · 风起 · 12:34');
  eq(L.formatTimestamp(3725), '1:02:05');
  const note = L.bookmarkToNote(r.list[0], '某书');
  eq(note.kind, 'note'); eq(note.chapter, 2); eq(note.excerpt, '摘录');
  ok(note.text.includes('听书书签'));
  eq(L.removeAudioBookmark(r.list, r.list[0].id).length, 0);
  eq(L.normalizeAudioBookmarks([{ chapter: 1 }, { chapter: 1 }, null]).length, 1);
}

/* ---------- 听书7 车载尺寸 / 听书8 合并统计 ---------- */
{
  const car = L.carButtonSizes(390);
  ok(car.play > car.chapter && car.chapter > car.seek, '播放钮最大');
  ok(car.play >= 120, '车载播放钮足够大');
  const now = new Date(2026, 11, 31, 12); // 周四
  const st = {
    days: { '2026-12-31': 3600, '2026-12-30': 1800, '2026-12-28': 600 },
    readDays: { '2026-12-31': 1200, '2026-12-30': 1800 },
    listenDays: { '2026-12-31': 2400, '2026-12-28': 600 },
  };
  const merged = L.mergedListenStats(st, now);
  eq(merged.today.read, 1200); eq(merged.today.listen, 2400); eq(merged.today.total, 3600);
  eq(merged.week.total, 6000, '本周周一起');
  eq(merged.week.listen, 3000);
  eq(merged.week.read + merged.week.listen, merged.week.total, '拆分对齐总计');
  eq(merged.total.listen, 3000);
  const split = stats.splitSummary(st, now);
  deep(split.week, merged.week, 'stats.splitSummary 与 listen068 同口径');
  ok(listenCenter.mergedStatsText(split, stats.formatDuration).includes('听书'));
}

/* ---------- 历史1/6 三源统一 + 去重合并 ---------- */
{
  const ph = {
    entries: [
      { type: 'book', bookId: 'b1', title: '听书一', chapter: 2, chapterTitle: '风起', updatedAt: 3000 },
      { type: 'podcast', epId: 'e1', title: '播客一', subName: '某播客', posSec: 600, durSec: 1800, updatedAt: 2000 },
      { type: 'podcast', epId: 'e1', title: '播客一', subName: '某播客', posSec: 900, durSec: 1800, updatedAt: 4000 },
    ],
    deleted: {},
  };
  const generated = [
    { id: 'g1', title: 'AI生成一期', posSec: 100, durSec: 600, updatedAt: 5000 },
    { id: 'g1', title: 'AI生成一期', posSec: 200, durSec: 600, updatedAt: 6000 },
  ];
  const unified = H.unifyHistory({ playHistory: ph, generated });
  eq(unified.length, 3, '同期去重后三条');
  deep(unified.map(e => H.entryKind(e)), ['generated', 'podcast', 'book'], '统一时间线倒序');
  eq(unified[0].playCount, 2, 'AI播客合并次数');
  eq(unified[0].posSec, 200, '保留最近进度');
  eq(unified[1].playCount, 2, '订阅播客合并次数');
  eq(H.KIND_LABEL.generated, 'AI播客');
  // 墓碑压过旧条目
  eq(H.unifyHistory({ playHistory: ph, generated,
    deleted: { 'generated:g1': 7000 } }).length, 2);
}

/* ---------- 历史2/5 分组筛选搜索 ---------- */
{
  const now = new Date(2026, 11, 31, 12).getTime(); // 周四
  const day = 86400000;
  const entries = [
    { type: 'book', bookId: 'b1', title: '三国演义', chapter: 3, updatedAt: now - 3600000 },
    { type: 'podcast', epId: 'e1', title: '财经早报', posSec: 60, durSec: 600, updatedAt: now - day },
    { type: 'generated', epId: 'g1', title: 'AI聊三国', posSec: 600, durSec: 600, finished: true, updatedAt: now - 2 * day },
    { type: 'podcast', epId: 'e2', title: '旧节目', posSec: 600, durSec: 600, updatedAt: now - 20 * day },
  ].map(e => ({ ...e, key: H.unifiedKey(e) }));
  deep(H.groupHistory(entries, now).map(g => g.label),
    ['今天', '昨天', '本周', '更早'], '今天/昨天/本周/更早');
  eq(H.filterHistory(entries, 'book').length, 1);
  eq(H.filterHistory(entries, 'podcast').length, 3, '播客含订阅+AI生成');
  eq(H.filterHistory(entries, 'unfinished').length, 2, '未听完筛选');
  eq(H.searchHistory(entries, '三国').length, 2, '搜索标题');
  eq(H.searchHistory(entries, '不存在').length, 0);
  eq(H.searchHistory(entries, '').length, 4);
}

/* ---------- 历史3 续播信息 ---------- */
{
  const b = H.resumeInfo({ type: 'book', chapter: 2, chapterTitle: '风起', ratio: 0.4 });
  eq(b.label, '第 3 章 · 风起'); eq(b.ratio, 0.4);
  ok(b.remainingText.includes('40%'));
  const p = H.resumeInfo({ type: 'podcast', posSec: 600, durSec: 1800 });
  eq(p.label, '听到 10:00 / 30:00');
  eq(p.remainingSec, 1200); ok(p.remainingText.includes('20 分钟'));
  eq(H.resumeInfo({ type: 'podcast', posSec: 1800, durSec: 1800 }).remainingText, '已听完');
  eq(H.entryRatio({ type: 'book', chapter: 1 }), null, '听书无数据不编造比例');
  eq(playHistory.entryRatio({ type: 'podcast', posSec: 300, durSec: 600 }), 0.5);
  eq(playHistory.isFinishedEntry({ type: 'podcast', posSec: 600, durSec: 600 }), true);
}

/* ---------- 历史4 批量清理 / 历史7 周时长 / 历史8 自动接队列 ---------- */
{
  const now = Date.now(); const day = 86400000;
  const entries = [
    { type: 'podcast', epId: 'old-done', title: '旧已听完', posSec: 600, durSec: 600, updatedAt: now - 10 * day },
    { type: 'podcast', epId: 'old-unfin', title: '旧未听完', posSec: 60, durSec: 600, updatedAt: now - 10 * day },
    { type: 'book', bookId: 'new', title: '新书', chapter: 1, updatedAt: now - day },
  ].map(e => ({ ...e, key: H.unifiedKey(e) }));
  const plan = H.batchCleanupPlan(entries, { beforeDays: 7, now, keepUnfinished: true });
  deep(plan.remove.map(e => e.title), ['旧已听完'], '只清旧且已听完');
  eq(plan.keep.length, 2);
  eq(H.batchCleanupPlan(entries, { beforeDays: 0, now, keepUnfinished: false }).remove.length, 3);

  const thu = new Date(2026, 11, 31, 12);
  const st = { days: {}, listenDays: {
    '2026-12-31': 600, '2026-12-29': 1200, '2026-12-27': 9999, // 27日是上周日
  } };
  eq(H.weekListenSeconds(st, thu), 1800, '本周收听周一起算');
  eq(H.todayListenSeconds(st, thu), 600);

  eq(H.continueQueue(entries, false).length, 0, '开关关队列为空（真不自动接）');
  const queue = H.continueQueue(entries, true);
  eq(queue.length, 2, '未听完入队');
  eq(queue[0].title, '新书', '最近收听先接');
  eq(H.nextInQueue(entries, queue[0].key, true).title, '旧未听完', '播完接下一期');
  eq(H.nextInQueue(entries, null, false), null, '开关关不接');
}

console.log('v068b: ' + n + ' assertions passed');
