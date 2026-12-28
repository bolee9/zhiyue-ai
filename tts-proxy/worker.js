// 知阅 AI 语音代理（Cloudflare Workers）
// 客户端协议: POST /tts {text, voice, speed, style, title?} -> audio/mpeg
// 环境变量（在 Cloudflare 后台设置，不要写进代码）：
//   AZURE_KEY      Azure Speech 订阅密钥
//   AZURE_REGION   如 eastasia / southeastasia
//   PROXY_TOKEN    可选，客户端请求头 X-Proxy-Token 校验，防别人盗用
// SSML 自然度：标点差异化停顿、长句呼吸停顿、对话/疑问/感叹语气区分、
// 关键词重音（prosody）、章节标题慢速停顿、express-as 风格。
// 与 src/core/ssml.js 同一逻辑（单测覆盖同步校验），改动请两处同步。
const VOICE_STYLES = {
  'zh-CN-XiaoxiaoNeural': ['narration-relaxed', 'cheerful', 'gentle', 'lyrical'],
  'zh-CN-YunxiNeural': ['narration-relaxed', 'cheerful', 'gentle'],
  'zh-CN-YunjianNeural': ['narration-relaxed', 'gentle'],
  'zh-CN-XiaoyiNeural': ['cheerful', 'gentle', 'narration-relaxed'],
  'zh-CN-YunyangNeural': ['narration-relaxed', 'gentle'],
};
/** 重音关键词（叙事转折/强调词，命中时升调放慢读出） */
const EMPHASIS_KEYWORDS = [
  '突然', '竟然', '终于', '必须', '千万', '绝对', '从未', '永远', '立刻',
  '马上', '居然', '偏偏', '万万', '无论如何', '意想不到', '出乎意料',
];

function escXml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 一段纯文本 -> 带标点停顿/呼吸停顿/关键词重音的 SSML 片段 */
function punctuatedSsml(text) {
  const s = String(text || '');
  // 先切出重音关键词，逐段处理标点，避免标签内被插入 break
  const kwRe = new RegExp('(' + EMPHASIS_KEYWORDS.join('|') + ')', 'g');
  return s.split(kwRe).filter(Boolean).map(part => {
    if (EMPHASIS_KEYWORDS.includes(part)) {
      return '<prosody pitch="+6%" rate="-4%">' + escXml(part) + '</prosody>';
    }
    let out = '';
    let sinceBreak = 0;
    for (let i = 0; i < part.length; i++) {
      const c = part[i];
      out += escXml(c);
      sinceBreak++;
      const next = part[i + 1];
      if (next && '”’」』）)'.includes(next)) continue; // 停顿加在引号后
      if ('”’」』'.includes(c) && '。！？!?'.includes(part[i - 1] || '')) {
        out += '<break time="420ms"/>'; sinceBreak = 0;
      }
      else if ('。！？!?'.includes(c)) { out += '<break time="420ms"/>'; sinceBreak = 0; }
      else if ('；;'.includes(c)) { out += '<break time="300ms"/>'; sinceBreak = 0; }
      else if ('，,、'.includes(c)) { out += '<break time="160ms"/>'; sinceBreak = 0; }
      else if (c === '：' || c === ':') { out += '<break time="220ms"/>'; sinceBreak = 0; }
      else if (c === '…' && part[i - 1] !== '…') { out += '<break time="380ms"/>'; sinceBreak = 0; }
      else if (c === '—' && part[i - 1] !== '—') { out += '<break time="240ms"/>'; sinceBreak = 0; }
      // 长句呼吸停顿：连续 48 字无停顿时，在虚词后轻停一口气
      else if (sinceBreak >= 48 && '的了是在和与而但却就都也还把被让给对从到'.includes(c) &&
               next && !'，。！？；：、”’」』'.includes(next)) {
        out += '<break time="180ms"/>';
        sinceBreak = 0;
      }
    }
    return out;
  }).join('');
}

/** 句末语气 -> prosody 参数（对话/旁白 × 陈述/疑问/感叹） */
function moodProsody(isDialogue, sentence) {
  const tail = String(sentence).replace(/[”’」』）)\s]+$/, '');
  const last = tail[tail.length - 1];
  if (last === '？' || last === '?') {
    return isDialogue ? 'pitch="+9%" rate="+1%"' : 'pitch="+5%" rate="+0%"';
  }
  if (last === '！' || last === '!') {
    return isDialogue ? 'pitch="+7%" rate="+5%"' : 'pitch="+4%" rate="+3%"';
  }
  return isDialogue ? 'pitch="+4%" rate="+2%"' : null; // 旁白陈述不包裹
}

/** 按句末标点拆句（连续标点/闭引号归前句，拼接不丢字） */
function splitSentences(text) {
  const t = String(text || '');
  const out = [];
  let start = 0;
  for (let i = 0; i < t.length; i++) {
    if (!'。！？!?'.includes(t[i])) continue;
    let j = i + 1;
    while (j < t.length && '。！？!?…”’」』）)'.includes(t[j])) j++;
    out.push(t.slice(start, j));
    start = j;
    i = j - 1;
  }
  if (start < t.length) out.push(t.slice(start));
  return out.length ? out : [t];
}

/** 一段文本按句拆分并按语气包裹 prosody（单层包裹，不嵌套） */
function moodSsml(text, isDialogue) {
  const sentences = splitSentences(text);
  return sentences.map(sen => {
    const prosody = moodProsody(isDialogue, sen);
    const inner = punctuatedSsml(sen);
    return prosody ? `<prosody ${prosody}>${inner}</prosody>` : inner;
  }).join('');
}

/** 对话引号内语气区分：引号内升调稍快，旁白按句末语气微调 */
function dialogueSsml(text) {
  const parts = String(text || '').split(/(“[^”]*”|「[^」]*」|『[^』]*』)/g).filter(Boolean);
  return parts.map(part => moodSsml(part, /^[“「『]/.test(part))).join('');
}

function buildSsml(text, voice, speed, style, isTitle) {
  const v = VOICE_STYLES[voice] ? voice : 'zh-CN-XiaoxiaoNeural';
  let rate = Math.round(((Number(speed) || 1) - 1) * 100);
  if (isTitle) rate -= 12; // 标题慢速播报
  const rateStr = (rate >= 0 ? '+' : '') + rate + '%';
  const useStyle = style && VOICE_STYLES[v].includes(style) ? style : '';
  let inner = dialogueSsml(text);
  if (isTitle) inner = '<break time="300ms"/>' + inner + '<break time="600ms"/>';
  const styled = useStyle
    ? `<mstts:express-as style="${useStyle}">${inner}</mstts:express-as>` : inner;
  return '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" ' +
    'xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="zh-CN">' +
    `<voice name="${v}"><prosody rate="${rateStr}" pitch="${isTitle ? '-2%' : '+0%'}">${styled}</prosody></voice></speak>`;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'GET' && url.pathname === '/health') return new Response('ok');
    if (req.method !== 'POST' || url.pathname !== '/tts') return new Response('not found', { status: 404 });
    if (env.PROXY_TOKEN && req.headers.get('x-proxy-token') !== env.PROXY_TOKEN)
      return new Response('unauthorized', { status: 401 });
    let body; try { body = await req.json(); } catch { return new Response('bad json', { status: 400 }); }
    const text = String(body.text || '').slice(0, 800);
    if (!text) return new Response('empty text', { status: 400 });
    const isTitle = body.title === true || body.style === 'title';
    const ssml = buildSsml(text, body.voice, body.speed, isTitle ? '' : body.style, isTitle);
    const resp = await fetch(`https://${env.AZURE_REGION}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': env.AZURE_KEY,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
        'User-Agent': 'zhiyue-ai',
      },
      body: ssml,
    });
    if (!resp.ok) return new Response('tts upstream ' + resp.status, { status: 502 });
    return new Response(resp.body, { headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' } });
  },
};
