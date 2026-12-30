'use strict';
/** v0.6.8 AI 助手九项单测：core/ai068 纯逻辑全覆盖 + ai.js usage + AiScreen 接线断言。
 * 1 出处锚点 2 上下文范围 3 追问建议 4 token/月累计 5 模型候选
 * 6 历史搜索导出 7 语音朗读清洗 8 小测错题间隔复习 9 提示词模板 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const a = require('../src/core/ai068');
const ai = require('../src/core/ai');

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (x, y, m) => { assert.strictEqual(x, y, m); n++; };
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

const content = {
  chapters: [
    { title: '第一章', paragraphs: ['甲段内容', '乙段内容', '\u0001IMG:pic.png', '丙段内容'] },
    { title: '第二章', paragraphs: ['丁段内容', '戊段内容'] },
  ],
};
const paraCounts = content.chapters.map(c => c.paragraphs.length);

/* ---- 1 出处锚点：解析/去重/越界丢弃/没给不编造 ---- */
let r = a.parseAssistantReply(
  '作者认为甲【出处：第1章·第1段】，又补充丙【出处：第1章·第4段】，重引甲【出处：第1章·第1段】。',
  { chapterParaCounts: paraCounts });
eq(r.citations.length, 2, '锚点去重');
eq(r.citations[0].chapter, 0); eq(r.citations[0].paragraph, 0);
eq(r.citations[1].paragraph, 3);
eq(r.citations[0].label, '第1章·第1段');
ok(!r.displayText.includes('出处'), '正文去掉锚点标记');
ok(r.displayText.includes('作者认为甲，'), '锚点去除后标点贴合: ' + r.displayText);
r = a.parseCitations('假出处【出处：第9章·第99段】和真出处【出处：第2章·第2段】',
  { chapterParaCounts: paraCounts });
eq(r.citations.length, 1, '越界锚点丢弃不造假');
eq(r.citations[0].chapter, 1);
r = a.parseAssistantReply('这段回答没有任何锚点。', { chapterParaCounts: paraCounts });
eq(r.citations.length, 0, '模型没给锚点就不显示假出处');
eq(a.citationLabel(2, 11), '第3章·第12段');
ok(a.answerFormatInstruction(true).includes('【出处：第X章·第Y段】'), '有原文时要求锚点');
ok(!a.answerFormatInstruction(false).includes('出处锚点，格式'), '无原文不要求锚点防编造');

/* ---- 3 追问建议：解析 3 条/去重封顶/没给为空 ---- */
r = a.parseAssistantReply('正文回答。\n【追问建议】\n1. 为什么？\n2. 有例子吗？\n3. 怎么应用？\n4. 第四条不要');
eq(r.followUps.length, 3, '追问最多3条');
eq(r.followUps[0], '为什么？');
eq(r.displayText, '正文回答。', '追问块不进正文');
r = a.parseFollowUps('正文\n追问建议：\n- 问题一？\n- 问题一？\n- 问题二？');
eq(r.followUps.length, 2, '追问去重');
r = a.parseFollowUps('只有正文，没有追问块。');
eq(r.followUps.length, 0, '没给追问不编造');
eq(r.displayText, '只有正文，没有追问块。');
r = a.parseAssistantReply('观点【出处：第1章·第2段】。\n【追问建议】\n1. 追问一？',
  { chapterParaCounts: paraCounts });
eq(r.citations.length, 1); eq(r.followUps.length, 1);
eq(r.displayText, '观点。', '锚点+追问同时剥离');

/* ---- 2 上下文范围：三范围组装真不同 ---- */
const highlights = [
  { kind: 'highlight', chapter: 0, paragraph: 1, excerpt: '乙段内容', text: '' },
  { kind: 'note', chapter: 1, paragraph: 0, excerpt: '丁段内容', text: '我的想法' },
];
const chCtx = a.buildScopedContext({ scope: 'chapter', content, chapter: 0, paragraph: 0, highlights });
const bkCtx = a.buildScopedContext({ scope: 'book', content, chapter: 0, paragraph: 0, highlights });
const hlCtx = a.buildScopedContext({ scope: 'highlights', content, chapter: 0, paragraph: 0, highlights });
ok(chCtx.contextText.includes('【第1章·第1段】甲段内容'), '本章带编号锚点');
ok(!chCtx.contextText.includes('丁段内容'), '本章不混入其他章');
ok(!chCtx.contextText.includes('IMG:'), '图片段不进上下文');
ok(bkCtx.contextText.includes('全书目录') && bkCtx.contextText.includes('丁段内容'),
  '全书含目录与各章节选');
ok(hlCtx.contextText.includes('【第1章·第2段】乙段内容'), '划线带真实锚点');
ok(hlCtx.contextText.includes('我的想法'), '划线含笔记');
ok(!hlCtx.contextText.includes('甲段内容'), '划线不混入未划线段落');
ok(chCtx.contextText !== bkCtx.contextText && bkCtx.contextText !== hlCtx.contextText,
  '切换范围真改变发送内容');
eq(a.buildScopedContext({ scope: 'highlights', content, highlights: [] }).emptyReason,
  'no-highlights', '无划线如实报告不偷换本章');
eq(a.buildScopedContext({ scope: 'chapter', content: null }).emptyReason, 'no-content');
eq(a.normalizeScope('bogus'), 'chapter');
eq(a.scopeLabel('book'), '全书');
const longContent = { chapters: [{ title: '长章',
  paragraphs: Array.from({ length: 100 }, (_, i) => '第' + i + '段' + '字'.repeat(80)) }] };
const win = a.numberedChapterContext(longContent, 0, 50, 2000);
ok(win.includes('【第1章·第51段】'), '长章窗口以当前段为中心且段号真实');
ok(win.length < 3200, '长章窗口受预算约束: ' + win.length);

/* ---- 4 token：usage 优先/估算标注/月累计 ---- */
eq(a.normalizeUsage(null), null);
eq(a.normalizeUsage({}), null, '空 usage 不冒充真实用量');
let u = a.normalizeUsage({ prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 });
eq(u.totalTokens, 150);
u = a.normalizeUsage({ input_tokens: 10, output_tokens: 5 });
eq(u.totalTokens, 15, '字段名容错且 total 缺失自动求和');
ok(a.estimateTokens('你好世界') >= 2 && a.estimateTokens('') === 0, '字符估算量级');
ok(a.estimateTokens('hello world hello') >= 3);
const jan = new Date(2026, 0, 15, 10, 0).getTime();
const feb = new Date(2026, 1, 2, 10, 0).getTime();
let rec = a.makeUsageRecord({ usage: { prompt_tokens: 100, completion_tokens: 50 },
  promptText: '问'.repeat(300), replyText: '答'.repeat(100), model: 'm1', at: jan });
eq(rec.estimated, false, '有 usage 用真实值');
eq(rec.totalTokens, 150); eq(rec.month, '2026-01');
let ledger = a.addUsageToLedger({ months: {} }, rec);
rec = a.makeUsageRecord({ usage: null, promptText: '问'.repeat(150),
  replyText: '答'.repeat(150), model: 'm1', at: jan + 1000 });
eq(rec.estimated, true, '无 usage 标注估算');
ok(rec.totalTokens > 0);
ledger = a.addUsageToLedger(ledger, rec);
let sum = a.monthSummary(ledger, jan);
eq(sum.calls, 2); eq(sum.estimatedCalls, 1);
eq(sum.totalTokens, 150 + rec.totalTokens, '月累计求和');
ledger = a.addUsageToLedger(ledger,
  a.makeUsageRecord({ usage: { total_tokens: 7 }, at: feb }));
eq(a.monthSummary(ledger, feb).totalTokens, 7, '跨月分开记账');
eq(a.monthSummary(ledger, jan).calls, 2, '旧月账不被新月覆盖');
const line = a.formatUsageLine(rec, sum);
ok(line.includes('估算') && line.includes('本月累计'), '用量文案标注估算与月累计: ' + line);
ok(line.includes('以服务商官网单价为准'), '不编造金额注明口径');
ok(!/[¥$]\s*\d/.test(line), '用量文案无编造金额');
ok(a.formatMonthLine(sum).includes('2 次调用'));
eq(a.formatMonthLine(a.monthSummary({ months: {} }, jan)), '', '无用量不显示假账单');
eq(a.monthKey(jan), '2026-01');

/* ai.js usage 通路 */
let parsed = ai.parseChatResponseWithUsage({
  choices: [{ message: { content: '你好' } }],
  usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
});
eq(parsed.text, '你好'); eq(parsed.usage.total_tokens, 5);
eq(ai.parseChatResponse({ choices: [{ message: { content: '旧接口' } }] }), '旧接口',
  '旧 parseChatResponse 不回退');
const sse = ai.parseSseChunk(
  'data: {"choices":[{"delta":{"content":"你"}}]}\n' +
  'data: {"choices":[],"usage":{"prompt_tokens":9,"completion_tokens":1,"total_tokens":10}}\n' +
  'data: [DONE]\n');
eq(sse.deltas.join(''), '你');
eq(sse.usage.total_tokens, 10, 'SSE 末帧 usage 被捕获');
const msgs = ai.buildMessages({ book: { title: '书' }, chapterTitle: '章',
  contextText: '【第1章·第1段】原文', contextLabel: '以下是我的划线与笔记（段首为出处锚点）',
  formatInstruction: a.answerFormatInstruction(true), history: [], userText: '问' });
ok(msgs.some(m => m.content.includes('划线与笔记')), '范围标签进 system');
ok(msgs.some(m => m.content.includes('【出处：第X章·第Y段】')), '格式指令进 system');
const svc = ai.getAiService({ aiBaseUrl: 'https://x.example/v1', aiModel: 'm' });
eq(typeof svc.askWithUsage, 'function'); eq(typeof svc.askStreamWithUsage, 'function');

/* ---- 5 候选模型：同源才收，防 Key 外发 ---- */
const remoteConfig = { modelPresets: { ai: [
  { name: '同源', baseUrl: 'https://api.example.com/v1', models: ['model-a', 'model-b'] },
  { name: '异源', baseUrl: 'https://other.example.com/v1', models: ['evil-model'] },
] } };
const cands = a.buildModelCandidates({
  settings: { aiBaseUrl: 'https://api.example.com/v1/', aiModel: 'model-a' },
  remoteConfig, extra: ['model-c', 'model-a'],
});
eq(cands.map(c => c.model).join(','), 'model-a,model-b,model-c',
  '候选=当前+同源预设+额外，去重');
ok(!cands.some(c => c.model === 'evil-model'), '异源模型排除防 Key 发到别家');
eq(cands[0].current, true);
eq(a.buildModelCandidates({ settings: {}, remoteConfig }).length, 0, '未配置无候选');

/* ---- 6 历史搜索 / 导出 ---- */
const history = [
  { role: 'user', content: '什么是复利？', at: jan },
  { role: 'assistant', content: '复利是利滚利。', at: jan + 1,
    citations: [{ chapter: 0, paragraph: 0, label: '第1章·第1段' }] },
  { role: 'user', content: '讲讲作者生平', at: jan + 2 },
];
eq(a.searchMessages(history, '').length, 3, '空搜索返回全部');
eq(a.searchMessages(history, '复利').length, 2, '搜索过滤命中');
eq(a.searchMessages(history, '不存在的词').length, 0);
const exported = a.exportChatText({ bookTitle: '测试书', messages: history });
ok(exported.includes('# 知阅 AI 对话 · 《测试书》'));
ok(exported.includes('## 我') && exported.includes('## AI 助手'));
ok(exported.includes('出处：第1章·第1段'), '导出带出处');
const exportedHit = a.exportChatText({ bookTitle: '测试书', messages: history, query: '复利' });
ok(exportedHit.includes('命中') && !exportedHit.includes('作者生平'), '导出只含搜索命中');
ok(a.exportChatText({ messages: [] }).includes('没有可导出的对话'), '空导出如实说明');

/* ---- 7 朗读清洗 ---- */
eq(a.speechTextOf('**观点**【出处：第1章·第1段】。\n【追问建议】\n1. 追问？'),
  '观点 。', '朗读去 Markdown/锚点/追问块');

/* ---- 8 小测解析 + 错题间隔复习 ---- */
const quiz = a.parseQuiz068('前言[{"q":"题一","options":["A","B","C","D"],"answer":1,' +
  '"explain":"解析【出处：第1章·第1段】"},{"q":"题二","options":["A","B"],"answer":9,"explain":""}]后记');
eq(quiz.length, 2); eq(quiz[0].answer, 1);
eq(quiz[1].answer, 1, '答案下标越界收敛');
assert.throws(() => a.parseQuiz068('没有题目'), /未找到小测题目/); n++;
ok(a.quizPrompt068('书', '章', '原文').includes('只输出 JSON 数组'));
const now = jan;
let wrong = a.makeWrongItem({ quiz: quiz[0], chosen: 0, bookId: 'b1',
  bookTitle: '测试书', chapter: 0, paragraph: 0, chapterTitle: '第一章', now });
eq(wrong.wrongCount, 1); eq(wrong.dueAt, now, '错题入本立即可复习');
let wrongList = a.addWrongItems([], [wrong], now);
wrongList = a.addWrongItems(wrongList,
  [a.makeWrongItem({ quiz: quiz[0], chosen: 2, bookId: 'b1', now: now + 1000 })], now + 1000);
eq(wrongList.length, 1, '同书同题去重');
eq(wrongList[0].wrongCount, 2, '再错累加错次');
let item = wrongList[0];
item = a.reviewWrong(item, 0, now);
eq(item.dueAt, now + 10 * 60000, '又错 10 分钟后再来');
eq(item.reps, 0);
item = a.reviewWrong(item, 2, now);
eq(item.intervalDays, 1, '答对第1次间隔1天');
item = a.reviewWrong(item, 2, now);
eq(item.intervalDays, 3, '答对第2次间隔3天');
item = a.reviewWrong(item, 2, now);
ok(item.intervalDays >= 7 && item.mastered, '连续答对3次且间隔够长标掌握');
let fuzzy = a.reviewWrong({ ...wrong, intervalDays: 3, reps: 2 }, 1, now);
eq(fuzzy.intervalDays, 4, '模糊按1.2倍短间隔');
eq(a.dueWrongItems([wrong, { ...wrong, id: 'x', dueAt: now + 999999 }], now).length, 1,
  '到期筛选');
const stats = a.wrongStats([wrong, item], now);
eq(stats.total, 2); eq(stats.mastered, 1);
eq(a.removeWrongItem(wrongList, wrongList[0].id).length, 0, '错题可删除');

/* ---- 9 提示词模板 CRUD + 套用 ---- */
let tpls = a.upsertTemplate([], { title: '我的模板', prompt: '分析《{{书名}}》{{章节}}：{{输入}}' }, now);
eq(tpls.length, 1);
const tplId = tpls[0].id;
tpls = a.upsertTemplate(tpls, { id: tplId, title: '改名了', prompt: '新内容 {{书名}}' }, now + 1);
eq(tpls.length, 1, '同 id 覆盖不新增');
eq(tpls[0].title, '改名了');
eq(a.upsertTemplate(tpls, { title: '', prompt: 'x' }).length, 1, '空标题不写入');
eq(a.upsertTemplate(tpls, { title: 'x', prompt: ' ' }).length, 1, '空内容不写入');
eq(a.applyTemplate(tpls[0], { bookTitle: '测试书' }), '新内容 测试书');
eq(a.applyTemplate({ prompt: '问《{{书名}}》{{章节}} {{输入}}' },
  { bookTitle: 'B', chapterTitle: 'C', input: '问题' }), '问《B》C 问题');
ok(!a.applyTemplate({ prompt: 'x {{输入}}' }, {}).includes('{{'), '无值占位符不残留');
eq(a.removeTemplate(tpls, tplId).length, 0, '模板可删除');
ok(a.BUILTIN_TEMPLATES.length >= 3 && a.BUILTIN_TEMPLATES.every(t => t.builtin),
  '内置模板卡片存在');

/* ---- AiScreen 接线断言（防入口被删/回退 v0.6.8 行为） ---- */
const scr = read('src/screens/AiScreen.js');
ok(scr.includes('collapseAndRun') && scr.includes('setAiFuncOpen(false)'),
  '点功能卡自动收起面板不回退');
ok(scr.includes('buildScopedContext') && scr.includes('CONTEXT_SCOPES'),
  '范围切换接线');
ok(scr.includes('onJumpToSource') && scr.includes('jumpToCitation'), '出处点跳接线');
ok(scr.includes('followUps') && scr.includes('继续追问'), '追问按钮接线');
ok(scr.includes('askStreamWithUsage') && scr.includes('zhiyue.aiUsage.v1'),
  'usage+月累计本地记账接线');
ok(scr.includes('buildModelCandidates') && scr.includes('switchModel') &&
  scr.includes('effSettings'), '模型快速切换接线');
ok(!/aiApiKey/.test(scr), 'AiScreen 不触碰/不上屏 API Key');
ok(scr.includes('searchMessages') && scr.includes('exportChatText') &&
  scr.includes('Share.share') && scr.includes('Clipboard.setString'),
  '历史搜索导出接线');
ok(scr.includes('按住说话') && scr.includes('transcribeAudio') &&
  scr.includes('Audio.Recording.createAsync') && scr.includes('restorePlaybackAudioMode'),
  '按住说话录音转写接线');
ok(scr.includes('speakParagraph') && scr.includes('系统语音') && scr.includes('云端语音'),
  '回答朗读如实标注语音来源');
ok(scr.includes('startQuiz') && scr.includes('addWrongItems') &&
  scr.includes('zhiyue.wrongBook.v1') && scr.includes('错题本'),
  '小测错题本接线');
ok(scr.includes('upsertTemplate') && scr.includes('zhiyue.aiTemplates.v1') &&
  scr.includes('新建模板'), '模板卡片接线');
ok(scr.includes('ensurePaidConfirmed'), '付费调用前确认接线');
ok(scr.includes('pendingExplain') && scr.includes('pendingAction'),
  '划词解释/待执行动作不回退');
ok(scr.includes('showBrainEntry') && scr.includes('脑洞版'), '脑洞入口不回退');

console.log('v068c: ' + n + ' assertions passed');
