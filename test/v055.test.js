'use strict';
const assert = require('assert');
const pg = require('../src/core/podcastGen');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const chapters = [
  { title: '封面', paragraphs: ['书名'] },
  { title: '图书在版编目（CIP）数据', paragraphs: ['x'.repeat(200)] },
  { title: '目录', paragraphs: ['第一章 第二章 '.repeat(30)] },
  { title: '第一章 真正开始', paragraphs: ['正文内容。'.repeat(80)] },
  { title: '第二章 继续', paragraphs: ['更多正文。'.repeat(80)] },
  { title: '章节', paragraphs: ['占位'] },
  { title: '第二章 继续', paragraphs: ['短'] },
];
const list = pg.selectableChapters(chapters);
ok(list[0].filtered && list[1].filtered && list[2].filtered, 'CIP/目录/封面过滤');
ok(!list[3].filtered && !list[4].filtered, '正文章不过滤');
ok(list[5].filtered, '占位章过滤');
ok(pg.firstContentChapterIndex(chapters) === 3, '默认第一篇正文');
ok(pg.filterChaptersByQuery(list, '真正').length === 1, '搜索过滤');
ok(pg.filterChaptersByQuery(list, '5').length >= 1, '序号搜索');
ok(pg.chapterRangeLabel([3, 4, 5], chapters) === '第4～6章', '连续章标签');
ok(pg.chapterRangeLabel([0, 2], chapters) === '第1、3章', '跳选标签');
ok(pg.chapterRangeLabel([3], chapters).includes('真正开始'), '单章标签');
const multi = pg.buildMultiChapterPrompt('书', [
  { title: '一', text: 'a'.repeat(20000) }, { title: '二', text: 'b'.repeat(20000) }]);
ok(multi.length < 16000 && multi.includes('JSON'), '多章Prompt预算截断');
const many = Array.from({ length: 60 }, (_, i) => ({
  title: '第' + (i + 1) + '章', paragraphs: ['内容'.repeat(500)] }));
const batches = pg.planDigestBatches(many);
ok(batches.length <= 12 && batches.flat().length === 60, '整书分批上限12覆盖全书');
ok(pg.buildDigestPrompt('书', batches[0]).includes('要点'), '要点Prompt');
ok(pg.buildWholeBookPrompt('书', ['要点1']).includes('1800'), '全书精华字数（v0.6.8 时长目标）');
ok(pg.estimateGenCost('whole', 60, 12).aiCalls === 13, '费用估算调用次数');
ok(pg.estimateGenCost('multi', 3).hint.includes('计费'), '费用提示');
console.log('v055 ok', n, 'assertions');
// 追加四项
const pagination = require('../src/core/pagination');
const ai = require('../src/core/ai');
ok(pagination.snapPageOffset(-60, 0) === 'next' && pagination.snapPageOffset(60, 0) === 'prev' &&
   pagination.snapPageOffset(-10, 0) === 'stay', '松手吸附整页/回正不停中间');
const sse = ai.parseSseChunk('data: {"choices":[{"delta":{"content":"你好"}}]}\ndata: {"choices":[{"delta":{"content":"世界"}}]}\ndata: [DONE]\ndata: {"cho');
ok(sse.deltas.join('') === '你好世界' && sse.rest.includes('cho'), 'SSE增量解析+半行保留');
// 小标题孤行：构造标题恰落页尾
const paras = ['正文。'.repeat(60), '一、小标题', '后续正文。'.repeat(60)];
const pages = pagination.paginateChapter(paras, { charsPerLine: 20, linesPerPage: 10, paraGapLines: 0 });
const headPage = pages.findIndex(pg2 => pg2.items.some(it => it.para === 1));
ok(headPage >= 0 && pages[headPage].items.some(it => it.para === 2), '小标题不孤行页尾带正文');
console.log('v055 extra ok');
const syncCore = require('../src/core/syncCore');
const trashItems = [
  { id: 'book:fp1', kind: 'book', title: '书A' },
  { id: 'progress:fp1', kind: 'progress', title: '' },
  { id: 'settings', kind: 'settings' },
  { id: 'note:fp1:1', kind: 'note', title: '摘录' },
  { id: 'bookmark:fp1:2:3:4', kind: 'bookmark' },
  { table: 'vocab', id: 'vocab:1', title: 'word' },
  { table: 'reading_progress', id: 'progress:b:read' },
  { table: 'ai_chats', id: 'chat:1' },
];
ok(syncCore.visibleTrashItems(trashItems).length === 4, '回收站过滤progress/settings/ai');
ok(syncCore.trashTypeLabel(trashItems[0]) === '书籍' &&
   syncCore.trashTypeLabel(trashItems[3]) === '笔记' &&
   syncCore.trashTypeLabel(trashItems[4]) === '书签' &&
   syncCore.trashTypeLabel(trashItems[5]) === '生词', '回收站类型标签');
console.log('v055 trash ok');
const fileSync = require('../src/core/fileSync');
const fb = [
  { id: '1', fingerprint: 'aaa', title: 'A' },
  { id: '2', fingerprint: 'bbb', title: 'B', syncedOnly: true, r2FileKey: 'users/u/bbb.json' },
  { id: '3', fingerprint: 'ccc', title: 'C', syncedOnly: true },
];
ok(fileSync.planUploads(fb, []).length === 1, '上传计划只本地书');
ok(fileSync.planUploads(fb, ['aaa']).length === 0, '已同步跳过上传');
ok(fileSync.planDownloads(fb).length === 1, '下载计划占位带key');
let q = fileSync.enqueueRetry([], { fp: 'aaa', action: 'upload', error: '断网' }, 1);
q = fileSync.enqueueRetry(q, { fp: 'aaa', action: 'upload', error: '断网' }, 2);
ok(q.length === 1 && q[0].attempts === 2, '重试队列合并计数');
ok(fileSync.dequeueRetry(q, 'aaa', 'upload').length === 0, '成功出队');
ok(fileSync.fileSyncStatusText({ phase: 'done', uploaded: 2, deduped: 1, downloaded: 3 }).includes('下载 3'), '状态文案');
console.log('v055 filesync ok');
