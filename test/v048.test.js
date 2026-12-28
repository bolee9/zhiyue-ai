'use strict';
/** v0.4.8：语音播报独立成块——听书/阅读进度独立保存、同步开关、听书书架排序 */
const assert = require('assert');
const {
  resolveReadStart, resolveListenStart, listenProgressPatch, readProgressPatch,
  listenProgressRatio, listenProgressText, recentListenBooks, listenShelfBooks, samePos,
} = require('../src/core/listen');
const { buildRecords, applyRemoteToBooks } = require('../src/core/syncCore');

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };
const eq = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); n++; };

const book = {
  id: 'b1', fingerprint: 'fp1', title: '测试书', chapters: 10,
  chapterParas: [10, 10, 10], totalParas: 30,
  progress: { chapter: 1, paragraph: 3, updatedAt: 100 },
  listenProgress: { chapter: 2, paragraph: 5, updatedAt: 200 },
  lastListenAt: 200, lastReadAt: 100,
};

// 起步位置：阅读永远读 progress；听书默认读 listenProgress，同步开跟随阅读
eq(resolveReadStart(book), { chapter: 1, paragraph: 3 }, '阅读从阅读进度起步');
eq(resolveListenStart(book, false), { chapter: 2, paragraph: 5 }, '听书从独立听书进度起步');
eq(resolveListenStart(book, true), { chapter: 1, paragraph: 3 }, '同步开听书跟随阅读');
// 旧书无 listenProgress：首次听书从阅读进度起步（迁移兼容）
const old = { progress: { chapter: 4, paragraph: 2 } };
eq(resolveListenStart(old, false), { chapter: 4, paragraph: 2 }, '旧书首次听书接阅读进度');
eq(resolveListenStart({}, false), { chapter: 0, paragraph: 0 }, '新书从头听');
eq(resolveReadStart(null), { chapter: 0, paragraph: 0 }, '空书阅读从头');

// 互不覆盖：同步关时听书补丁不含 progress，阅读补丁不含 listenProgress
const lp = listenProgressPatch({ chapter: 3, paragraph: 1 }, false, 300);
eq(lp.listenProgress, { chapter: 3, paragraph: 1, updatedAt: 300 }, '听书补丁写听书进度');
ok(!('progress' in lp), '同步关：听书不覆盖阅读进度');
ok(lp.lastListenAt === 300 && !('lastReadAt' in lp), '同步关：听书不动 lastReadAt');
const rp = readProgressPatch({ chapter: 0, paragraph: 7 }, false, 400);
eq(rp.progress, { chapter: 0, paragraph: 7, updatedAt: 400 }, '阅读补丁写阅读进度');
ok(!('listenProgress' in rp), '同步关：阅读不覆盖听书进度');

// 同步开：双写
const lpSync = listenProgressPatch({ chapter: 3, paragraph: 1 }, true, 300);
eq(lpSync.progress, { chapter: 3, paragraph: 1, updatedAt: 300 }, '同步开：听书同步写阅读');
const rpSync = readProgressPatch({ chapter: 0, paragraph: 7 }, true, 400);
eq(rpSync.listenProgress, { chapter: 0, paragraph: 7, updatedAt: 400 }, '同步开：阅读同步写听书');

// 模拟独立推进：听书前进后阅读位置不变，反之亦然
let sim = { ...book };
sim = { ...sim, ...listenProgressPatch({ chapter: 2, paragraph: 9 }, false, 500) };
eq(resolveReadStart(sim), { chapter: 1, paragraph: 3 }, '听书推进后阅读位置不变');
sim = { ...sim, ...readProgressPatch({ chapter: 1, paragraph: 8 }, false, 600) };
eq(resolveListenStart(sim, false), { chapter: 2, paragraph: 9 }, '阅读翻页后听书位置不变');

// 百分比/文案
ok(Math.abs(listenProgressRatio(book) - 25 / 30) < 1e-9, '听书百分比按段落精确');
ok(listenProgressText(book).includes('第 3 章'), '听书文案含章节');
ok(listenProgressText({}) === '未听过', '未听过文案');

// 最近收听 / 听书书架排序（syncedOnly 排除）
const books = [
  { id: 'a', lastListenAt: 10, listenProgress: { chapter: 0, paragraph: 1 } },
  { id: 'b', lastListenAt: 30, listenProgress: { chapter: 1, paragraph: 0 } },
  { id: 'c', lastReadAt: 99 },
  { id: 'd', lastListenAt: 50, syncedOnly: true },
];
eq(recentListenBooks(books).map(b => b.id), ['b', 'a'], '最近收听倒序且排除占位书');
eq(listenShelfBooks(books).map(b => b.id), ['b', 'a', 'c'], '听书书架最近听优先');

// 云同步：progress 记录带听书字段，远端应用后两条进度各自还原
const records = buildRecords([book], { syncReadListenProgress: true }, 1000);
const prog = records.find(r => r.kind === 'progress');
ok(prog && prog.payload.listenChapter === 2 && prog.payload.listenParagraph === 5,
  '同步记录含听书进度');
ok(prog.payload.chapter === 1 && prog.payload.paragraph === 3, '同步记录含阅读进度');
const local = [{ ...book, progress: { chapter: 0, paragraph: 0 }, listenProgress: null, notes: [], bookmarks: [] }];
const applied = applyRemoteToBooks(local, records, {}, {});
eq(applied.books[0].progress.chapter, 1, '远端阅读进度还原');
eq(applied.books[0].listenProgress, { chapter: 2, paragraph: 5, updatedAt: prog.updated_at },
  '远端听书进度独立还原');

ok(samePos({ chapter: 1, paragraph: 2 }, { chapter: 1, paragraph: 2 }), 'samePos 相等');
ok(!samePos({ chapter: 1, paragraph: 2 }, { chapter: 1, paragraph: 3 }), 'samePos 不等');

console.log('v048 listen tests passed:', n);
