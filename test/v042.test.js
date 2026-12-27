'use strict';
/* v0.4.2 单测：词典/生词本/AI解析/导图金句SVG/睡前护眼提醒/有声书分集/书源更新 */
const assert = require('assert');
const { lookupWord } = require('../src/core/dict');
const {
  addVocab, reviewVocab, dueVocab, parseQuiz, parseRoleSegments, assignRoleVoices,
  parseOutline, mindmapSvg, quoteCardSvg, sleepFade, eyeCareDue, nextReminderAt,
  audiobookPlan, mergeSourceUpdates, BUILTIN_SOURCE_UPDATES,
} = require('../src/core/advanced');

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };

// 词典
ok(lookupWord('book').meaning.includes('书'), '离线词典 book');
ok(lookupWord('Books').meaning.includes('书'), '词形还原 Books');
ok(lookupWord('之').meaning.length > 0, '汉字释义');
ok(lookupWord('zzqxw') === null, '未收录返回 null 不假装');

// 生词本
let vocab = addVocab([], { word: 'wisdom', meaning: '智慧' }, 1000);
vocab = addVocab(vocab, { word: 'wisdom', meaning: '智慧' }, 2000);
ok(vocab.length === 1, '生词去重');
ok(dueVocab(vocab, 1000).length === 1, '新词立即可复习');
const reviewed = reviewVocab(vocab[0], 2, 1000);
ok(reviewed.intervalDays === 1 && reviewed.dueAt === 1000 + 86400000, '认识后 1 天后复习');
const forgot = reviewVocab(reviewed, 0, 5000);
ok(forgot.reps === 0 && forgot.dueAt === 5000, '不认识立即重学');

// AI 解析
const quiz = parseQuiz('```json\n[{"q":"主角去了哪里？","options":["城镇","村庄"],"answer":0,"explain":"原文"}]\n```');
ok(quiz.length === 1 && quiz[0].answer === 0, '小测 JSON 解析');
const segs = parseRoleSegments('[{"role":"旁白","text":"夜深了。"},{"role":"李四","text":"走吧。"}]');
ok(segs.length === 2 && segs[1].role === '李四', '角色标注解析');
const voiceMap = assignRoleVoices(segs,
  [{ id: 'v1' }, { id: 'v2' }, { id: 'v3' }], 'v1');
ok(voiceMap['旁白'] === 'v1' && voiceMap['李四'] !== 'v1', '角色音色分配');
let quizErr = '';
try { parseQuiz('没有题目'); } catch (e) { quizErr = e.message; }
ok(quizErr.length > 0, '小测格式异常明确报错');

// 导图/金句 SVG
const tree = parseOutline('- 主题\n  - 分支一\n    - 细节\n  - 分支二', '本章');
ok(tree.children.length === 1 && tree.children[0].children.length === 2, '大纲解析');
const svg = mindmapSvg(tree);
ok(svg.startsWith('<svg') && svg.includes('分支一'), '导图 SVG');
const card = quoteCardSvg('山重水复疑无路，柳暗花明又一村。', '游山西村', '陆游');
ok(card.startsWith('<svg') && card.includes('游山西村'), '金句卡片 SVG');
ok(!quoteCardSvg('<script>', 'x').includes('<script>'), 'SVG 转义防注入');

// 睡前/护眼/提醒
ok(sleepFade(0).volume === 1 && sleepFade(1).volume <= 0.1, '睡前渐弱');
ok(sleepFade(1).dim > 0.5 && sleepFade(1).speedFactor < 0.8, '睡前调暗渐慢');
ok(eyeCareDue(0, 30, 31 * 60000) && !eyeCareDue(0, 30, 10 * 60000), '护眼到期判定');
const now = new Date(2026, 11, 28, 22, 0).getTime();
const next = new Date(nextReminderAt(21, 0, now));
ok(next.getDate() === 29 && next.getHours() === 21, '每日提醒顺延次日');

// 有声书分集
const plan = audiobookPlan({ chapters: [
  { title: '第一章', paragraphs: ['a'.repeat(4000), 'b'.repeat(4000)] },
  { title: '第二章', paragraphs: ['短'] },
] }, 6000);
ok(plan.length === 3, '长章分集: ' + plan.map(e => e.title).join(','));
ok(plan[2].title === '第二章', '单集不加后缀');

// 书源更新合并
const merged = mergeSourceUpdates(
  [{ id: 'custom-gutenberg-zh', name: '已有', kind: 'opds', url: BUILTIN_SOURCE_UPDATES[0].url }],
  BUILTIN_SOURCE_UPDATES);
ok(merged.added === 2 && merged.sources.length === 3, '书源更新去重导入');

console.log(`v042.test.js 全部通过（${n} 项断言）`);
