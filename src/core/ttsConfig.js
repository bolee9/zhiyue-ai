'use strict';
/**
 * 知阅 AI — 多平台语音配置（纯逻辑，可 node 测试）
 *
 * 配置模型 settings.ttsConfigs: [{id,name,platform,url,token,voice,model}]
 * settings.ttsActiveConfigId: 配置 id 或 'system'（系统语音，免费备用，始终可选）
 * 平台：
 *  - azure : Azure 代理协议 POST {url}/tts {text,voice,speed}，可选 X-Proxy-Token
 *  - custom: 自定义代理，同 azure 协议（讯飞/阿里/腾讯等需签名平台经自建代理接入，
 *            密钥放代理服务端，客户端不硬编码签名逻辑）
 *  - openai: OpenAI 兼容 TTS POST {url}/audio/speech {model,input,voice,speed}
 *            Authorization: Bearer <token>，返回音频
 * 旧单代理设置（ttsEngine/ttsProxyUrl/ttsVoice）自动迁移为一条 Azure 代理配置。
 */

const PLATFORMS = [
  { key: 'azure', label: 'Azure 代理', desc: 'POST {地址}/tts，Azure 神经语音经自建代理' },
  { key: 'openai', label: 'OpenAI 兼容', desc: 'POST {地址}/audio/speech，Bearer Key' },
  { key: 'custom', label: '自定义代理', desc: '同代理协议；讯飞/阿里/腾讯等签名平台请经自建代理接入，密钥放服务端' },
];

const AZURE_VOICES = [
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓 · 温暖女声（推荐朗读）' },
  { id: 'zh-CN-YunxiNeural', name: '云希 · 清朗男声（推荐朗读）' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊 · 活泼女声（推荐小说）' },
  { id: 'zh-CN-YunjianNeural', name: '云健 · 沉稳男声' },
  { id: 'zh-CN-YunyangNeural', name: '云扬 · 播音男声' },
];

const OPENAI_VOICES = ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer']
  .map(id => ({ id, name: id }));

function voicesForPlatform(platform) {
  if (platform === 'openai') return OPENAI_VOICES;
  return AZURE_VOICES; // azure / custom 默认 Azure 音色表（代理可自行映射）
}

function defaultVoiceFor(platform) {
  return voicesForPlatform(platform)[0].id;
}

let seq = 0;
function newConfigId() {
  seq += 1;
  return 'tts_' + Date.now().toString(36) + '_' + seq;
}

/** 规范化一条配置（补默认值、校验平台与音色归属） */
function normalizeConfig(c) {
  const platform = PLATFORMS.some(p => p.key === c.platform) ? c.platform : 'azure';
  const voices = voicesForPlatform(platform);
  return {
    id: c.id || newConfigId(),
    name: String(c.name || '').trim() || PLATFORMS.find(p => p.key === platform).label,
    platform,
    url: String(c.url || '').trim().replace(/\/+$/, ''),
    token: String(c.token || ''),
    model: String(c.model || '').trim() || (platform === 'openai' ? 'tts-1' : ''),
    voice: voices.some(v => v.id === c.voice) ? c.voice : defaultVoiceFor(platform),
    style: String(c.style || ''),
  };
}

/**
 * 迁移：旧单代理 -> 一条 Azure 代理配置；已有 ttsConfigs 时只规范化（幂等）。
 * 同步旧字段 ttsEngine/ttsProxyUrl/ttsVoice 与当前配置保持一致（兼容旧代码路径）。
 */
function migrateTtsSettings(settings) {
  const s = { ...settings };
  let configs = Array.isArray(s.ttsConfigs) ? s.ttsConfigs.map(normalizeConfig) : null;
  if (!configs) {
    configs = [];
    if (s.ttsProxyUrl && String(s.ttsProxyUrl).trim()) {
      configs.push(normalizeConfig({
        id: 'tts_migrated_azure', name: 'Azure 代理', platform: 'azure',
        url: s.ttsProxyUrl, token: '', voice: s.ttsVoice,
      }));
    }
  }
  s.ttsConfigs = configs;
  let active = s.ttsActiveConfigId;
  if (active !== 'system' && !configs.some(c => c.id === active)) {
    // 首次迁移：旧引擎为 cloud 且有配置 -> 用该配置；否则系统语音
    active = (s.ttsEngine === 'cloud' && configs.length) ? configs[0].id : 'system';
  }
  s.ttsActiveConfigId = active;
  return syncLegacy(s);
}

/** 当前生效配置；系统语音返回 null */
function resolveActiveConfig(settings) {
  const configs = settings.ttsConfigs || [];
  if (settings.ttsActiveConfigId === 'system') return null;
  return configs.find(c => c.id === settings.ttsActiveConfigId) || null;
}

function isSystemVoice(settings) {
  return !resolveActiveConfig(settings);
}

/** 把当前配置同步回旧字段，避免任何旧路径读到过期值 */
function syncLegacy(s) {
  const active = resolveActiveConfig(s);
  if (active) {
    s.ttsEngine = 'cloud';
    s.ttsProxyUrl = active.url;
    s.ttsVoice = active.voice;
  } else {
    s.ttsEngine = 'system';
  }
  return s;
}

/** 设置当前配置（id 或 'system'），返回新 settings（立即生效） */
function setActiveConfig(settings, id) {
  const s = migrateTtsSettings(settings);
  s.ttsActiveConfigId = id === 'system' || s.ttsConfigs.some(c => c.id === id) ? id : 'system';
  return syncLegacy(s);
}

/** 新增/更新配置（按 id），返回新 settings；saveAsActive 时设为当前 */
function upsertConfig(settings, config, saveAsActive) {
  const s = migrateTtsSettings(settings);
  const cfg = normalizeConfig(config);
  const i = s.ttsConfigs.findIndex(c => c.id === cfg.id);
  if (i >= 0) s.ttsConfigs[i] = cfg; else s.ttsConfigs.push(cfg);
  if (saveAsActive || s.ttsActiveConfigId === cfg.id) s.ttsActiveConfigId = cfg.id;
  return { settings: syncLegacy(s), config: cfg };
}

function removeConfig(settings, id) {
  const s = migrateTtsSettings(settings);
  s.ttsConfigs = s.ttsConfigs.filter(c => c.id !== id);
  if (s.ttsActiveConfigId === id) s.ttsActiveConfigId = 'system';
  return syncLegacy(s);
}

/** 切换当前配置音色（原地、立即生效），返回新 settings */
function setActiveVoice(settings, voiceId) {
  const s = migrateTtsSettings(settings);
  const active = resolveActiveConfig(s);
  if (!active) return s;
  const i = s.ttsConfigs.findIndex(c => c.id === active.id);
  s.ttsConfigs[i] = normalizeConfig({ ...active, voice: voiceId });
  return syncLegacy(s);
}

/** 设置当前配置朗读风格（立即生效） */
function setActiveStyle(settings, style) {
  const s = migrateTtsSettings(settings);
  const active = resolveActiveConfig(s);
  if (!active) return s;
  const i = s.ttsConfigs.findIndex(c => c.id === active.id);
  s.ttsConfigs[i] = normalizeConfig({ ...active, style });
  return syncLegacy(s);
}

/** 构造合成请求 {url, headers, body(JSON 字符串)} */
const { normalizeSpeechText } = require('./speechText');
function buildTtsRequest(config, text, speed) {
  text = normalizeSpeechText(text);
  const cfg = normalizeConfig(config);
  if (!cfg.url) throw new Error('语音配置缺少地址，请先填写并保存');
  const rate = Math.min(2.5, Math.max(0.8, Number(speed) || 1));
  if (cfg.platform === 'openai') {
    const base = cfg.url.replace(/\/audio\/speech$/, '');
    return {
      url: base + '/audio/speech',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.token ? { Authorization: 'Bearer ' + cfg.token } : {}),
      },
      body: JSON.stringify({
        model: cfg.model || 'tts-1', input: text, voice: cfg.voice, speed: rate,
      }),
    };
  }
  // azure / custom 代理协议
  const base = cfg.url.replace(/\/tts$/, '');
  return {
    url: base + '/tts',
    headers: {
      'Content-Type': 'application/json',
      ...(cfg.token ? { 'X-Proxy-Token': cfg.token } : {}),
    },
    body: JSON.stringify({ text, voice: cfg.voice, speed: rate, style: cfg.style || '' }),
  };
}

/** 缓存键：配置(平台/地址/音色/模型)+语速+文本 全区分，切换音色绝不命中旧缓存 */
function ttsCacheKey(config, text, speed) {
  const cfg = normalizeConfig(config || {});
  const raw = [cfg.platform, cfg.url, cfg.voice, cfg.model || '', cfg.style || '',
    String(Number(speed) || 1), String(text || '')].join('|');
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  return 'tts_' + (h2 >>> 0).toString(16) + (h1 >>> 0).toString(16) +
    '_' + String(text || '').length + '.mp3';
}

/** 播放相关设置指纹：变化即需用新配置重合成当前段 */
function playbackFingerprint(settings) {
  const active = resolveActiveConfig(settings || {});
  if (!active) return 'system|' + (settings?.ttsSpeed || 1);
  return [active.id, active.platform, active.url, active.token || '',
    active.voice, active.model || '', active.style || '', settings?.ttsSpeed || 1].join('|');
}

module.exports = {
  PLATFORMS, AZURE_VOICES, OPENAI_VOICES, voicesForPlatform, defaultVoiceFor,
  normalizeConfig, migrateTtsSettings, resolveActiveConfig, isSystemVoice,
  setActiveConfig, upsertConfig, removeConfig, setActiveVoice, setActiveStyle,
  buildTtsRequest, ttsCacheKey, playbackFingerprint,
};
