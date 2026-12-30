'use strict';
/**
 * 知阅 AI v0.6.8 — AI 助手九项纯逻辑（可 node 单测，不依赖 RN）：
 * 1 回答原文出处锚点（prompt 指令 + 解析/校验，模型没给就不编造）
 * 2 上下文范围组装（本章 / 全书 / 划线，带段落锚点的编号原文）
 * 3 追问建议（prompt 指令 + 解析，最多 3 条，没给就不显示假建议）
 * 4 token 用量（优先服务商 usage，没有则字符估算并标注）+ 按月累计账本
 * 5 候选模型列表（只收与当前 API 地址同源的预设，避免把 Key 发到别的服务商）
 * 6 历史搜索 / 导出文本组装
 * 7 语音朗读文本清洗（去 Markdown/锚点/追问块）
 * 8 小测解析 + 错题本 SM-2 类间隔复习排期
 * 9 自定义提示词模板（增删改 + 占位符套用）
 * 费用口径：无可靠单价时不编造金额，只给 token/字符并注明以服务商官网为准。
 */

const DAY_MS = 86400000;
const isImgPara = p => String(p == null ? '' : p).startsWith('\u0001IMG:');
const clean = v => String(v == null ? '' : v).trim();

/* ================= 1+3 出处锚点与追问建议 ================= */

/** 锚点文案（1 基显示）：第3章·第12段 */
function citationLabel(chapter, paragraph) {
  return '第' + (chapter + 1) + '章·第' + (paragraph + 1) + '段';
}

/**
 * 给模型的格式指令：引用原文必须带锚点；结尾给 3 条追问建议。
 * hasSource=false（通用问答/无原文）时不要求出处，防模型编造锚点。
 */
function answerFormatInstruction(hasSource) {
  const parts = [];
  if (hasSource) {
    parts.push(
      '引用书籍原文时，必须在相关句子末尾标注出处锚点，格式严格为【出处：第X章·第Y段】' +
      '（X、Y 用原文每段前标注的章号与段号，均为阿拉伯数字）。' +
      '只能标注你实际引用到的段落；没有引用原文的句子不要标注，绝不编造不存在的章段号。');
  }
  parts.push(
    '回答最后另起一段，严格按下面格式给出 3 条用户可能想继续追问的问题（每条一行、简短具体）：\n' +
    '【追问建议】\n1. 第一条追问\n2. 第二条追问\n3. 第三条追问');
  return parts.join('\n');
}

const CITATION_RE = /【\s*出处\s*[:：]?\s*第\s*(\d+)\s*章\s*[·・\-—]?\s*第\s*(\d+)\s*段\s*】/g;

/**
 * 解析回答中的出处锚点。
 * opts.chapterParaCounts: 各章段落数数组（给了就校验越界锚点并丢弃，防假出处）。
 * 返回 { citations: [{chapter, paragraph, label, raw}]（0 基、去重、按出现顺序）,
 *        displayText: 去掉锚点标记后的正文 }
 */
function parseCitations(text, opts) {
  const counts = opts && Array.isArray(opts.chapterParaCounts) ? opts.chapterParaCounts : null;
  const seen = new Set();
  const citations = [];
  const displayText = String(text || '').replace(CITATION_RE, (raw, c, p) => {
    const chapter = parseInt(c, 10) - 1;
    const paragraph = parseInt(p, 10) - 1;
    if (chapter < 0 || paragraph < 0) return '';
    if (counts && (chapter >= counts.length || paragraph >= (counts[chapter] || 0))) return '';
    const key = chapter + ':' + paragraph;
    if (!seen.has(key)) {
      seen.add(key);
      citations.push({ chapter, paragraph, label: citationLabel(chapter, paragraph), raw });
    }
    return '';
  }).replace(/[ \t]+([，。；：！？、）」』])/g, '$1').replace(/[ \t]+\n/g, '\n').trim();
  return { citations, displayText };
}

const FOLLOWUP_HEAD_RE = /(?:^|\n)\s*(?:【\s*追问建议\s*】|追问建议\s*[:：]|你可以继续问\s*[:：]?)\s*\n?/;

/** 解析结尾追问块：返回 { followUps: 最多3条, displayText: 去掉追问块的正文 } */
function parseFollowUps(text) {
  const s = String(text || '');
  const m = FOLLOWUP_HEAD_RE.exec(s);
  if (!m) return { followUps: [], displayText: s.trim() };
  const head = s.slice(0, m.index);
  const tail = s.slice(m.index + m[0].length);
  const followUps = [];
  for (const line of tail.split('\n')) {
    const t = line.replace(/^\s*(?:[-*•·]|\d+\s*[.、)）])\s*/, '')
      .replace(/^[「『"“]|['」』"”]$/g, '').trim();
    if (!t || t.length > 80) continue;
    if (!followUps.includes(t)) followUps.push(t);
    if (followUps.length >= 3) break;
  }
  // 追问块解析不出有效条目时不吞正文（模型把标题写在正文中间等异常情况）
  if (!followUps.length) return { followUps: [], displayText: s.trim() };
  return { followUps, displayText: head.trim() };
}

/** 一次解析完整回答：{ displayText, citations, followUps } */
function parseAssistantReply(text, opts) {
  const fu = parseFollowUps(text);
  const ci = parseCitations(fu.displayText, opts);
  return { displayText: ci.displayText, citations: ci.citations, followUps: fu.followUps };
}

/* ================= 2 上下文范围 ================= */

const CONTEXT_SCOPES = [
  { key: 'chapter', label: '本章' },
  { key: 'book', label: '全书' },
  { key: 'highlights', label: '划线' },
];
function normalizeScope(scope) {
  return CONTEXT_SCOPES.some(s => s.key === scope) ? scope : 'chapter';
}
function scopeLabel(scope) {
  const s = CONTEXT_SCOPES.find(x => x.key === normalizeScope(scope));
  return s ? s.label : '本章';
}

function numberedPara(chapter, paragraph, text) {
  return '【第' + (chapter + 1) + '章·第' + (paragraph + 1) + '段】' + text;
}

/** 本章编号原文：超长时以当前段为中心取窗口，段号与原文一一对应 */
function numberedChapterContext(content, chapter, paragraph, maxChars) {
  const limit = maxChars || 6000;
  const ch = content && content.chapters && content.chapters[chapter];
  if (!ch) return '';
  const paras = ch.paragraphs.map((p, i) => ({ i, p: String(p) })).filter(x => !isImgPara(x.p));
  const lines = paras.map(x => numberedPara(chapter, x.i, x.p));
  const full = lines.join('\n');
  if (full.length <= limit) return full;
  const center = Math.max(0, paras.findIndex(x => x.i >= (paragraph || 0)));
  let start = center; let end = center; let len = (lines[center] || '').length;
  while (len < limit && (start > 0 || end < lines.length - 1)) {
    if (start > 0) { start -= 1; len += lines[start].length + 1; }
    if (len < limit && end < lines.length - 1) { end += 1; len += lines[end].length + 1; }
  }
  return (start > 0 ? '……（前文省略）\n' : '') + lines.slice(start, end + 1).join('\n') +
    (end < lines.length - 1 ? '\n……（后文省略）' : '');
}

/** 全书编号节选：目录 + 每章开头若干段（带锚点），预算内均分 */
function numberedBookContext(content, maxChars) {
  const limit = maxChars || 8000;
  if (!content || !content.chapters || !content.chapters.length) return '';
  const toc = content.chapters.map((c, i) => (i + 1) + '. ' + c.title).join('\n');
  let out = '全书目录（共 ' + content.chapters.length + ' 章）：\n' + toc + '\n\n各章节选（段首为出处锚点）：\n';
  const per = Math.max(160, Math.floor((limit - out.length) / content.chapters.length));
  content.chapters.forEach((c, ci) => {
    if (out.length >= limit) return;
    let chunk = '【' + c.title + '】\n';
    c.paragraphs.forEach((p, pi) => {
      if (chunk.length >= per || isImgPara(p)) return;
      chunk += numberedPara(ci, pi, String(p)) + '\n';
    });
    out += chunk.slice(0, per) + '\n';
  });
  return out.slice(0, limit);
}

/** 划线上下文：只带用户划线/笔记原文 + 其真实章段锚点 */
function highlightsContext(highlights, maxChars) {
  const limit = maxChars || 6000;
  const list = (highlights || []).filter(h => h && clean(h.excerpt || h.text));
  if (!list.length) return '';
  let out = '以下是用户在这本书里的划线与笔记（段首为出处锚点）：\n';
  for (const h of list) {
    const body = clean(h.excerpt) + (clean(h.text) && h.kind !== 'highlight'
      ? '\n（我的笔记：' + clean(h.text) + '）' : '');
    const line = (Number.isInteger(h.chapter) && Number.isInteger(h.paragraph)
      ? numberedPara(h.chapter, h.paragraph, body) : body) + '\n';
    if (out.length + line.length > limit) break;
    out += line;
  }
  return out.trim();
}

/**
 * 按范围组装发送上下文。切换范围必然改变 contextText（真切换，非摆设）。
 * 返回 { scope, contextText, hasSource, emptyReason }
 * emptyReason: 'no-content' | 'no-highlights' | ''（划线为空时如实告知，不偷偷换成本章）
 */
function buildScopedContext(opts) {
  const o = opts || {};
  const scope = normalizeScope(o.scope);
  if (!o.content || !o.content.chapters) {
    return { scope, contextText: '', hasSource: false, emptyReason: 'no-content' };
  }
  if (scope === 'book') {
    const t = numberedBookContext(o.content, o.maxChars);
    return { scope, contextText: t, hasSource: !!t, emptyReason: t ? '' : 'no-content' };
  }
  if (scope === 'highlights') {
    const t = highlightsContext(o.highlights, o.maxChars);
    return { scope, contextText: t, hasSource: !!t, emptyReason: t ? '' : 'no-highlights' };
  }
  const t = numberedChapterContext(o.content, o.chapter || 0, o.paragraph || 0, o.maxChars);
  return { scope, contextText: t, hasSource: !!t, emptyReason: t ? '' : 'no-content' };
}

/* ================= 4 token 用量与月累计 ================= */

/** 规范化服务商 usage（OpenAI 兼容字段名容错）；无有效数据返回 null */
function normalizeUsage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const num = v => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);
  const prompt = num(raw.prompt_tokens != null ? raw.prompt_tokens : raw.input_tokens);
  const completion = num(raw.completion_tokens != null ? raw.completion_tokens : raw.output_tokens);
  const total = num(raw.total_tokens) || (prompt + completion);
  if (!total) return null;
  return { promptTokens: prompt, completionTokens: completion, totalTokens: total };
}

/**
 * 字符估算 token（无 usage 时用，必须标注估算）：
 * CJK 约 1.5 字/token，其余约 4 字符/token——只是量级估算，不冒充账单。
 */
function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  let cjk = 0;
  for (const ch of s) {
    const code = ch.codePointAt(0);
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf) ||
        (code >= 0x3040 && code <= 0x30ff) || (code >= 0xac00 && code <= 0xd7af)) cjk += 1;
  }
  return Math.max(1, Math.ceil(cjk / 1.5 + (s.length - cjk) / 4));
}

function monthKey(at) {
  const d = new Date(at == null ? Date.now() : at);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

/**
 * 一次调用的用量记录：优先服务商 usage；没有则按发送/回复字符估算并 estimated=true。
 * promptText 传实际发送的全部 messages 文本拼接。
 */
function makeUsageRecord(opts) {
  const o = opts || {};
  const at = o.at || Date.now();
  const promptChars = String(o.promptText || '').length;
  const replyChars = String(o.replyText || '').length;
  const usage = normalizeUsage(o.usage);
  if (usage) {
    return { at, month: monthKey(at), model: clean(o.model), ...usage,
      estimated: false, promptChars, replyChars };
  }
  const promptTokens = estimateTokens(o.promptText);
  const completionTokens = estimateTokens(o.replyText);
  return { at, month: monthKey(at), model: clean(o.model),
    promptTokens, completionTokens, totalTokens: promptTokens + completionTokens,
    estimated: true, promptChars, replyChars };
}

const emptyMonth = () => ({ calls: 0, estimatedCalls: 0, promptTokens: 0,
  completionTokens: 0, totalTokens: 0, promptChars: 0, replyChars: 0 });

/** 账本 { months: { 'YYYY-MM': totals } }，只保留最近 13 个月 */
function addUsageToLedger(ledger, record) {
  const months = { ...((ledger && ledger.months) || {}) };
  const key = record.month || monthKey(record.at);
  const m = { ...emptyMonth(), ...(months[key] || {}) };
  m.calls += 1;
  if (record.estimated) m.estimatedCalls += 1;
  m.promptTokens += record.promptTokens || 0;
  m.completionTokens += record.completionTokens || 0;
  m.totalTokens += record.totalTokens || 0;
  m.promptChars += record.promptChars || 0;
  m.replyChars += record.replyChars || 0;
  months[key] = m;
  const keys = Object.keys(months).sort();
  while (keys.length > 13) delete months[keys.shift()];
  return { months };
}

function monthSummary(ledger, at) {
  const key = monthKey(at);
  const m = (ledger && ledger.months && ledger.months[key]) || emptyMonth();
  return { month: key, ...emptyMonth(), ...m };
}

const fmtNum = n => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** 用量文案：只报 token/字符口径，不编造金额 */
function formatUsageLine(record, summary) {
  if (!record) return '';
  const head = '本次 ' + (record.estimated ? '约 ' : '') + fmtNum(record.totalTokens) + ' token' +
    (record.estimated ? '（字符估算）' : '（服务商返回）') +
    ' · 输入 ' + fmtNum(record.promptTokens) + ' / 输出 ' + fmtNum(record.completionTokens);
  const month = summary && summary.calls
    ? ' · 本月累计 ' + fmtNum(summary.totalTokens) + ' token（' + summary.calls + ' 次' +
      (summary.estimatedCalls ? '，含估算 ' + summary.estimatedCalls + ' 次' : '') + '）'
    : '';
  return head + month + ' · 费用以服务商官网单价为准';
}

function formatMonthLine(summary) {
  if (!summary || !summary.calls) return '';
  return '本月 AI 用量：' + fmtNum(summary.totalTokens) + ' token · ' + summary.calls + ' 次调用' +
    (summary.estimatedCalls ? '（含字符估算 ' + summary.estimatedCalls + ' 次）' : '') +
    ' · 费用以服务商官网单价为准';
}

/* ================= 5 候选模型 ================= */

const normBase = u => clean(u).replace(/\/+$/, '').replace(/\/chat\/completions$/, '');

/**
 * 候选模型：当前模型 + 后台预设中与当前 API 地址同源的模型 + 额外候选。
 * 不同源预设一律排除——切换不能把现有 Key 发到另一个服务商。
 * 返回 [{ model, current }]，当前模型排第一。
 */
function buildModelCandidates(opts) {
  const o = opts || {};
  const settings = o.settings || {};
  const current = clean(settings.aiModel);
  const base = normBase(settings.aiBaseUrl);
  const seen = new Set();
  const out = [];
  const push = m => {
    const model = clean(m);
    if (!model || seen.has(model)) return;
    seen.add(model);
    out.push({ model, current: model === current });
  };
  push(current);
  const presets = (o.remoteConfig && o.remoteConfig.modelPresets &&
    o.remoteConfig.modelPresets.ai) || [];
  for (const p of presets) {
    if (!p || normBase(p.baseUrl) !== base || !base) continue;
    (p.models || []).forEach(push);
  }
  (o.extra || settings.aiModelCandidates || []).forEach(push);
  return out;
}

/* ================= 6 历史搜索 / 导出 ================= */

/** 对话历史搜索过滤：返回带命中下标的条目（query 空返回全部） */
function searchMessages(messages, query) {
  const q = clean(query).toLowerCase();
  const list = (messages || []).map((m, index) => ({ ...m, _index: index }));
  if (!q) return list;
  return list.filter(m => String(m.content || '').toLowerCase().includes(q));
}

function fmtTime(at) {
  if (!at) return '';
  const d = new Date(at);
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
    ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

/** 导出为 Markdown 笔记文本（分享/剪贴板共用）；query 非空时只导出命中条目并注明 */
function exportChatText(opts) {
  const o = opts || {};
  const list = searchMessages(o.messages, o.query);
  const lines = ['# 知阅 AI 对话' + (o.bookTitle ? ' · 《' + o.bookTitle + '》' : ' · 通用问答')];
  if (clean(o.query)) lines.push('> 搜索「' + clean(o.query) + '」命中的 ' + list.length + ' 条');
  lines.push('');
  for (const m of list) {
    lines.push('## ' + (m.role === 'user' ? '我' : 'AI 助手') +
      (m.at ? ' · ' + fmtTime(m.at) : ''));
    lines.push(String(m.content || '').trim());
    if (Array.isArray(m.citations) && m.citations.length) {
      lines.push('出处：' + m.citations.map(c => c.label).join('、'));
    }
    lines.push('');
  }
  if (!list.length) lines.push('（没有可导出的对话）');
  return lines.join('\n').trim() + '\n';
}

/* ================= 7 朗读文本清洗 ================= */

/** 回答 -> 可朗读文本：去锚点/追问块/Markdown 符号 */
function speechTextOf(text) {
  const parsed = parseAssistantReply(text);
  return parsed.displayText
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*`_~|]/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ================= 8 小测与错题本 ================= */

function quizPrompt068(bookTitle, chapterTitle, contextText) {
  return '请根据《' + (bookTitle || '本书') + '》章节「' + (chapterTitle || '') +
    '」原文出 3 道阅读理解选择题。只输出 JSON 数组，不要其他文字，格式：' +
    '[{"q":"题干","options":["A选项","B选项","C选项","D选项"],"answer":0,' +
    '"explain":"解析，并标注依据的出处锚点如【出处：第1章·第2段】"}]，' +
    'answer 是正确选项下标（0 起）。题目必须能从原文找到依据，不要编造。\n\n原文：\n' + contextText;
}

/** 解析小测 JSON（容错提取数组、校验选项与答案下标）；无效抛错不造假题 */
function parseQuiz068(raw) {
  const s = String(raw || '');
  const start = s.indexOf('[');
  const end = s.lastIndexOf(']');
  if (start < 0 || end <= start) throw new Error('AI 返回格式异常：未找到小测题目');
  let arr;
  try { arr = JSON.parse(s.slice(start, end + 1)); }
  catch (e) { throw new Error('AI 小测解析失败：' + e.message); }
  const quiz = (Array.isArray(arr) ? arr : [])
    .filter(q => q && clean(q.q) && Array.isArray(q.options) &&
      q.options.map(clean).filter(Boolean).length >= 2)
    .map(q => {
      const options = q.options.map(clean).filter(Boolean).slice(0, 4);
      const answer = Math.min(Math.max(0, q.answer | 0), options.length - 1);
      return { q: clean(q.q), options, answer, explain: clean(q.explain) };
    });
  if (!quiz.length) throw new Error('AI 未生成有效小测题目，请重试');
  return quiz;
}

function wrongKey(item) {
  return [item.bookId || '', clean(item.q)].join('|');
}

/** 一道错题 -> 错题本条目（初始排期：今天到期，方便马上复习一遍） */
function makeWrongItem(opts) {
  const o = opts || {};
  const now = o.now || Date.now();
  const quiz = o.quiz || {};
  return {
    id: 'wrong_' + now.toString(36) + '_' + Math.abs(hashCode(clean(quiz.q))).toString(36),
    bookId: o.bookId || '', bookTitle: o.bookTitle || '',
    chapter: Number.isInteger(o.chapter) ? o.chapter : null,
    paragraph: Number.isInteger(o.paragraph) ? o.paragraph : null,
    chapterTitle: o.chapterTitle || '',
    q: clean(quiz.q), options: (quiz.options || []).map(clean),
    answer: quiz.answer | 0, explain: clean(quiz.explain),
    lastChosen: Number.isInteger(o.chosen) ? o.chosen : null,
    wrongCount: 1, reps: 0, ease: 2.5, intervalDays: 0,
    dueAt: now, mastered: false, addedAt: now, lastReviewAt: 0,
  };
}

function hashCode(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

/** 错题入本：同书同题去重——累加错次、重置排期（又错了就重新学） */
function addWrongItems(list, items, now) {
  const t = now || Date.now();
  let out = [...(list || [])];
  for (const item of items || []) {
    if (!item || !clean(item.q)) continue;
    const idx = out.findIndex(x => wrongKey(x) === wrongKey(item));
    if (idx >= 0) {
      out[idx] = { ...out[idx], options: item.options, answer: item.answer,
        explain: item.explain || out[idx].explain, lastChosen: item.lastChosen,
        wrongCount: (out[idx].wrongCount || 1) + 1,
        reps: 0, intervalDays: 0, mastered: false, dueAt: t,
        ease: Math.max(1.3, (out[idx].ease || 2.5) - 0.2) };
    } else {
      out.push(item);
    }
  }
  return out;
}

/**
 * SM-2 类排期。grade: 0 又错了 / 1 模糊 / 2 答对了。
 * 又错：10 分钟后再来；模糊：至少 1 天；答对：1 天 → 3 天 → 间隔×难度系数，
 * 连续答对 3 次且间隔 ≥7 天标为已掌握。
 */
function reviewWrong(item, grade, now) {
  const t = now || Date.now();
  let reps = item.reps || 0;
  let ease = item.ease || 2.5;
  let intervalDays = item.intervalDays || 0;
  let dueAt;
  let mastered = false;
  if (grade === 0) {
    reps = 0; intervalDays = 0;
    ease = Math.max(1.3, ease - 0.2);
    dueAt = t + 10 * 60000;
  } else if (grade === 1) {
    reps += 1;
    intervalDays = Math.max(1, Math.round((intervalDays || 1) * 1.2));
    dueAt = t + intervalDays * DAY_MS;
  } else {
    reps += 1;
    intervalDays = reps === 1 ? 1 : reps === 2 ? 3
      : Math.max(4, Math.round(intervalDays * ease));
    ease = Math.min(2.8, ease + 0.05);
    dueAt = t + intervalDays * DAY_MS;
    mastered = reps >= 3 && intervalDays >= 7;
  }
  return { ...item, reps, ease, intervalDays, dueAt, mastered, lastReviewAt: t };
}

function dueWrongItems(list, now) {
  const t = now || Date.now();
  return (list || []).filter(x => !x.mastered && (x.dueAt || 0) <= t)
    .sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0));
}

function wrongStats(list, now) {
  const all = list || [];
  return {
    total: all.length,
    due: dueWrongItems(all, now).length,
    mastered: all.filter(x => x.mastered).length,
  };
}

function removeWrongItem(list, id) {
  return (list || []).filter(x => x.id !== id);
}

/* ================= 9 提示词模板 ================= */

const BUILTIN_TEMPLATES = [
  { id: 'builtin-summary', title: '章节速览', builtin: true,
    prompt: '请用 5 句话速览《{{书名}}》「{{章节}}」：讲了什么、核心观点、一个最值得记住的点。' },
  { id: 'builtin-gold', title: '金句与论据', builtin: true,
    prompt: '请摘录本章 3 句金句（注明出处锚点），并各用一句话说明它背后的论据。' },
  { id: 'builtin-action', title: '行动清单', builtin: true,
    prompt: '请把本章观点转成我今天就能做的行动清单：每条写清做什么、为什么、怎么判断做到了。' },
];

function normalizeTemplate(raw, now) {
  const t = raw || {};
  const title = clean(t.title).slice(0, 24);
  const prompt = clean(t.prompt).slice(0, 2000);
  if (!title || !prompt) return null;
  return {
    id: clean(t.id) || 'tpl_' + (now || Date.now()).toString(36) + '_' +
      Math.abs(hashCode(title + prompt)).toString(36),
    title, prompt, builtin: !!t.builtin,
    updatedAt: t.updatedAt || now || Date.now(),
  };
}

/** 增/改模板（同 id 覆盖）；标题或内容为空返回原列表不写入 */
function upsertTemplate(list, raw, now) {
  const tpl = normalizeTemplate(raw, now);
  if (!tpl) return [...(list || [])];
  const out = [...(list || [])];
  const idx = out.findIndex(x => x.id === tpl.id);
  const next = { ...tpl, updatedAt: now || Date.now() };
  if (idx >= 0) out[idx] = next; else out.push(next);
  return out;
}

function removeTemplate(list, id) {
  return (list || []).filter(x => x.id !== id);
}

/** 套用模板：替换 {{书名}}/{{章节}}/{{输入}}，无值时去掉占位符不留假信息 */
function applyTemplate(template, vars) {
  const v = vars || {};
  return String((template && template.prompt) || '')
    .replace(/\{\{\s*书名\s*\}\}/g, clean(v.bookTitle) || '这本书')
    .replace(/\{\{\s*章节\s*\}\}/g, clean(v.chapterTitle) || '当前章节')
    .replace(/\{\{\s*输入\s*\}\}/g, clean(v.input))
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

module.exports = {
  citationLabel, answerFormatInstruction, parseCitations, parseFollowUps, parseAssistantReply,
  CONTEXT_SCOPES, normalizeScope, scopeLabel,
  numberedChapterContext, numberedBookContext, highlightsContext, buildScopedContext,
  normalizeUsage, estimateTokens, monthKey, makeUsageRecord,
  addUsageToLedger, monthSummary, formatUsageLine, formatMonthLine,
  buildModelCandidates,
  searchMessages, exportChatText,
  speechTextOf,
  quizPrompt068, parseQuiz068, makeWrongItem, addWrongItems,
  reviewWrong, dueWrongItems, wrongStats, removeWrongItem,
  BUILTIN_TEMPLATES, normalizeTemplate, upsertTemplate, removeTemplate, applyTemplate,
};
