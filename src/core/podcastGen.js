'use strict';
/** 双人对话播客生成纯逻辑：剧本 Prompt/解析/校验/TTS 计划/文稿同步定位（可单测） */

const MOSS_MODEL = 'fnlp/MOSS-TTSD-v0.5';
const COSY_MODEL = 'FunAudioLLM/CosyVoice2-0.5B';

function buildScriptPrompt(bookTitle, chapterTitle, chapterText) {
  const text = String(chapterText || '').slice(0, 12000);
  return [
    '请把下面这一章改写成双人对话播客剧本。',
    '主持人 A（女声，负责引入与提问）和 B（男声，负责讲解与举例）自然对话，口语化、有来有回，不要照读原文，不要编造原文没有的事实。',
    '总字数 900~1400 字（约 5~8 分钟），每段 40~120 字，开头有开场、结尾有收束。',
    '只输出 JSON 数组，不要任何解释或 Markdown 代码块，格式：[{"speaker":"A","text":"..."},{"speaker":"B","text":"..."}]',
    '书名：《' + (bookTitle || '') + '》章节：' + (chapterTitle || ''),
    '原文：\n' + text,
  ].join('\n');
}

/** 容错解析 AI 返回的剧本 JSON（去代码块/截取数组/字段别名） */
function parseScript(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = s.indexOf('[');
  const end = s.lastIndexOf(']');
  if (start < 0 || end <= start) throw new Error('AI 没有返回可解析的剧本，请重试');
  let arr;
  try { arr = JSON.parse(s.slice(start, end + 1)); }
  catch (e) { throw new Error('剧本 JSON 解析失败，请重新生成'); }
  if (!Array.isArray(arr)) throw new Error('剧本格式不正确，请重新生成');
  const out = arr.map(item => {
    const speakerRaw = String((item && (item.speaker || item.role || item.name)) || 'A').trim().toUpperCase();
    const speaker = /B|男|乙|2/.test(speakerRaw) ? 'B' : 'A';
    const text = String((item && (item.text || item.content || item.line)) || '').trim();
    return { speaker, text };
  }).filter(x => x.text);
  if (out.length < 4) throw new Error('剧本段落太少，请重新生成');
  return out;
}

function scriptStats(script) {
  const chars = (script || []).reduce((n, x) => n + x.text.length, 0);
  return { segments: (script || []).length, chars, estMin: Math.round(chars / 180 * 10) / 10 };
}

/**
 * TTS 计划：优先硅基流动 MOSS-TTSD 双人对话模型；
 * 未配置硅基流动时用当前云端配置双音色逐段拼接（claire+alex 仅硅基流动，
 * 其他平台用其默认音色与第二音色）。无云端配置返回 none 引导配置。
 */
function chooseTtsPlan(settings) {
  const configs = (settings && settings.ttsConfigs) || [];
  const silicon = configs.find(c => c.platform === 'siliconflow' && c.token);
  if (silicon) {
    return { mode: 'moss', config: silicon, model: MOSS_MODEL,
      fallback: { mode: 'dual', config: silicon, model: COSY_MODEL, voiceA: 'claire', voiceB: 'alex' } };
  }
  const active = configs.find(c => c.id === (settings && settings.ttsActiveConfigId)) || configs[0];
  if (active && active.url) {
    return { mode: 'dual', config: active, model: active.model || '',
      voiceA: active.voice || '', voiceB: '' };
  }
  return { mode: 'none' };
}

/** MOSS 对话文本：[S1]/[S2] 说话人标签 */
function mossText(segment) {
  return (segment.speaker === 'B' ? '[S2] ' : '[S1] ') + segment.text;
}

/** 按字符占比估算当前文稿段（边听边看同步高亮） */
function currentSegmentIndex(script, posSec, durSec) {
  if (!script || !script.length || !durSec) return 0;
  const total = script.reduce((n, x) => n + x.text.length, 0) || 1;
  const target = Math.min(1, Math.max(0, posSec / durSec)) * total;
  let acc = 0;
  for (let i = 0; i < script.length; i++) {
    acc += script[i].text.length;
    if (target < acc) return i;
  }
  return script.length - 1;
}

module.exports = {
  MOSS_MODEL, COSY_MODEL, buildScriptPrompt, parseScript, scriptStats,
  chooseTtsPlan, mossText, currentSegmentIndex,
};

/* ---------- v0.5.5 整本书 / 多章 ---------- */
const FRONT_MATTER_RE = /(图书在版编目|CIP\s*数据|版权页?|版权信息|目录|目\s*录|contents|封面|封底|扉页|出版说明|编者按$|^\s*章节\s*$)/i;

function chapterText(ch) {
  return ((ch && ch.paragraphs) || []).filter(p => !String(p).startsWith('\u0001IMG:')).join('\n').trim();
}

/** 判断是否应默认过滤：CIP/目录/版权/空白/重复占位 */
function chapterFilterReason(ch, seenTitles) {
  const title = String((ch && ch.title) || '').trim();
  const text = chapterText(ch);
  if (FRONT_MATTER_RE.test(title)) return '前置页';
  if (/图书在版编目|CIP/.test(text.slice(0, 300))) return 'CIP';
  if (text.replace(/\s/g, '').length < 30) return '空白/过短';
  if (seenTitles && title && seenTitles.has(title) && text.length < 300) return '重复占位';
  return '';
}

/** 可选章节清单（含过滤标记），seenTitles 统计重复标题 */
function selectableChapters(chapters) {
  const counts = {};
  (chapters || []).forEach(c => { const t = String(c.title || '').trim(); counts[t] = (counts[t] || 0) + 1; });
  const seen = new Set();
  return (chapters || []).map((c, i) => {
    const title = String(c.title || '').trim() || ('第' + (i + 1) + '章');
    const dupSeen = counts[title] > 1 && seen.has(title) ? new Set([title]) : null;
    const reason = chapterFilterReason(c, dupSeen);
    seen.add(title);
    return { index: i, title, chars: chapterText(c).length, filtered: !!reason, reason };
  });
}

function firstContentChapterIndex(chapters) {
  const list = selectableChapters(chapters);
  const hit = list.find(x => !x.filtered);
  return hit ? hit.index : 0;
}

function filterChaptersByQuery(list, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return list || [];
  return (list || []).filter(x => x.title.toLowerCase().includes(q) ||
    String(x.index + 1).includes(q));
}

/** 选中章节的展示名：第1～3章 / 第1、3、5章 / 章标题 */
function chapterRangeLabel(indices, chapters) {
  const idx = [...(indices || [])].sort((a, b) => a - b);
  if (!idx.length) return '';
  if (idx.length === 1) {
    const c = (chapters || [])[idx[0]];
    return (c && c.title) || ('第' + (idx[0] + 1) + '章');
  }
  const contiguous = idx.every((v, i) => i === 0 || v === idx[i - 1] + 1);
  if (contiguous) return '第' + (idx[0] + 1) + '～' + (idx[idx.length - 1] + 1) + '章';
  return '第' + idx.map(i => i + 1).join('、') + '章';
}

/** 多章合并剧本 Prompt：按章均分字符预算防超 token */
function buildMultiChapterPrompt(bookTitle, chapters) {
  const list = chapters || [];
  const per = Math.max(1500, Math.floor(14000 / Math.max(1, list.length)));
  const body = list.map(c =>
    '【' + (c.title || '') + '】\n' + String(c.text || '').slice(0, per)).join('\n\n');
  const target = list.length <= 2 ? '1200~1800' : '1500~2200';
  return [
    '请把下面 ' + list.length + ' 章合并改写成一期双人对话播客剧本，串联各章脉络、点明章与章之间的逻辑关系。',
    '主持人 A（女声，引入与提问）和 B（男声，讲解与举例）自然对话，口语化，不要照读原文，不要编造原文没有的事实。',
    '总字数 ' + target + ' 字，每段 40~120 字，开头有开场、结尾有收束。',
    '只输出 JSON 数组，不要解释或 Markdown 代码块，格式：[{"speaker":"A","text":"..."},{"speaker":"B","text":"..."}]',
    '书名：《' + (bookTitle || '') + '》',
    '原文：\n' + body,
  ].join('\n');
}

/**
 * 整本书要点提取分批：每批字符预算内合并多章，单章超长取头尾摘录；
 * 批次上限 12，超限时加大每批章数（摘录更短），保证调用次数可控。
 */
function planDigestBatches(chapters, opts) {
  const maxBatches = (opts && opts.maxBatches) || 12;
  const list = (chapters || []).filter(c => chapterText(c).length >= 30 &&
    !chapterFilterReason(c, null));
  if (!list.length) return [];
  const perBatch = Math.ceil(list.length / maxBatches);
  const batches = [];
  for (let i = 0; i < list.length; i += perBatch) {
    const group = list.slice(i, i + perBatch);
    const per = Math.max(600, Math.floor(10000 / group.length));
    batches.push(group.map(c => {
      const t = chapterText(c);
      const excerpt = t.length <= per ? t
        : t.slice(0, Math.floor(per * 0.7)) + '\n……\n' + t.slice(-Math.floor(per * 0.3));
      return { title: c.title || '', text: excerpt };
    }));
  }
  return batches;
}

function buildDigestPrompt(bookTitle, batch) {
  return [
    '请提炼下面章节的要点，为之后汇总成全书播客做准备。',
    '每章输出：章节名 + 核心观点（1~2 句）+ 关键论据/例子（1 句）+ 一句金句或结论。只依据原文，不要编造。',
    '书名：《' + (bookTitle || '') + '》',
    (batch || []).map(c => '【' + c.title + '】\n' + c.text).join('\n\n'),
  ].join('\n');
}

function buildWholeBookPrompt(bookTitle, digests) {
  return [
    '请基于下面全书各章要点，写一期「全书精华」双人对话播客剧本，讲清这本书的核心主张、论证脉络、最值得记住的 3~5 个观点和适用边界。',
    '主持人 A（女声，引入与提问）和 B（男声，讲解与举例）自然对话，口语化，不要编造要点之外的事实。',
    '总字数 1800~2700 字（约 10~15 分钟），每段 40~120 字，开头点明这本书解决什么问题，结尾给出听众可带走的行动启发。',
    '只输出 JSON 数组，不要解释或 Markdown 代码块，格式：[{"speaker":"A","text":"..."},{"speaker":"B","text":"..."}]',
    '书名：《' + (bookTitle || '') + '》',
    '各章要点：\n' + (digests || []).join('\n\n'),
  ].join('\n');
}

/** 费用/调用估算提示（不写死价格，只报调用次数与合成字数） */
function estimateGenCost(mode, chapterCount, digestBatches) {
  if (mode === 'whole') {
    return { aiCalls: (digestBatches || 0) + 1, scriptChars: '1800~2700',
      hint: 'AI 调用约 ' + ((digestBatches || 0) + 1) + ' 次（逐批提取要点+汇总剧本），语音合成约 1800~2700 字，按你的 AI/TTS 服务商计费。' };
  }
  if (mode === 'multi') {
    return { aiCalls: 1, scriptChars: '1500~2200',
      hint: 'AI 调用 1 次，语音合成约 1500~2200 字，按你的 AI/TTS 服务商计费。' };
  }
  return { aiCalls: 1, scriptChars: '900~1400',
    hint: 'AI 调用 1 次，语音合成约 900~1400 字，按你的 AI/TTS 服务商计费。' };
}

module.exports.selectableChapters = selectableChapters;
module.exports.chapterFilterReason = chapterFilterReason;
module.exports.firstContentChapterIndex = firstContentChapterIndex;
module.exports.filterChaptersByQuery = filterChaptersByQuery;
module.exports.chapterRangeLabel = chapterRangeLabel;
module.exports.buildMultiChapterPrompt = buildMultiChapterPrompt;
module.exports.planDigestBatches = planDigestBatches;
module.exports.buildDigestPrompt = buildDigestPrompt;
module.exports.buildWholeBookPrompt = buildWholeBookPrompt;
module.exports.estimateGenCost = estimateGenCost;
module.exports.chapterText = chapterText;
