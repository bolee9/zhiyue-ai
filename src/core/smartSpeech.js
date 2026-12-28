'use strict';
/**
 * 智能朗读纯逻辑（可 node 单测）：对话识别、按性别线索选对话音色、
 * 语速自适应、章节标题播报风格。player 与离线缓存共用 planChunk，
 * 保证预取/缓存/正式播放的音色与语速（即缓存键）完全一致。
 * 两个开关默认关（settings.ttsDialogueVoice / ttsAdaptiveSpeed 为 falsy 即关），
 * 关闭时 planChunk 返回 {voiceId:null, speed:baseSpeed}，行为与旧版一致。
 */

/** 音色性别表（Azure + 硅基流动预置音色；表外音色不自动切换） */
const VOICE_GENDER = {
  'zh-CN-XiaoxiaoNeural': 'female',
  'zh-CN-XiaoyiNeural': 'female',
  'zh-CN-YunxiNeural': 'male',
  'zh-CN-YunjianNeural': 'male',
  'zh-CN-YunyangNeural': 'male',
  claire: 'female', anna: 'female', bella: 'female', diana: 'female',
  alex: 'male', benjamin: 'male', charles: 'male', david: 'male',
};
/** 对话默认音色（当前音色已是同性别时保留用户所选，不强切） */
const DIALOGUE_VOICES = {
  female: 'zh-CN-XiaoxiaoNeural',
  male: 'zh-CN-YunxiNeural',
};
/** 硅基流动音色对话默认（温柔女声 / 沉稳男声） */
const SILICONFLOW_DIALOGUE_VOICES = { female: 'claire', male: 'alex' };

const QUOTE_RE = /“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/g;
const SPEECH_VERBS = '说|道|问|喊|叫|答|笑|哭|怒|吼|嚷|叹|骂|嘀咕|喃喃|开口|出声';
const FEMALE_CUES = [
  [/她[^，。；：“「『]{0,6}(?:说|道|问|喊|叫|答|笑|哭|怒|开口)/, 3],
  [/她(?:的)?(?:声音|嗓音)/, 3],
  [/(?:女子|姑娘|小姐|夫人|少女|老太太|奶奶|阿姨|公主|女王|妻子|女儿|母亲|妈妈|姐姐|妹妹|女声|女孩子|女人|妇人|太太|嫂子|婶子|姑姑|姨妈|外婆|祖母)/, 2],
];
const MALE_CUES = [
  [/他[^，。；：“「『]{0,6}(?:说|道|问|喊|叫|答|笑|哭|怒|开口)/, 3],
  [/他(?:的)?(?:声音|嗓音)/, 3],
  [/(?:男子|先生|少年|老者|爷爷|叔叔|公子|皇帝|丈夫|儿子|父亲|爸爸|哥哥|弟弟|男声|男孩子|男人|汉子|大叔|伯伯|舅舅|外公|祖父|老头|小伙子)/, 2],
];

function quotedParts(text) {
  return String(text || '').match(QUOTE_RE) || [];
}

/**
 * 分析一片段：是否对话、引号占比、说话人性别线索。
 * prevText 为上一片段/段落文本：纯对话片段本身无线索时借上文判断（如「她说：」在上一段）。
 */
function analyzeChunk(text, prevText) {
  const t = String(text || '');
  const compact = t.replace(/\s/g, '');
  const quoted = quotedParts(t).join('').replace(/\s/g, '');
  const quoteRatio = compact.length ? quoted.length / compact.length : 0;
  const narration = t.replace(QUOTE_RE, '');
  const hasSpeechVerb = new RegExp(SPEECH_VERBS).test(narration);
  // 长对白被切分后，后续片段可能没有引号：上文引号未闭合即视为对白延续
  const prev = String(prevText || '');
  const unclosedQuote = (prev.match(/[“「『]/g) || []).length >
    (prev.match(/[”」』]/g) || []).length;
  const isDialogue = quoteRatio >= 0.35 || (quoted.length > 0 && hasSpeechVerb) ||
    /^[“「『"]/.test(compact) || unclosedQuote;
  // 性别线索只看引号外旁白 + 上文，避免对白内容里的「她/他」误判说话人
  const context = String(prevText || '').replace(QUOTE_RE, '') + ' ' + narration;
  let female = 0, male = 0;
  for (const [re, w] of FEMALE_CUES) if (re.test(context)) female += w;
  for (const [re, w] of MALE_CUES) if (re.test(context)) male += w;
  const speakerGender = female > male ? 'female' : male > female ? 'male' : null;
  return {
    isDialogue,
    quoteRatio: Math.round(quoteRatio * 1000) / 1000,
    speakerGender,
    isQuestion: /[？?]/.test(t),
    isExclaim: /[！!]/.test(t),
  };
}

/**
 * 对话音色选择：开关关/非对话/无线索/当前音色不在 Azure 表内（如 OpenAI 音色）
 * 一律返回 null（保持当前音色）；当前已是同性别音色也返回 null（尊重用户选择）。
 */
function chooseDialogueVoice({ text, prevText, currentVoice, enabled }) {
  if (!enabled || !VOICE_GENDER[currentVoice]) return null;
  const a = analyzeChunk(text, prevText);
  if (!a.isDialogue || !a.speakerGender) return null;
  if (VOICE_GENDER[currentVoice] === a.speakerGender) return null;
  const table = ['claire', 'anna', 'bella', 'diana',
    'alex', 'benjamin', 'charles', 'david'].includes(currentVoice)
    ? SILICONFLOW_DIALOGUE_VOICES : DIALOGUE_VOICES;
  return table[a.speakerGender];
}

function clampSpeed(v) {
  return Math.round(Math.min(2.5, Math.max(0.8, v)) * 10000) / 10000;
}

/** 语速自适应：对话 +5%（更口语）、旁白 -3%（更沉稳）；标题慢速见 titlePlan */
function adaptiveSpeed(baseSpeed, { isDialogue, enabled }) {
  const base = Number(baseSpeed) || 1;
  if (!enabled) return clampSpeed(base);
  return clampSpeed(base * (isDialogue ? 1.05 : 0.97));
}

/** 章节标题播报风格：慢速 12% + 播后停顿（开关关时与旧版一致） */
function titlePlan(baseSpeed, enabled) {
  const base = Number(baseSpeed) || 1;
  if (!enabled) return { speed: clampSpeed(base), pauseAfterMs: 0 };
  return { speed: clampSpeed(base * 0.88), pauseAfterMs: 600 };
}

/**
 * 一片段的完整朗读计划 {voiceId, speed, pauseAfterMs, analysis}。
 * voiceId=null 表示用当前音色。player/预取/离线缓存必须都走这里，缓存键才一致。
 */
function planChunk(text, opts) {
  const o = opts || {};
  const baseSpeed = Number(o.baseSpeed) || 1;
  if (o.isTitle) {
    const tp = titlePlan(baseSpeed, !!o.adaptiveSpeed);
    return { voiceId: null, speed: tp.speed, pauseAfterMs: tp.pauseAfterMs,
      analysis: analyzeChunk(text, o.prevText) };
  }
  const analysis = analyzeChunk(text, o.prevText);
  const voiceId = chooseDialogueVoice({
    text, prevText: o.prevText, currentVoice: o.currentVoice,
    enabled: !!o.dialogueVoice,
  });
  const speed = adaptiveSpeed(baseSpeed,
    { isDialogue: analysis.isDialogue, enabled: !!o.adaptiveSpeed });
  return { voiceId, speed, pauseAfterMs: 0, analysis };
}

module.exports = {
  VOICE_GENDER, DIALOGUE_VOICES, SILICONFLOW_DIALOGUE_VOICES, analyzeChunk, chooseDialogueVoice,
  adaptiveSpeed, titlePlan, planChunk, clampSpeed,
};
