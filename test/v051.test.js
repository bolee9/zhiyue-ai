'use strict';
/** v0.5.1 硅基流动语音预设：请求构造/音色模型/缓存键/错误处理/对话音色 */
const assert = require('assert');
const {
  PLATFORMS, SILICONFLOW_BASE_URL, SILICONFLOW_MODELS, SILICONFLOW_VOICES,
  voicesForPlatform, defaultVoiceFor, normalizeConfig, migrateTtsSettings,
  resolveActiveConfig, upsertConfig, setActiveVoice,
  buildTtsRequest, describeTtsError, ttsCacheKey, playbackFingerprint,
} = require('../src/core/ttsConfig');
const { chooseDialogueVoice } = require('../src/core/smartSpeech');
const { settingsPayload } = require('../src/core/syncCore');

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };
const eq = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); n++; };

// 平台与预设
ok(PLATFORMS.some(p => p.key === 'siliconflow'), '平台列表含硅基流动');
eq(SILICONFLOW_BASE_URL, 'https://api.siliconflow.cn/v1', '预填地址');
eq(SILICONFLOW_MODELS.map(m => m.id),
  ['FunAudioLLM/CosyVoice2-0.5B', 'fnlp/MOSS-TTSD-v0.5'], '官方模型 ID');
eq(SILICONFLOW_VOICES.length, 8, '官方 8 预置音色');
eq(voicesForPlatform('siliconflow'), SILICONFLOW_VOICES, '音色表');
eq(defaultVoiceFor('siliconflow'), 'claire', '默认温柔女声');
ok(PLATFORMS.find(p => p.key === 'siliconflow').desc.includes('按字符计费'),
  '费用提示不编造价格');

// 规范化：默认值、Key 去空格、完整 voice 剥前缀、非法音色回退
const c = normalizeConfig({ platform: 'siliconflow', token: '  sk-test  ' });
eq(c.url, SILICONFLOW_BASE_URL, '地址默认预填');
eq(c.model, 'FunAudioLLM/CosyVoice2-0.5B', '模型默认 CosyVoice2');
eq(c.token, 'sk-test', 'Key 去首尾空格');
eq(c.voice, 'claire', '音色默认');
eq(normalizeConfig({ platform: 'siliconflow',
  voice: 'FunAudioLLM/CosyVoice2-0.5B:alex' }).voice, 'alex', '完整 voice 剥前缀');
eq(normalizeConfig({ platform: 'siliconflow', voice: 'zh-CN-XiaoxiaoNeural' }).voice,
  'claire', 'Azure 音色不串台');
eq(normalizeConfig({ platform: 'siliconflow', url: 'https://api.siliconflow.cn/v1/' }).url,
  SILICONFLOW_BASE_URL, '地址去尾斜杠');

// 请求构造（官方文档格式）
const req = buildTtsRequest({ platform: 'siliconflow', token: 'sk-test', voice: 'alex' },
  '你好，世界。', 1.25);
eq(req.url, 'https://api.siliconflow.cn/v1/audio/speech', '端点');
eq(req.headers.Authorization, 'Bearer sk-test', 'Bearer Key');
const body = JSON.parse(req.body);
eq(body.model, 'FunAudioLLM/CosyVoice2-0.5B', 'body model');
eq(body.voice, 'FunAudioLLM/CosyVoice2-0.5B:alex', 'voice=模型:音色名');
eq(body.response_format, 'mp3', 'mp3 输出');
eq(body.speed, 1.25, '语速映射');
ok(body.input.includes('你好'), 'input 文本');
// MOSS 模型 voice 前缀随模型
const req2 = buildTtsRequest({ platform: 'siliconflow', token: 'k',
  model: 'fnlp/MOSS-TTSD-v0.5', voice: 'diana' }, '测试', 3);
eq(JSON.parse(req2.body).voice, 'fnlp/MOSS-TTSD-v0.5:diana', 'MOSS voice 前缀');
eq(JSON.parse(req2.body).speed, 2.5, '语速先按 App 上限 2.5');
// 缺 Key 明确报错，不发请求
assert.throws(() => buildTtsRequest({ platform: 'siliconflow', token: '' }, 'x', 1),
  /缺少 API Key/); n++;

// 配置流：新增设为当前、原地切音色、指纹变化
let s = migrateTtsSettings({ ttsSpeed: 1 });
const up = upsertConfig(s, { platform: 'siliconflow', token: 'sk-test', voice: 'claire' }, true);
s = up.settings;
eq(resolveActiveConfig(s).platform, 'siliconflow', '设为当前');
const fp1 = playbackFingerprint(s);
s = setActiveVoice(s, 'alex');
eq(resolveActiveConfig(s).voice, 'alex', '原地切音色');
ok(playbackFingerprint(s) !== fp1, '切音色指纹变化触发重合成');
s = setActiveVoice(s, 'zh-CN-YunxiNeural');
eq(resolveActiveConfig(s).voice, 'claire', '非法音色回退默认');

// 缓存键区分平台/模型/音色/语速（预取与播放共用同一键）
const base = { platform: 'siliconflow', token: 'k', voice: 'claire' };
ok(ttsCacheKey(base, '同一句', 1) !==
   ttsCacheKey({ ...base, voice: 'alex' }, '同一句', 1), '音色区分缓存');
ok(ttsCacheKey(base, '同一句', 1) !==
   ttsCacheKey({ ...base, model: 'fnlp/MOSS-TTSD-v0.5' }, '同一句', 1), '模型区分缓存');
ok(ttsCacheKey(base, '同一句', 1) !==
   ttsCacheKey({ platform: 'openai', url: SILICONFLOW_BASE_URL, voice: 'claire',
     model: 'FunAudioLLM/CosyVoice2-0.5B' }, '同一句', 1), '平台区分缓存');
eq(ttsCacheKey(base, '同一句', 1), ttsCacheKey({ ...base, token: 'other' }, '同一句', 1),
  '换 Key 不失效缓存');

// 错误处理友好提示
ok(describeTtsError(401, '{"code":30014,"message":"Token is invalid."}', 'siliconflow')
  .includes('API Key 无效'), '401 提示查 Key');
ok(describeTtsError(402, 'insufficient balance', 'siliconflow').includes('余额不足'),
  '402 余额提示');
ok(describeTtsError(400, 'Model does not exist', 'siliconflow').includes('模型不存在'),
  '模型不存在提示');
ok(describeTtsError(429, '', 'siliconflow').includes('429'), '限流提示');
ok(describeTtsError(500, 'oops', 'azure').includes('500'), '通用错误保留状态码');

// 对话自动切换音色在硅基流动音色内切换，不串 Azure
eq(chooseDialogueVoice({ text: '“你来了。”她笑着说。', currentVoice: 'alex', enabled: true }),
  'claire', '男声当前->女声对话');
eq(chooseDialogueVoice({ text: '“走吧。”他说道。', currentVoice: 'claire', enabled: true }),
  'alex', '女声当前->男声对话');
eq(chooseDialogueVoice({ text: '“你来了。”她笑着说。', currentVoice: 'claire', enabled: true }),
  null, '同性别不强切');

// Key 不进云同步载荷
const payload = settingsPayload({ ttsSpeed: 1.25, ttsConfigs: [base], aiApiKey: 'sk-x' });
eq(payload, { ttsSpeed: 1.25 }, '同步只带白名单，Key 不进云');

console.log('v051.test.js 全部通过（' + n + ' 项断言）');
