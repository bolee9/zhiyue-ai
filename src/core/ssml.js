'use strict';
/**
 * Azure SSML 自然度生成（纯逻辑单测；tts-proxy/worker.js 内嵌同一逻辑部署）。
 * 标点差异化停顿、对话引号语气区分、express-as 风格（按音色可用性）、prosody。
 */
const VOICE_STYLES = {
  'zh-CN-XiaoxiaoNeural': ['narration-relaxed', 'cheerful', 'gentle', 'lyrical'],
  'zh-CN-YunxiNeural': ['narration-relaxed', 'cheerful', 'gentle'],
  'zh-CN-YunjianNeural': ['narration-relaxed', 'gentle'],
  'zh-CN-XiaoyiNeural': ['cheerful', 'gentle', 'narration-relaxed'],
  'zh-CN-YunyangNeural': ['narration-relaxed', 'gentle'],
};
const STYLE_OPTIONS = [
  { key: '', label: '自然（默认）' },
  { key: 'narration-relaxed', label: '舒缓旁白' },
  { key: 'gentle', label: '温柔' },
  { key: 'cheerful', label: '愉快' },
  { key: 'lyrical', label: '抒情' },
];

function escXml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 一段纯文本 -> 带标点停顿的 SSML 片段 */
function punctuatedSsml(text) {
  let out = '';
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    out += escXml(c);
    const next = s[i + 1];
    if (next && '”’」』）)'.includes(next)) continue; // 停顿加在引号后
    if ('。！？!?'.includes(c)) out += '<break time="420ms"/>';
    else if ('；;'.includes(c)) out += '<break time="300ms"/>';
    else if ('，,、'.includes(c)) out += '<break time="160ms"/>';
    else if (c === '：' || c === ':') out += '<break time="220ms"/>';
    else if (c === '…' && s[i - 1] !== '…') out += '<break time="380ms"/>';
    else if (c === '—' && s[i - 1] !== '—') out += '<break time="240ms"/>';
  }
  return out;
}

/** 对话引号内语气区分：引号内略升调+稍快，旁白正常 */
function dialogueSsml(text) {
  const parts = String(text || '').split(/(“[^”]*”|「[^」]*」|『[^』]*』)/g).filter(Boolean);
  return parts.map(part => {
    if (/^[“「『]/.test(part)) {
      return '<prosody pitch="+4%" rate="+2%">' + punctuatedSsml(part) + '</prosody>';
    }
    return punctuatedSsml(part);
  }).join('');
}

function buildSsml({ text, voice, speed, style }) {
  const v = VOICE_STYLES[voice] ? voice : 'zh-CN-XiaoxiaoNeural';
  const rate = Math.round(((Number(speed) || 1) - 1) * 100);
  const rateStr = (rate >= 0 ? '+' : '') + rate + '%';
  const useStyle = style && VOICE_STYLES[v].includes(style) ? style : '';
  const inner = dialogueSsml(text);
  const styled = useStyle
    ? `<mstts:express-as style="${useStyle}">${inner}</mstts:express-as>` : inner;
  return '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" ' +
    'xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="zh-CN">' +
    `<voice name="${v}"><prosody rate="${rateStr}" pitch="+0%">${styled}</prosody></voice></speak>`;
}

module.exports = { VOICE_STYLES, STYLE_OPTIONS, escXml, punctuatedSsml, dialogueSsml, buildSsml };
