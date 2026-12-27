'use strict';
/* v0.4.0 单测：账号同步（冲突合并/墓碑传播/增量 diff/密码哈希） */
const assert = require('assert');
const {
  buildRecords, diffLocal, mergeRecord, applyRemoteToBooks,
  settingsPayload, isTrashExpired,
} = require('../src/core/syncCore');

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };

const book = {
  id: 'book_1', fingerprint: 'fp1', title: '认知觉醒', author: '周岭',
  format: 'epub', chapters: 18, chars: 126000, category: '成长',
  addedAt: 1000, lastReadAt: 2000, pinned: false, finished: false,
  progress: { chapter: 3, paragraph: 12, updatedAt: 5000 },
  bookmarks: [{ chapter: 3, paragraph: 12, at: 4000, excerpt: '摘录' }],
  notes: [{ id: 'note_1', kind: 'note', chapter: 3, paragraph: 12, text: '想法', at: 4500 }],
};
const settings = { fontSize: 20, theme: 'paper', aiApiKey: 'SECRET', settingsUpdatedAt: 6000 };

// buildRecords + 密钥不进同步
const records = buildRecords([book], settings, 9999);
ok(records.length === 5, '记录数 book/progress/note/bookmark/settings: ' + records.length);
ok(!JSON.stringify(records).includes('SECRET'), 'AI Key 不进同步载荷');
ok(settingsPayload(settings).fontSize === 20, '设置载荷含字号');

// diffLocal：无变化不推送；本地删除生成墓碑；载荷变化推送
const base = {}; const basePayloads = {};
for (const r of records) { base[r.id] = r.updated_at; basePayloads[r.id] = r.payload; }
let diff = diffLocal(base, records, {}, 10000, basePayloads);
ok(diff.toPush.length === 0 && diff.tombstones.length === 0, '无变化零推送');

const withoutNote = records.filter(r => r.kind !== 'note');
diff = diffLocal(base, withoutNote, {}, 10000, basePayloads);
ok(diff.tombstones.length === 1 && diff.tombstones[0].deleted_at === 10000, '删笔记生成墓碑');
ok(diff.tombstones[0].payload.text === '想法', '墓碑保留 payload 供回收站恢复');
diff = diffLocal(base, withoutNote, { [diff.tombstones[0].id]: 10000 }, 11000, basePayloads);
ok(diff.tombstones.length === 0, '已知墓碑不重复生成');

const recategorized = records.map(r => r.kind === 'book'
  ? { ...r, payload: { ...r.payload, category: '心理学' } } : r);
diff = diffLocal(base, recategorized, {}, 10000, basePayloads);
ok(diff.toPush.length === 1 && diff.toPush[0].kind === 'book', '改分类（载荷变化）触发推送');

// mergeRecord：新者胜 / 墓碑防复活 / 笔记冲突保留两份
const local = { id: 'progress:fp1', kind: 'progress', payload: { chapter: 3 }, updated_at: 5000, deleted_at: null };
ok(mergeRecord(local, { ...local, payload: { chapter: 5 }, updated_at: 7000 }, 5000).action === 'apply', '远端新进度胜出');
ok(mergeRecord(local, { ...local, payload: { chapter: 1 }, updated_at: 3000 }, 5000).action === 'keep', '远端旧进度不覆盖');
ok(mergeRecord(local, { ...local, payload: null, updated_at: 8000, deleted_at: 8000 }, 5000).action === 'apply', '墓碑删除生效');
ok(mergeRecord({ ...local, deleted_at: 8000, updated_at: 8000 },
  { ...local, updated_at: 6000 }, 5000).action === 'keep', '旧设备数据不能复活已删除记录');

const noteLocal = { id: 'note:fp1:note_1', kind: 'note', payload: { id: 'note_1', text: 'A版' }, updated_at: 9000, deleted_at: null };
const noteRemote = { ...noteLocal, payload: { id: 'note_1', text: 'B版' }, updated_at: 9500 };
const conflict = mergeRecord(noteLocal, noteRemote, 4500);
ok(conflict.action === 'keepBoth' && conflict.extra.payload.text === 'B版', '笔记双方改过保留两份');
ok(mergeRecord(noteLocal, noteRemote, 9000).action === 'apply', '仅远端改过则直接应用');

// applyRemoteToBooks：新书占位 / 进度笔记应用 / 删除传播 / 孤儿
const localById = {}; for (const r of records) localById[r.id] = r;
let applied = applyRemoteToBooks([], records, {}, {});
ok(applied.books.length === 1 && applied.books[0].syncedOnly === true, '远端书建占位');
ok(applied.books[0].progress.chapter === 3, '占位书带进度');
ok(applied.books[0].notes.length === 1 && applied.books[0].bookmarks.length === 1, '占位书带笔记书签');
ok(applied.settingsPatch && applied.settingsPatch.fontSize === 20, '设置补丁应用');

const bookTomb = { id: 'book:fp1', kind: 'book', payload: records[0].payload, updated_at: 20000, deleted_at: 20000 };
applied = applyRemoteToBooks([book], [bookTomb], localById, base);
ok(applied.books.length === 0 && applied.deletedBookFps[0] === 'fp1', '删书墓碑传播到本地');

const noteTomb = { id: 'note:fp1:note_1', kind: 'note', payload: null, updated_at: 20000, deleted_at: 20000 };
applied = applyRemoteToBooks([book], [noteTomb], localById, base);
ok(applied.books[0].notes.length === 0, '无 payload 笔记墓碑也能删除');

const orphanNote = { id: 'note:fpX:note_9', kind: 'note', payload: { id: 'note_9', fingerprint: 'fpX', text: 'x' }, updated_at: 20000, deleted_at: null };
applied = applyRemoteToBooks([book], [orphanNote], localById, base);
ok(applied.orphans.length === 1, '找不到书的记录进孤儿待应用');

ok(isTrashExpired(Date.now() - 31 * 24 * 3600 * 1000, Date.now()), '回收站 30 天过期');
ok(!isTrashExpired(Date.now() - 1000, Date.now()), '回收站未过期保留');

// Worker 密码哈希（WebCrypto，与 Cloudflare 运行时同 API）
(async () => {
  const worker = await import('../sync-worker/worker.js');
  const { hashPassword, verifyPassword, validEmail } = worker.__test;
  const salt = 'aabbccddeeff00112233445566778899';
  const hash = await hashPassword('correct horse battery', salt);
  ok(hash !== 'correct horse battery' && hash.length === 64, '密码哈希非明文');
  ok(await verifyPassword('correct horse battery', salt, hash), '正确密码验证通过');
  ok(!(await verifyPassword('wrong password', salt, hash)), '错误密码验证失败');
  const hash2 = await hashPassword('correct horse battery', '00112233445566778899aabbccddeeff');
  ok(hash !== hash2, '不同盐产生不同哈希');
  ok(validEmail('a@b.com') && !validEmail('not-an-email'), '邮箱格式校验');
  console.log('sync.test.js: ' + n + ' 项断言全部通过');
})().catch(e => { console.error(e); process.exit(1); });
