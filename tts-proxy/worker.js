// 知阅 AI 语音代理（Cloudflare Workers）
// 客户端协议: POST /tts {text, voice, speed} -> audio/mpeg
// 环境变量（在 Cloudflare 后台设置，不要写进代码）：
//   AZURE_KEY      Azure Speech 订阅密钥
//   AZURE_REGION   如 eastasia / southeastasia
//   PROXY_TOKEN    可选，客户端请求头 X-Proxy-Token 校验，防别人盗用
const VOICES = {
  'zh-CN-XiaoxiaoNeural': 'zh-CN-XiaoxiaoNeural',
  'zh-CN-YunxiNeural': 'zh-CN-YunxiNeural',
  'zh-CN-YunjianNeural': 'zh-CN-YunjianNeural',
  'zh-CN-XiaoyiNeural': 'zh-CN-XiaoyiNeural',
  'zh-CN-YunyangNeural': 'zh-CN-YunyangNeural',
};
function esc(s){return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'GET' && url.pathname === '/health') return new Response('ok');
    if (req.method !== 'POST' || url.pathname !== '/tts') return new Response('not found', {status:404});
    if (env.PROXY_TOKEN && req.headers.get('x-proxy-token') !== env.PROXY_TOKEN)
      return new Response('unauthorized', {status:401});
    let body; try { body = await req.json(); } catch { return new Response('bad json', {status:400}); }
    const text = String(body.text || '').slice(0, 800);
    if (!text) return new Response('empty text', {status:400});
    const voice = VOICES[body.voice] || 'zh-CN-XiaoxiaoNeural';
    const rate = Math.round(((Number(body.speed) || 1) - 1) * 100);
    const ssml = `<speak version="1.0" xml:lang="zh-CN"><voice name="${voice}"><prosody rate="${rate>=0?'+':''}${rate}%">${esc(text)}</prosody></voice></speak>`;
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
    if (!resp.ok) return new Response('tts upstream ' + resp.status, {status:502});
    return new Response(resp.body, {headers:{'Content-Type':'audio/mpeg','Cache-Control':'no-store'}});
  }
};
