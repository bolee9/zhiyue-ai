'use strict';
/** 双人对话播客生成纯逻辑：剧本 Prompt/解析/校验/TTS 计划/文稿同步定位（可单测） */

const MOSS_MODEL = 'fnlp/MOSS-TTSD-v0.5';
const COSY_MODEL = 'FunAudioLLM/CosyVoice2-0.5B';

function buildScriptPrompt(bookTitle, chapterTitle, chapterText, opts) {
  const text = String(chapterText || '').slice(0, 12000);
  const o = normalizeGenOptions(opts);
  return [
    '请把下面这一章改写成双人对话播客剧本。',
    hostPromptLine(o) + '自然对话，口语化、有来有回，不要照读原文，不要编造原文没有的事实。',
    stylePromptLine(o),
    '总字数约 ' + o.targetChars + ' 字（约 ' + o.minutes + ' 分钟，上下浮动 15%），每段 40~120 字，开头有开场、结尾有收束。' + nextPreviewLine(o),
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
function buildMultiChapterPrompt(bookTitle, chapters, opts) {
  const o = normalizeGenOptions(opts);
  const list = chapters || [];
  const per = Math.max(1500, Math.floor(14000 / Math.max(1, list.length)));
  const body = list.map(c =>
    '【' + (c.title || '') + '】\n' + String(c.text || '').slice(0, per)).join('\n\n');
  const target = opts && opts.minutes ? String(o.targetChars)
    : (list.length <= 2 ? '1200~1800' : '1500~2200');
  return [
    '请把下面 ' + list.length + ' 章合并改写成一期双人对话播客剧本，串联各章脉络、点明章与章之间的逻辑关系。',
    hostPromptLine(o) + '自然对话，口语化，不要照读原文，不要编造原文没有的事实。',
    stylePromptLine(o),
    '总字数约 ' + target + ' 字，每段 40~120 字，开头有开场、结尾有收束。' + nextPreviewLine(o),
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

function buildWholeBookPrompt(bookTitle, digests, opts) {
  const o = normalizeGenOptions(opts);
  return [
    '请基于下面全书各章要点，写一期「全书精华」双人对话播客剧本，讲清这本书的核心主张、论证脉络、最值得记住的 3~5 个观点和适用边界。',
    hostPromptLine(o) + '自然对话，口语化，不要编造要点之外的事实。',
    stylePromptLine(o),
    '总字数约 ' + o.targetChars + ' 字（约 ' + o.minutes + ' 分钟，上下浮动 15%），每段 40~120 字，开头点明这本书解决什么问题，结尾给出听众可带走的行动启发。' + nextPreviewLine(o),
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

/* ---------- v0.6.7 第二批：双主播/风格/时长费用/队列/逐字稿/生成列表 ---------- */
const { SILICONFLOW_VOICES, AZURE_VOICES } = require('./ttsConfig');

/** 可选主播音色：硅基流动 8 音色 + Azure 5 音色，带默认人设名 */
const HOST_VOICES = [
  ...SILICONFLOW_VOICES.map(v => ({ platform: 'siliconflow', voiceId: v.id,
    label: v.name, defaultName: v.name.split(' ')[0],
    persona: /女/.test(v.name) ? '负责引入与提问，亲切好奇' : '负责讲解与举例，沉稳清晰' })),
  ...AZURE_VOICES.map(v => ({ platform: 'azure', voiceId: v.id,
    label: 'Azure · ' + v.name, defaultName: v.name.split(' · ')[0],
    persona: /女/.test(v.name) ? '负责引入与提问，亲切好奇' : '负责讲解与举例，沉稳清晰' })),
];

const PODCAST_STYLES = [
  { key: 'explain', label: '讲解提问', prompt: '搭配风格：讲解提问——A 提问追问，B 系统讲解并举例，节奏明快。' },
  { key: 'academic', label: '严肃学术', prompt: '搭配风格：严肃学术——用语严谨，交代概念定义、论证结构与适用边界，少闲聊。' },
  { key: 'casual', label: '轻松闲聊', prompt: '搭配风格：轻松闲聊——像朋友聊天，可带生活化比喻与轻微幽默，但不编造原文事实。' },
  { key: 'debate', label: '正反辩论', prompt: '搭配风格：正反辩论——A 站支持方、B 站质疑方（或互换），围绕核心观点交锋，最后归纳共识与分歧。' },
];

const DURATION_OPTIONS = [5, 10, 20];
const CHARS_PER_MIN = 180; // 与 scriptStats.estMin 同口径

function findHostVoice(platform, voiceId) {
  return HOST_VOICES.find(v => v.platform === platform && v.voiceId === voiceId) || null;
}

function normalizeHost(host, fallbackVoice) {
  const fb = fallbackVoice || HOST_VOICES[0];
  const v = (host && findHostVoice(host.platform, host.voiceId)) || fb;
  return {
    platform: v.platform, voiceId: v.voiceId,
    name: String((host && host.name) || '').trim() || v.defaultName,
    persona: String((host && host.persona) || '').trim() || v.persona,
  };
}

function normalizeHosts(hosts) {
  const h = hosts || {};
  return {
    a: normalizeHost(h.a, HOST_VOICES[0]), // claire 温柔女声
    b: normalizeHost(h.b, HOST_VOICES[4]), // alex 沉稳男声
  };
}

function targetCharsForMinutes(minutes) {
  const m = DURATION_OPTIONS.includes(Number(minutes)) ? Number(minutes) : 10;
  return m * CHARS_PER_MIN;
}

function normalizeGenOptions(opts) {
  const o = opts || {};
  const minutes = DURATION_OPTIONS.includes(Number(o.minutes)) ? Number(o.minutes) : 10;
  const style = PODCAST_STYLES.some(s => s.key === o.style) ? o.style : 'explain';
  return {
    hosts: normalizeHosts(o.hosts), style, minutes,
    targetChars: targetCharsForMinutes(minutes),
    nextPreview: String(o.nextPreview || '').trim(),
  };
}

function hostPromptLine(o) {
  const h = o.hosts;
  return '主持人 A「' + h.a.name + '」（' + h.a.persona + '）和 B「' + h.b.name +
    '」（' + h.b.persona + '）';
}
function stylePromptLine(o) {
  return PODCAST_STYLES.find(s => s.key === o.style).prompt;
}
function nextPreviewLine(o) {
  return o.nextPreview
    ? '结尾用一两句预告下一期：「' + o.nextPreview + '」，吊起听众兴趣，但不要剧透细节。' : '';
}

/**
 * 双主播合成计划：逐段模式按主播平台/音色分配配置（音色真生效、支持单句重录）；
 * MOSS 模式整段对话模型（[S1]/[S2]，主播音色不生效，界面须明说）。
 * 缺对应平台配置时返回 {mode:'none', reason}，不假装能合成。
 */
function chooseHostTtsPlan(settings, hosts, synthMode) {
  const configs = (settings && settings.ttsConfigs) || [];
  const silicon = configs.find(c => c.platform === 'siliconflow' && c.token);
  const h = normalizeHosts(hosts);
  if (synthMode === 'moss') {
    if (!silicon) return { mode: 'none', reason: 'MOSS 双人模型需要硅基流动配置（填 Key 后可用）' };
    return { mode: 'moss', config: silicon, model: MOSS_MODEL, hosts: h,
      fallback: null };
  }
  const configFor = host => {
    if (host.platform === 'siliconflow') return silicon || null;
    return configs.find(c => c.platform === 'azure' || c.platform === 'custom') || null;
  };
  const configA = configFor(h.a); const configB = configFor(h.b);
  if (!configA || !configB) {
    const missing = [!configA && h.a, !configB && h.b].filter(Boolean)
      .map(x => x.name + '（' + (x.platform === 'siliconflow' ? '硅基流动' : 'Azure 代理') + '）');
    return { mode: 'none', hosts: h,
      reason: '主播 ' + missing.join('、') + ' 缺少对应语音配置，请到「设置 → 朗读与音色」添加，或换一位已有配置的音色' };
  }
  return { mode: 'dual', hosts: h, configA, configB,
    modelA: configA.platform === 'siliconflow' ? COSY_MODEL : (configA.model || ''),
    modelB: configB.platform === 'siliconflow' ? COSY_MODEL : (configB.model || ''),
    voiceA: h.a.voiceId, voiceB: h.b.voiceId };
}

/** 某句的合成配置（逐段/MOSS 共用入口，单句重录同路径） */
function segmentSynthConfig(plan, segment) {
  if (!plan || plan.mode === 'none') return null;
  if (plan.mode === 'moss') {
    return { config: { ...plan.config, model: plan.model, voice: 'claire' },
      text: mossText(segment) };
  }
  const isB = segment.speaker === 'B';
  const base = isB ? plan.configB : plan.configA;
  return {
    config: { ...base, model: isB ? plan.modelB : plan.modelA,
      voice: isB ? plan.voiceB : plan.voiceA },
    text: segment.text,
  };
}

/**
 * 费用预估（估算，标注口径）：现有配置说明只写「按字符计费、价格以官网为准」，
 * 无可靠单价可写死，故分别估 AI 调用/输入输出字符与合成字符，不编造金额。
 */
function estimateGenCostV2({ mode, minutes, chapterCount, digestBatches, inputChars }) {
  const target = targetCharsForMinutes(minutes);
  const aiCalls = mode === 'whole' ? (digestBatches || 0) + 1 : 1;
  const aiInputChars = Math.max(0, Math.round(inputChars || 0));
  return {
    aiCalls, aiInputChars, scriptChars: target, ttsChars: target,
    minutes: DURATION_OPTIONS.includes(Number(minutes)) ? Number(minutes) : 10,
    hint: '估算：AI 调用约 ' + aiCalls + ' 次（输入约 ' + aiInputChars +
      ' 字、剧本输出约 ' + target + ' 字）；语音合成约 ' + target +
      ' 字。按你的 AI/TTS 服务商字符单价计费，价格以官网为准。',
  };
}

function sumEstimates(list) {
  const items = list || [];
  const sum = k => items.reduce((n, x) => n + (x[k] || 0), 0);
  return { episodes: items.length, aiCalls: sum('aiCalls'),
    aiInputChars: sum('aiInputChars'), scriptChars: sum('scriptChars'),
    ttsChars: sum('ttsChars'),
    hint: '共 ' + items.length + ' 期估算：AI 调用约 ' + sum('aiCalls') +
      ' 次（输入约 ' + sum('aiInputChars') + ' 字、剧本约 ' + sum('scriptChars') +
      ' 字）；语音合成约 ' + sum('ttsChars') + ' 字。按服务商字符单价计费，价格以官网为准。' };
}

/** 生成后实际记账展示（实际字符数，非金额） */
function actualCostText(actual) {
  if (!actual) return '';
  const parts = [];
  if (actual.aiCalls) parts.push('AI 调用 ' + actual.aiCalls + ' 次');
  if (actual.aiInputChars) parts.push('AI 输入 ' + actual.aiInputChars + ' 字');
  if (actual.aiOutputChars) parts.push('剧本 ' + actual.aiOutputChars + ' 字');
  if (actual.ttsChars) parts.push('合成 ' + actual.ttsChars + ' 字');
  if (actual.rerecordChars) parts.push('重录 ' + actual.rerecordChars + ' 字');
  return parts.length ? '实际用量：' + parts.join(' · ') + '（按服务商字符单价计费）' : '';
}

/** 剧本折叠状态（纯逻辑）：默认展开，生成完成后可折叠腾屏 */
function nextScriptFold(state, action) {
  if (action === 'toggle') return { folded: !state.folded };
  if (action === 'fold') return { folded: true };
  if (action === 'unfold') return { folded: false };
  return state;
}

/** 单句重录计划：分段文件齐全才可替换；旧节目无分段文件如实提示整期重生成 */
function rerecordPlan(episode, segmentIndex, synthMode) {
  const script = (episode && episode.script) || [];
  const seg = script[segmentIndex];
  if (!seg) return { ok: false, reason: '找不到这一句' };
  const files = (episode && episode.segmentFiles) || [];
  if (files.length !== script.length || !files[segmentIndex]) {
    return { ok: false, needsRegenerate: true,
      reason: '这期是旧版整段合成、没有分段音频文件，无法只换一句；请重新生成本期（新版逐段合成后可单句重录）' };
  }
  return { ok: true, index: segmentIndex, chars: seg.text.length,
    mode: synthMode || episode.synthMode || 'dual',
    hint: '重录这一句约合成 ' + seg.text.length + ' 字，按服务商字符单价计费；其余句子不变。' };
}

/** 逐字稿时间轴：按句字数占比估算每句起止（有实际段时长时优先用实际边界） */
function buildTimeline(script, durationSec, segmentDurations) {
  const list = script || [];
  const totalChars = list.reduce((n, x) => n + x.text.length, 0) || 1;
  const dur = Math.max(0, Number(durationSec) || 0);
  const actual = Array.isArray(segmentDurations) &&
    segmentDurations.length === list.length &&
    segmentDurations.every(d => Number(d) > 0);
  const totalActual = actual ? segmentDurations.reduce((a, b) => a + Number(b), 0) : 0;
  let acc = 0;
  return list.map((seg, i) => {
    const ratio = actual ? Number(segmentDurations[i]) / totalActual
      : seg.text.length / totalChars;
    const startSec = acc * dur;
    acc += ratio;
    return { index: i, speaker: seg.speaker, startSec: Math.round(startSec * 10) / 10,
      endSec: Math.round(acc * dur * 10) / 10, startRatio: startSec / (dur || 1),
      source: seg.source || '' };
  });
}

function segmentIndexAtTime(timeline, posSec, durSec) {
  if (!timeline || !timeline.length) return 0;
  if (!durSec) return 0;
  const pos = Math.min(durSec, Math.max(0, Number(posSec) || 0));
  // 时间轴按生成时估算时长存，播放时按实际总时长等比缩放定位
  const storedDur = timeline[timeline.length - 1].endSec || durSec;
  const scaled = storedDur ? pos / durSec * storedDur : pos;
  for (let i = 0; i < timeline.length; i++) {
    if (scaled < timeline[i].endSec) return i;
  }
  return timeline.length - 1;
}

function segmentSeekRatio(timeline, index) {
  if (!timeline || !timeline[index]) return 0;
  const dur = timeline[timeline.length - 1].endSec || 1;
  return Math.min(1, Math.max(0, timeline[index].startSec / dur));
}

/* ----- 后台生成队列状态机（纯逻辑，runner 负责执行与持久化） ----- */
const GEN_JOB_STATUSES = ['queued', 'running', 'paused', 'done', 'failed', 'cancelled'];

function createGenJob(fields, now) {
  return {
    id: fields.id || ('job-' + (now || Date.now()) + '-' +
      Math.random().toString(36).slice(2, 7)),
    kind: fields.kind || 'full', // full=剧本+合成 | synth=已有剧本只合成
    status: 'queued', progress: '', progressRatio: 0,
    bookId: fields.bookId || '', bookTitle: fields.bookTitle || '',
    coverFile: fields.coverFile || '', mode: fields.mode || 'single',
    chapterIndices: fields.chapterIndices || [], scopeLabel: fields.scopeLabel || '',
    hosts: normalizeHosts(fields.hosts), style: fields.style || 'explain',
    minutes: fields.minutes || 10, synthMode: fields.synthMode || 'dual',
    introOutro: fields.introOutro !== false,
    script: fields.script || null, nextPreview: fields.nextPreview || '',
    seasonId: fields.seasonId || '', seasonLabel: fields.seasonLabel || '',
    estimate: fields.estimate || null, aiActual: fields.aiActual || null,
    episodeId: '', error: '', createdAt: now || Date.now(),
  };
}

/** 状态迁移：非法迁移原样返回（防暂停/取消竞态把终态改活） */
function transitionGenJob(job, action, patch) {
  const allowed = {
    start: ['queued'], pause: ['queued', 'running'],
    resume: ['paused'], cancel: ['queued', 'running', 'paused'],
    done: ['running'], fail: ['running', 'queued'],
    requeue: ['failed', 'running'],
  };
  if (!allowed[action] || !allowed[action].includes(job.status)) return job;
  const status = { start: 'running', pause: 'paused', resume: 'queued',
    cancel: 'cancelled', done: 'done', fail: 'failed', requeue: 'queued' }[action];
  return { ...job, ...(patch || {}), status };
}

function nextQueuedJob(queue) {
  return (queue || []).find(j => j.status === 'queued') || null;
}

function queueSummary(queue) {
  const list = queue || [];
  const count = s => list.filter(j => j.status === s).length;
  return { total: list.length, queued: count('queued'), running: count('running'),
    paused: count('paused'), done: count('done'), failed: count('failed'),
    cancelled: count('cancelled'),
    active: count('queued') + count('running') + count('paused') };
}

/** 持久化恢复：重启时 running 任务回到 queued 从头跑（不假装断点续合成） */
function restoreGenQueue(saved) {
  return (Array.isArray(saved) ? saved : [])
    .filter(j => j && GEN_JOB_STATUSES.includes(j.status))
    .map(j => j.status === 'running'
      ? { ...j, status: 'queued', progress: '上次生成中断，已重新排队' } : j)
    .filter(j => ['queued', 'paused', 'failed'].includes(j.status));
}

/** 连续剧计划：整本书按章一季，每期带下期预告 */
function planSeason(bookTitle, chapters, opts) {
  const list = selectableChapters(chapters).filter(x => !x.filtered);
  return list.map((item, i) => ({
    chapterIndex: item.index, chapterTitle: item.title,
    scopeLabel: item.title,
    nextPreview: i + 1 < list.length
      ? '《' + bookTitle + '》' + list[i + 1].title : '',
    estimate: estimateGenCostV2({ mode: 'single', minutes: (opts || {}).minutes,
      inputChars: Math.min(12000, item.chars) }),
  }));
}

/** 自动封面规格：原书封面优先，程序化封面卡兜底（色板按书名哈希稳定） */
const COVER_PALETTES = [
  ['#1F3D33', '#E8C87E'], ['#3A2E4F', '#E8C87E'], ['#5B2A2A', '#F0D9A8'],
  ['#22455B', '#A8D8EA'], ['#4A3B1F', '#F5EFE0'], ['#2E4A2E', '#CFE8C8'],
];
function coverSpecFor(bookTitle, scopeLabel, hosts) {
  const s = String(bookTitle || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  const [bg, fg] = COVER_PALETTES[h % COVER_PALETTES.length];
  const hs = normalizeHosts(hosts);
  return { bg, fg, bookTitle: s, scopeLabel: scopeLabel || '',
    hostsLabel: hs.a.name + ' × ' + hs.b.name, badge: 'AI 生成' };
}

/** 片头片尾方案：无内置音乐资源，用程序生成提示音顺序播放（非混音，明说） */
function introOutroPlan(enabled) {
  return enabled
    ? { enabled: true, kind: 'chime-sequence',
        label: '片头/片尾提示音（顺序播放，非背景音乐混音）' }
    : { enabled: false, kind: 'none', label: '无片头片尾' };
}

/**
 * 跳转 nonce 只消费一次（v0.6.8 导航修复）：App 层的 generatedFocus/
 * historyFocus 在消费后不清空，页面因切 Tab/历史页进出重挂载时 effect
 * 会拿旧 nonce 再触发一次，把用户送回「AI 生成」详情/历史页（返回一次
 * 先回 AI 生成、第二次才回正常界面的根因）。每个消费方持一个 gate
 * 实例（模块级，跨重挂载存活）：同一 nonce 只放行第一次，新 nonce
 * （新一次生成完成/新一次跳转）照常放行。
 */
function createOnceNonceGate() {
  let last = null;
  return nonce => {
    if (!nonce || nonce === last) return false;
    last = nonce;
    return true;
  };
}

/** 旧节目缺 id 时按 url/标题/时间派生稳定 id（列表 key/进度表不丢行） */
function legacyEpisodeId(e) {
  const s = String(e.url || e.audioUrl || e.fileUri || e.uri || '') + '|' +
    String(e.title || e.name || '') + '|' + String(e.createdAt || e.created_at || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return 'gen-legacy-' + h.toString(36);
}

/**
 * 旧已生成节目兼容：补默认字段、认别名字段，缺 id/url/title 也不丢弃
 * （v0.6.6 形状 {id,title,url,script,bookTitle,chapterTitle,modeLabel,
 * createdAt,durationSec} 与圆桌会简形状 {id,title,url,script,modeLabel,
 * createdAt,durationSec} 都能读出；更旧/导入数据可能用别名字段）。
 */
function normalizeGeneratedEpisode(ep) {
  const e = (ep && typeof ep === 'object') ? ep : {};
  const hosts = normalizeHosts(e.hosts);
  const bookTitle = e.bookTitle || e.bookName || '';
  const chapterTitle = e.chapterTitle || e.scopeLabel || e.chapter || '';
  const createdRaw = e.createdAt || e.created_at || e.date || 0;
  const createdAt = typeof createdRaw === 'number' ? createdRaw
    : (Date.parse(createdRaw) || 0);
  return {
    ...e,
    id: e.id || e.epId || legacyEpisodeId(e),
    title: e.title || e.name ||
      (bookTitle ? '《' + bookTitle + '》' + chapterTitle : '') || '未命名节目',
    url: e.url || e.audioUrl || e.fileUri || e.audioUri || e.uri || '',
    bookTitle, chapterTitle,
    hosts, style: e.style || 'explain', minutes: e.minutes || 0,
    synthMode: e.synthMode || (e.modeLabel && /MOSS/.test(e.modeLabel) ? 'moss' : 'dual'),
    script: Array.isArray(e.script) ? e.script : [],
    segmentFiles: Array.isArray(e.segmentFiles) ? e.segmentFiles : [],
    timeline: Array.isArray(e.timeline) ? e.timeline : [],
    coverUri: e.coverUri || e.coverUrl || e.cover || '',
    coverSpec: e.coverSpec || coverSpecFor(bookTitle, chapterTitle, hosts),
    introOutro: !!e.introOutro, costActual: e.costActual || null,
    durationSec: e.durationSec || e.durSec || e.duration || 0,
    createdAt,
    seasonLabel: e.seasonLabel || '',
  };
}

/** 生成列表行映射：进度/未听圆点/主播/日期（progress 为播客进度表） */
function generatedEpisodeRows(episodes, progress, nowId) {
  const prog = progress || {};
  // 存储被写坏成非数组时不崩列表；数组里的旧节目一律归一保留、不丢弃
  const list = Array.isArray(episodes) ? episodes : [];
  return list.filter(raw => raw && typeof raw === 'object').map(raw => {
    const ep = normalizeGeneratedEpisode(raw);
    const p = prog[ep.id] || {};
    const pos = Number(p.posSec) || 0;
    const dur = Number(p.durSec) || ep.durationSec || 0;
    const ratio = dur > 0 ? Math.min(1, pos / dur) : 0;
    const d = ep.createdAt ? new Date(ep.createdAt) : null;
    return {
      ep, id: ep.id, title: ep.title,
      hostsLabel: ep.hosts.a.name + ' × ' + ep.hosts.b.name,
      durationLabel: ep.durationSec
        ? '约 ' + Math.max(1, Math.round(ep.durationSec / 60)) + ' 分钟' : '',
      dateLabel: d ? (d.getMonth() + 1) + '月' + d.getDate() + '日' : '',
      progressRatio: ratio, unplayed: pos <= 0,
      finished: ratio >= 0.98, current: !!nowId && ep.id === nowId,
      costLabel: actualCostText(ep.costActual),
    };
  });
}

/** 选书搜索（书名/作者，不截断展示由 UI 负责） */
function filterBooksByQuery(books, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return books || [];
  return (books || []).filter(b =>
    String(b.title || '').toLowerCase().includes(q) ||
    String(b.author || '').toLowerCase().includes(q));
}

Object.assign(module.exports, {
  HOST_VOICES, PODCAST_STYLES, DURATION_OPTIONS, CHARS_PER_MIN,
  findHostVoice, normalizeHost, normalizeHosts, targetCharsForMinutes,
  normalizeGenOptions, chooseHostTtsPlan, segmentSynthConfig,
  estimateGenCostV2, sumEstimates, actualCostText, nextScriptFold,
  rerecordPlan, buildTimeline, segmentIndexAtTime, segmentSeekRatio,
  GEN_JOB_STATUSES, createGenJob, transitionGenJob, nextQueuedJob,
  queueSummary, restoreGenQueue, planSeason, coverSpecFor, introOutroPlan,
  normalizeGeneratedEpisode, generatedEpisodeRows, filterBooksByQuery,
  createOnceNonceGate, legacyEpisodeId,
});
