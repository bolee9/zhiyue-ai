'use strict';
/* 同步迁移步骤 1-2 单测：v1 纯逻辑映射/diff/apply/引擎解析 */
const assert = require('assert');
const {
  buildChanges, diffChanges, applyChangesToBooks, resolveSyncEngine, changeKey,
} = require('../src/core/syncV1Core');

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };

const book = {
  id: 'book_1', fingerprint: 'fp1', title: '认知觉醒', author: '周岭',
  format: 'epub', chapters: 2, chars: 126000, category: '成长',
  chapterParas: [10, 10], totalParas: 20,
  addedAt: 1000, lastReadAt: 2000, pinned: true, finished: false,
  progress: { chapter: 1, paragraph: 0, updatedAt: 5000 },
  listenProgress: { chapter: 0, paragraph: 5, updatedAt: 6000 },
  bookmarks: [{ chapter: 1, paragraph: 2, at: 4000, excerpt: '摘录' }],
  notes: [{ id: 'note_1', kind: 'note', chapter: 1, paragraph: 2, text: '想法', excerpt: '原文', at: 4500 }],
};
const settings = { fontSize: 20, aiApiKey: 'SECRET', ttsToken: 'TOK', settingsUpdatedAt: 7000 };
const extras = {
  vocab: [{ id: 'v1', word: 'apple', meaning: '苹果', reps: 2, dueAt: 8000, at: 3000 }],
  podcastSubs: [{ url: 'https://x/feed.xml', name: '播客A', coverUrl: 'c' }],
  podcastProgress: { ep1: { posSec: 120, durSec: 600, done: false, updatedAt: 6500 } },
  stats: { days: { '2026-12-28': 1800 } },
  aiChats: { book_1: [{ role: 'user', content: '问', at: 6600 }], __general__: [{ role: 'assistant', content: '答', at: 6700 }] },
};

const changes = buildChanges([book], settings, extras, 9999);
const byTable = t => changes.filter(c => c.table === t);
ok(byTable('books').length === 1 && byTable('books')[0].id === 'book:fp1', '书映射 books');
ok(byTable('books')[0].pinned === 1 && byTable('books')[0].shelf_category === '成长', '书列字段');
ok(byTable('reading_progress').length === 2, '阅读/听书进度两行');
ok(byTable('reading_progress').find(c => c.mode === 'read').percent === 0.5, 'percent 由 chapterParas 计算');
ok(byTable('reading_progress').find(c => c.mode === 'listen').offset === 5, '听书进度独立行');
ok(byTable('notes').length === 2 && byTable('notes').some(c => c.type === 'bookmark'), '笔记+书签进 notes 表 type 区分');
ok(byTable('notes').find(c => c.type === 'note').id === 'note:fp1:note_1', '笔记 id 与旧墓碑可对照');
ok(byTable('user_settings')[0].payload.fontSize === 20, '设置白名单');
ok(!JSON.stringify(changes).includes('SECRET') && !JSON.stringify(changes).includes('TOK'), '密钥不进载荷');
ok(byTable('vocab')[0].review_stage === 2 && byTable('vocab')[0].next_review_at === 8000, '生词映射');
ok(byTable('podcast_subs')[0].feed_url === 'https://x/feed.xml', '播客订阅映射');
ok(byTable('podcast_progress')[0].position_sec === 120, '播客进度映射');
ok(byTable('reading_stats')[0].read_seconds === 1800, '统计映射');
ok(byTable('ai_chats').length === 2 && byTable('ai_chats').some(c => c.book_id === null), 'AI 对话映射（通用问答 book_id 空）');
ok(buildChanges([], null, { aiChats: { b: Array.from({ length: 300 }, (_, i) => ({ role: 'user', content: 'm' + i, at: i })) } }, 1)
  .filter(c => c.table === 'ai_chats').length === 200, 'AI 对话只同步近 200 条/书');
ok(buildChanges([], null, { ...extras, aiChatSync: false }, 1)
  .filter(c => c.table === 'ai_chats').length === 0, '后台开关可关 AI 对话同步');

// diff：无变化零推送 / 删除墓碑 / 载荷变化
const base = {}; const basePayloads = {};
for (const c of changes) { base[changeKey(c)] = c.updated_at; basePayloads[changeKey(c)] = c; }
let diff = diffChanges(base, changes, {}, 10000, basePayloads);
ok(diff.toPush.length === 0 && diff.tombstones.length === 0, '无变化零推送');
const withoutNote = changes.filter(c => !(c.table === 'notes' && c.type === 'note'));
diff = diffChanges(base, withoutNote, {}, 10000, basePayloads);
ok(diff.tombstones.length === 1 && diff.tombstones[0].table === 'notes' &&
  diff.tombstones[0].deleted_at === 10000, '删笔记生成 v1 墓碑');
diff = diffChanges(base, withoutNote, { [changeKey(diff.tombstones[0])]: 10000 }, 11000, basePayloads);
ok(diff.tombstones.length === 0, '已知墓碑不重复生成');

// apply：占位书/进度/笔记/设置/extras
const localByKey = {}; for (const c of changes) localByKey[changeKey(c)] = c;
let applied = applyChangesToBooks([], changes, {}, {}, {});
ok(applied.books.length === 1 && applied.books[0].syncedOnly === true, '远端书建占位');
ok(applied.books[0].progress.chapter === 1 && applied.books[0].listenProgress.paragraph === 5, '双进度应用');
ok(applied.books[0].notes.length === 1 && applied.books[0].bookmarks.length === 1, '笔记书签应用');
ok(applied.settingsPatch.fontSize === 20, '设置补丁');
ok(applied.extrasPatch.stats.days['2026-12-28'] === 1800, '统计应用');
ok(applied.extrasPatch.vocab.length === 1 && applied.extrasPatch.podcastSubs.length === 1, '生词/播客应用');
ok(applied.extrasPatch.podcastProgress.ep1.posSec === 120, '播客进度应用');
ok(applied.extrasPatch.aiChats.book_1.length === 1, 'AI 对话应用');

// LWW：旧进度不覆盖；删书墓碑；orphans
const oldProg = { table: 'reading_progress', id: 'progress:book:fp1:read', book_id: 'book:fp1', mode: 'read', chapter_index: 0, offset: 0, percent: 0, updated_at: 1000, deleted_at: null };
applied = applyChangesToBooks([book], [oldProg], localByKey, base, extras);
ok(applied.books[0].progress.chapter === 1, '旧进度不覆盖新进度');
const bookTomb = { ...byTable('books')[0], updated_at: 20000, deleted_at: 20000 };
applied = applyChangesToBooks([book], [bookTomb], localByKey, base, extras);
ok(applied.books.length === 0 && applied.deletedBookFps[0] === 'fp1', '删书墓碑传播');
const orphan = { table: 'notes', id: 'note:fpX:n9', book_id: 'book:fpX', type: 'note', chapter_index: 0, paragraph: 0, quote: '', content: 'x', extra: { id: 'n9', fingerprint: 'fpX', text: 'x' }, updated_at: 20000, deleted_at: null };
applied = applyChangesToBooks([book], [orphan], localByKey, base, extras);
ok(applied.orphans.length === 1, '找不到书进 orphans');

// 笔记双改保留两份
const noteRemote = { ...byTable('notes').find(c => c.type === 'note'), updated_at: 9500, content: 'B版', extra: { ...book.notes[0], fingerprint: 'fp1', text: 'B版' } };
const localNoteChange = { ...byTable('notes').find(c => c.type === 'note'), updated_at: 9000, content: 'A版', extra: { ...book.notes[0], fingerprint: 'fp1', text: 'A版' } };
applied = applyChangesToBooks([book], [noteRemote],
  { ...localByKey, [changeKey(noteRemote)]: localNoteChange },
  { ...base, [changeKey(noteRemote)]: 4500 }, extras);
ok(applied.books[0].notes.length === 2, '笔记双改保留两份: ' + applied.books[0].notes.length);

// 统计取大
const statsRemote = { table: 'reading_stats', id: 'stats:2026-12-28', date: '2026-12-28', read_seconds: 3600, listen_seconds: 0, chars_read: 0, updated_at: 20000, deleted_at: null };
applied = applyChangesToBooks([book], [statsRemote], localByKey, base, extras);
ok(applied.extrasPatch.stats.days['2026-12-28'] === 3600, '统计取较大值');

// 引擎解析：默认 legacy / 后台灰度 / 远程回退 / 本地开关
ok(resolveSyncEngine({}, null) === 'legacy', '默认 legacy');
ok(resolveSyncEngine({}, { featureFlags: { syncV1: true } }) === 'v1', '后台开切 v1');
ok(resolveSyncEngine({ syncEngine: 'v1' }, { featureFlags: { syncV1: false } }) === 'legacy', '后台关远程回退');
ok(resolveSyncEngine({ syncEngine: 'v1' }, { featureFlags: {} }) === 'v1', '本地开关生效');
ok(resolveSyncEngine({ syncEngine: 'legacy' }, null) === 'legacy', '本地 legacy');

console.log('sync-v1.test.js: ' + n + ' 项断言全部通过');
