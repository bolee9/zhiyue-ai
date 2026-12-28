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
