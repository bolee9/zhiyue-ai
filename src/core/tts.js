import * as Speech from 'expo-speech';
import { Audio } from 'expo-av';
import * as FileSystem from 'expo-file-system';
import {
  AZURE_VOICES, resolveActiveConfig, buildTtsRequest, describeTtsError, ttsCacheKey,
} from './ttsConfig';
import { chapterChunks } from './textChunks';
import { normalizeSpeechText } from './speechText';
import { planChunk } from './smartSpeech';
import { PLAYBACK_AUDIO_MODE, RECORDING_AUDIO_MODE } from './audioMode';

/**
 * TTS 多平台：
 * - system: 设备系统中文语音（免费、离线；后台受 iOS 限制）
 * - 当前语音配置（Azure 代理 / 硅基流动 / OpenAI 兼容 / 自定义代理）：神经语音，
 *   支持后台/锁屏；密钥保存在代理服务端或本机配置，不硬编码。
 * 音频缓存按 配置+音色+语速+文本 区分，切换音色不会命中旧缓存。
 */
export const CLOUD_VOICES = AZURE_VOICES;

let sound = null;
let playToken = 0;

export async function initAudioMode() {
  // 播放模式：allowsRecordingIOS=false 走扬声器（蓝牙/耳机仍走外设，不强制路由）
  await Audio.setAudioModeAsync(PLAYBACK_AUDIO_MODE);
}
/** 录音结束/失败/取消后恢复播放模式，杜绝听筒模式残留（见 core/audioMode） */
export async function restorePlaybackAudioMode() {
  try { await Audio.setAudioModeAsync(PLAYBACK_AUDIO_MODE); } catch (e) {}
}
export async function initRecordingAudioMode() {
  await Audio.setAudioModeAsync(RECORDING_AUDIO_MODE);
}

/** 云端合成超时：超时降级系统语音读该段，不卡队列（见 speakParagraph） */
export const TTS_TIMEOUT_MS = 12000;
const PREFETCH_CONCURRENCY = 2; // 预取限并发，避免与当前段抢带宽拖慢首声

/**
 * 在途合成去重：同一缓存键（配置+音色+语速+文本）只发一次请求，
 * 预取与正式播放共享同一 Promise——旧实现两者各合成一遍，是迟钝主因之一。
 */
const inflightSynth = new Map();

/** arrayBuffer -> base64（分块 fromCharCode，比 blob+FileReader 快且少一次拷贝） */
function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const STEP = 0x8000;
  for (let i = 0; i < bytes.length; i += STEP) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + STEP));
  }
  return btoa(binary);
}

async function doSynthesize(text, config, speed, timeoutMs) {
  const uri = FileSystem.cacheDirectory + ttsCacheKey(config, text, speed);
  const cached = await FileSystem.getInfoAsync(uri);
  if (cached.exists && cached.size > 0) return uri; // 缓存命中即播
  const req = buildTtsRequest(config, text, speed);
  let controller = null;
  let timedOut = false;
  let timer = null;
  if (typeof AbortController !== 'undefined') {
    controller = new AbortController();
    timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  }
  try {
    let res;
    try {
      res = await fetch(req.url, {
        method: 'POST', headers: req.headers, body: req.body,
        ...(controller ? { signal: controller.signal } : {}),
      });
    } catch (e) {
      if (timedOut) {
        const err = new Error('语音合成超时（' + Math.round(timeoutMs / 1000) + '秒）');
        err.code = 'TTS_TIMEOUT';
        throw err;
      }
      throw new Error('无法连接语音服务（' + req.url + '）：' + e.message);
    }
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.text()).slice(0, 160); } catch (e) {}
      throw new Error(describeTtsError(res.status, detail, config && config.platform));
    }
    let base64;
    if (typeof res.arrayBuffer === 'function') {
      const buf = await res.arrayBuffer();
      if (!buf || buf.byteLength === 0) throw new Error('语音服务返回了空音频');
      base64 = arrayBufferToBase64(buf);
    } else { // 极少数环境无 arrayBuffer 时的兜底
      const blob = await res.blob();
      if (!blob || blob.size === 0) throw new Error('语音服务返回了空音频');
      base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    }
    await FileSystem.writeAsStringAsync(uri, base64, { encoding: FileSystem.EncodingType.Base64 });
    return uri;
  } catch (e) {
    if (timedOut && e.code !== 'TTS_TIMEOUT') {
      const err = new Error('语音合成超时（' + Math.round(timeoutMs / 1000) + '秒）');
      err.code = 'TTS_TIMEOUT';
      throw err;
    }
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 按指定配置合成一段语音并缓存到本地，返回文件 uri（同键在途请求共享） */
export function synthesizeWithConfig(text, config, speed, opts) {
  if (!config) {
    return Promise.reject(new Error('未选择语音配置，请在设置「语音配置」中添加并保存'));
  }
  const key = ttsCacheKey(config, text, speed);
  const pending = inflightSynth.get(key);
  if (pending) return pending;
  const timeoutMs = (opts && opts.timeoutMs) || TTS_TIMEOUT_MS;
  const promise = doSynthesize(text, config, speed, timeoutMs)
    .finally(() => { if (inflightSynth.get(key) === promise) inflightSynth.delete(key); });
  inflightSynth.set(key, promise);
  return promise;
}

/** 按智能计划（对话音色/自适应语速）派生生效 settings；无覆盖时原样返回 */
function effectiveSettings(settings, opts) {
  const o = opts || {};
  if (!o.voiceId && !o.speed) return settings;
  const config = resolveActiveConfig(settings);
  return {
    ...settings,
    ...(o.speed ? { ttsSpeed: o.speed } : {}),
    ...(o.voiceId && config ? {
      ttsConfigs: (settings.ttsConfigs || []).map(c =>
        c.id === config.id ? { ...c, voice: o.voiceId } : c),
    } : {}),
  };
}

/** 一片段的智能计划（与 player 同一 planChunk，保证缓存键一致） */
function planForChunk(text, settings, prevText) {
  const config = resolveActiveConfig(settings);
  return planChunk(text, {
    baseSpeed: settings.ttsSpeed,
    currentVoice: config ? config.voice : null,
    dialogueVoice: !!settings.ttsDialogueVoice, // 默认关
    adaptiveSpeed: !!settings.ttsAdaptiveSpeed, // 默认关
    prevText,
  });
}

/** 兼容旧调用：按当前生效配置合成 */
export async function synthesizeCloud(text, settings) {
  return synthesizeWithConfig(text, resolveActiveConfig(settings), settings.ttsSpeed);
}

/** 配置测试：真实合成一小段并播放；失败抛明确错误 */
export async function testVoiceConfig(config, speed) {
  await initAudioMode();
  const uri = await synthesizeWithConfig('你好，这是知阅 AI 的语音测试。', config, speed || 1);
  if (sound) { try { await sound.stopAsync(); await sound.unloadAsync(); } catch (e) {} sound = null; }
  const { sound: s, status } = await Audio.Sound.createAsync(
    { uri }, { shouldPlay: true, volume: 1 });
  if (!status || !status.isLoaded) {
    throw new Error('测试音频已合成但播放失败：' +
      ((status && status.error) || '音频未加载，请检查音量与静音开关'));
  }
  sound = s;
  s.setOnPlaybackStatusUpdate(st => {
    if (st.didJustFinish || st.error) {
      s.unloadAsync().catch(() => {}); if (sound === s) sound = null;
    }
  });
  return uri;
}

/**
 * 播放一段文本，结束/出错时回调。返回 stop 函数。
 * opts: {voiceId, speed} 智能计划覆盖；onFallback(err) 云端超时降级系统语音时回调。
 * 云端合成超时（约 12 秒）不报错停队：降级系统语音读完该段后照常 onDone 继续队列；
 * 配置类错误（地址错/服务返回错误）仍走 onError，避免静默掩盖配置问题。
 */
export function speakParagraph(text, settings, { onDone, onError, onFallback, voiceId, speed }) {
  const token = ++playToken;
  let stopped = false;
  const stop = async () => {
    stopped = true;
    if (token === playToken) playToken++;
    Speech.stop();
    if (sound) { try { await sound.stopAsync(); await sound.unloadAsync(); } catch (e) {} sound = null; }
  };
  const eff = effectiveSettings(settings, { voiceId, speed });
  const speakSystem = () => {
    Speech.speak(normalizeSpeechText(text), {
      language: 'zh-CN',
      rate: Math.min(2.5, Math.max(0.8, eff.ttsSpeed || 1)) * 0.95,
      onDone: () => { if (!stopped && token === playToken) onDone && onDone(); },
      onError: e => { if (!stopped && token === playToken) onError && onError(e); },
    });
  };

  (async () => {
    try {
      const config = resolveActiveConfig(eff);
      if (config) {
        let uri;
        try {
          uri = await synthesizeWithConfig(text, config, eff.ttsSpeed);
        } catch (e) {
          if (e && e.code === 'TTS_TIMEOUT' && !stopped && token === playToken) {
            console.warn('[tts] 云端合成超时，降级系统语音读该段：', String(text).slice(0, 30));
            if (onFallback) onFallback(e);
            speakSystem();
            return;
          }
          throw e;
        }
        if (stopped || token !== playToken) return;
        // 新段开始先停卸旧实例，防旧段未停与新段叠声
        if (sound) {
          const old = sound; sound = null;
          try { await old.stopAsync(); await old.unloadAsync(); } catch (e) {}
        }
        if (stopped || token !== playToken) return;
        const { sound: s } = await Audio.Sound.createAsync(
          { uri }, { shouldPlay: false, rate: 1.0, shouldCorrectPitch: true });
        // v0.6.6 加载竞态：createAsync 期间被 stop/新段取代时，旧版
        // shouldPlay 已出声且成孤儿与新段重音；完成后再查 token，
        // 作废实例立即停卸，确认有效才 play。
        if (stopped || token !== playToken) {
          try { await s.stopAsync(); await s.unloadAsync(); } catch (e) {}
          return;
        }
        sound = s;
        await s.playAsync();
        s.setOnPlaybackStatusUpdate(st => {
          if (st.didJustFinish && !stopped && token === playToken) onDone && onDone();
        });
      } else {
        speakSystem();
      }
    } catch (e) {
      if (!stopped && token === playToken) onError && onError(e);
    }
  })();

  return stop;
}

/**
 * 预取合成（只缓存不播放）：限并发队列 + 同键去重，失败静默
 * （正式播放时会共享在途请求或命中缓存，不再重复合成）。
 * opts: {voiceId, speed} 须与正式播放的智能计划一致，否则缓存键对不上。
 */
const prefetchQueue = [];
let prefetchRunning = 0;
function pumpPrefetch() {
  while (prefetchRunning < PREFETCH_CONCURRENCY && prefetchQueue.length) {
    const job = prefetchQueue.shift();
    prefetchRunning++;
    synthesizeWithConfig(job.text, job.config, job.speed)
      .catch(() => {})
      .finally(() => { prefetchRunning--; pumpPrefetch(); });
  }
}
export function prefetchParagraph(text, settings, opts) {
  const eff = effectiveSettings(settings, opts);
  const config = resolveActiveConfig(eff);
  if (!config || !text || !String(text).trim()) return;
  const key = ttsCacheKey(config, text, eff.ttsSpeed);
  if (inflightSynth.has(key)) return; // 已在合成（含正式播放），共享即可
  if (prefetchQueue.some(j => j.key === key)) return;
  // 跳转/换音色后旧预取作废：队列封顶，丢最旧的未启动任务
  while (prefetchQueue.length >= 10) prefetchQueue.shift();
  prefetchQueue.push({ key, text, config, speed: eff.ttsSpeed });
  pumpPrefetch();
}

/** 当前云端音频平滑调速（保持播放位置）：倍速切换时按新/旧语速比调整 rate */
export async function setCloudRate(multiplier) {
  if (!sound) return false;
  const rate = Math.min(3.2, Math.max(0.3, multiplier || 1));
  try { await sound.setRateAsync(rate, true); return true; } catch (e) { return false; }
}
export async function pauseCloud() { if (sound) await sound.pauseAsync(); }
export async function resumeCloud() { if (sound) await sound.playAsync(); }

/* ---------------- 听书离线缓存（整章） ---------------- */

/** 某片段是否已缓存（按当前配置+智能计划；无上文时性别线索仅看本段） */
export async function isChunkCached(text, settings) {
  const config = resolveActiveConfig(settings);
  if (!config) return false;
  const plan = planForChunk(text, settings, '');
  const eff = effectiveSettings(settings, plan);
  const uri = FileSystem.cacheDirectory +
    ttsCacheKey(resolveActiveConfig(eff), text, eff.ttsSpeed);
  const info = await FileSystem.getInfoAsync(uri);
  return !!(info.exists && info.size > 0);
}

/** 本章缓存状态 {total, cached}（系统语音无需缓存，返回 system:true） */
export async function chapterCacheStatus(chapter, settings) {
  const config = resolveActiveConfig(settings);
  const chunks = chapterChunks(chapter);
  if (!config) return { system: true, total: chunks.length, cached: chunks.length };
  let cached = 0;
  let prev = '';
  for (const c of chunks) {
    const plan = planForChunk(c, settings, prev);
    prev = c;
    const eff = effectiveSettings(settings, plan);
    const uri = FileSystem.cacheDirectory +
      ttsCacheKey(resolveActiveConfig(eff), c, eff.ttsSpeed);
    const info = await FileSystem.getInfoAsync(uri);
    if (info.exists && info.size > 0) cached++;
  }
  return { system: false, total: chunks.length, cached };
}

/**
 * 一键缓存整章：逐片段合成（已缓存跳过），onProgress(done,total) 回报进度，
 * cancelRef.current=true 可取消。断网后播放直接命中缓存。
 * 片段切分与智能计划与播放完全一致，缓存的正是播放要用的那一份。
 */
export async function cacheChapterAudio(chapter, settings, onProgress, cancelRef) {
  const config = resolveActiveConfig(settings);
  if (!config) throw new Error('系统语音本身离线可用，无需缓存；云端语音请先选择语音配置');
  const chunks = chapterChunks(chapter);
  let done = 0;
  let prev = '';
  for (const c of chunks) {
    if (cancelRef && cancelRef.current) return { cancelled: true, done, total: chunks.length };
    const plan = planForChunk(c, settings, prev);
    prev = c;
    const eff = effectiveSettings(settings, plan);
    await synthesizeWithConfig(c, resolveActiveConfig(eff), eff.ttsSpeed);
    done++;
    if (onProgress) onProgress(done, chunks.length);
  }
  return { cancelled: false, done, total: chunks.length };
}

/** 语音缓存占用 {bytes, files}（仅 tts_*.mp3） */
export async function ttsCacheStats() {
  try {
    const names = await FileSystem.readDirectoryAsync(FileSystem.cacheDirectory);
    let bytes = 0, files = 0;
    for (const n of names) {
      if (!n.startsWith('tts_')) continue;
      const info = await FileSystem.getInfoAsync(FileSystem.cacheDirectory + n);
      if (info.exists && !info.isDirectory) { bytes += info.size || 0; files++; }
    }
    return { bytes, files };
  } catch (e) { return { bytes: 0, files: 0 }; }
}

/** 只清理语音缓存（不动其他缓存） */
export async function clearTtsCache() {
  const names = await FileSystem.readDirectoryAsync(FileSystem.cacheDirectory);
  let removed = 0;
  for (const n of names) {
    if (n.startsWith('tts_')) {
      await FileSystem.deleteAsync(FileSystem.cacheDirectory + n, { idempotent: true });
      removed++;
    }
  }
  return removed;
}

/* ---------------- v0.4 高级听书 ---------------- */
/** 睡前渐弱：设置当前播放音量 0..1 */
export async function setTtsVolume(v) {
  if (sound) { try { await sound.setVolumeAsync(Math.min(1, Math.max(0, v))); } catch (e) {} }
}

/** 按指定音色播放一段（角色配音用），返回 stop 函数 */
export function speakWithVoice(text, settings, voiceId, { onDone, onError, onFallback }) {
  return speakParagraph(text, settings, { onDone, onError, onFallback, voiceId });
}

/**
 * 导出一集有声书 MP3：逐片段合成（命中缓存则复用）后拼接 MP3 字节写文件。
 * onProgress(done,total)，cancelRef 可取消。返回文件 uri。
 */
export async function exportEpisodeMp3(paragraphs, settings, fileName, onProgress, cancelRef) {
  const config = resolveActiveConfig(settings);
  if (!config) throw new Error('导出有声书需要云端语音配置（系统语音无法导出音频文件），请先在设置选择语音配置');
  const chunks = [];
  for (const p of paragraphs) for (const c of chapterChunks({ paragraphs: [p] })) chunks.push(c);
  const parts = [];
  let done = 0;
  for (const c of chunks) {
    if (cancelRef && cancelRef.current) throw new Error('已取消导出');
    const uri = await synthesizeWithConfig(c, config, settings.ttsSpeed);
    parts.push(await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 }));
    done++;
    if (onProgress) onProgress(done, chunks.length);
  }
  // MP3 帧拼接：各片段 base64 解码后字节相连（播放器可连续播放）
  let binary = '';
  for (const b64 of parts) binary += atob(b64);
  const merged = btoa(binary);
  const dir = FileSystem.documentDirectory + 'audiobook/';
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  const outUri = dir + fileName;
  await FileSystem.writeAsStringAsync(outUri, merged, { encoding: FileSystem.EncodingType.Base64 });
  return outUri;
}

/**
 * 语音陪读转写：OpenAI 兼容 /audio/transcriptions（用 AI 配置的地址与 Key）。
 * 未配置或服务不支持时明确报错，界面给文字入口替代。
 */
export async function transcribeAudio(settings, audioUri) {
  if (!settings.aiBaseUrl) {
    throw new Error('语音陪读需要先配置 AI 服务（设置 → AI 服务），或使用文字提问');
  }
  const base = String(settings.aiBaseUrl).trim().replace(/\/+$/, '')
    .replace(/\/chat\/completions$/, '');
  const form = new FormData();
  form.append('file', { uri: audioUri, name: 'question.m4a', type: 'audio/m4a' });
  form.append('model', settings.whisperModel || 'whisper-1');
  form.append('language', 'zh');
  let res;
  try {
    res = await fetch(base + '/audio/transcriptions', {
      method: 'POST',
      headers: settings.aiApiKey ? { Authorization: 'Bearer ' + settings.aiApiKey } : {},
      body: form,
    });
  } catch (e) {
    throw new Error('连接语音识别服务失败：' + e.message);
  }
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 160); } catch (e) {}
    throw new Error('语音识别返回错误 ' + res.status + (detail ? '：' + detail : '') +
      '。你的 AI 服务可能不支持语音转写，可改用文字提问。');
  }
  const data = await res.json().catch(() => ({}));
  if (!data.text) throw new Error('语音识别未返回文字，请重试或改用文字提问');
  return String(data.text).trim();
}
