// 知阅 AI 语音代理（Cloudflare Workers）
// 客户端协议: POST /tts {text, voice, speed, style} -> audio/mpeg
// 环境变量（在 Cloudflare 后台设置，不要写进代码）：
//   AZURE_KEY      Azure Speech 订阅密钥
//   AZURE_REGION   如 eastasia / southeastasia
//   PROXY_TOKEN    可选，客户端请求头 X-Proxy-Token 校验，防别人盗用
// SSML 自然度：标点差异化停顿、对话引号语气区分、express-as 风格、prosody。
// 与 src/core/ssml.js 同一逻辑（单测覆盖），改动请两处同步。
const VOICE_STYLES = {
  'zh-CN-XiaoxiaoNeural': ['narration-relaxed', 'cheerful', 'gentle', 'lyrical'],
  'zh-CN-YunxiNeural': ['narration-relaxed', 'cheerful', 'gentle'],
  'zh-CN-YunjianNeural': ['narration-relaxed', 'gentle'],
  'zh-CN-XiaoyiNeural': ['cheerful', 'gentle', 'narration-relaxed'],
  'zh-CN-YunyangNeural': ['narration-relaxed', 'gentle'],
};
function escXml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function punctuatedSsml(text) {
  let out = '';
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    out += escXml(c);
    const next = s[i + 1];
    if (next && '”’」』）)'.includes(next)) continue;
    if ('。！？!?'.includes(c)) out += '<break time="420ms"/>';
    else if ('；;'.includes(c)) out += '<break time="300ms"/>';
    else if ('，,、'.includes(c)) out += '<break time="160ms"/>';
    else if (c === '：' || c === ':') out += '<break time="220ms"/>';
    else if (c === '…' && s[i - 1] !== '…') out += '<break time="380ms"/>';
    else if (c === '—' && s[i - 1] !== '—') out += '<break time="240ms"/>';
  }
  return out;
}
function dialogueSsml(text) {
  const parts = String(text || '').split(/(“[^”]*”|「[^」]*」|『[^』]*』)/g).filter(Boolean);
  return parts.map(part => {
    if (/^[“「『]/.test(part)) {
      return '<prosody pitch="+4%" rate="+2%">' + punctuatedSsml(part) + '</prosody>';
    }
    return punctuatedSsml(part);
  }).join('');
}
function buildSsml(text, voice, speed, style) {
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
    const ssml = buildSsml(text, body.voice, body.speed, body.style);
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
