import * as Speech from 'expo-speech';
import { Audio } from 'expo-av';
import * as FileSystem from 'expo-file-system';
import {
  AZURE_VOICES, resolveActiveConfig, buildTtsRequest, ttsCacheKey,
} from './ttsConfig';
import { chapterChunks } from './textChunks';
import { normalizeSpeechText } from './speechText';

/**
 * TTS 多平台：
 * - system: 设备系统中文语音（免费、离线；后台受 iOS 限制）
 * - 当前语音配置（Azure 代理 / OpenAI 兼容 / 自定义代理）：神经语音，
 *   支持后台/锁屏；密钥保存在代理服务端或本机配置，不硬编码。
 * 音频缓存按 配置+音色+语速+文本 区分，切换音色不会命中旧缓存。
 */
export const CLOUD_VOICES = AZURE_VOICES;

let sound = null;
let playToken = 0;

export async function initAudioMode() {
  await Audio.setAudioModeAsync({
    allowsRecordingIOS: false,
    playsInSilentModeIOS: true,
    staysActiveInBackground: true,
    shouldDuckAndroid: true,
  });
}

/** 按指定配置合成一段语音并缓存到本地，返回文件 uri */
export async function synthesizeWithConfig(text, config, speed) {
  if (!config) throw new Error('未选择语音配置，请在设置「语音配置」中添加并保存');
  const uri = FileSystem.cacheDirectory + ttsCacheKey(config, text, speed);
  const cached = await FileSystem.getInfoAsync(uri);
  if (cached.exists && cached.size > 0) return uri;
  const req = buildTtsRequest(config, text, speed);
  let res;
  try {
    res = await fetch(req.url, { method: 'POST', headers: req.headers, body: req.body });
  } catch (e) {
    throw new Error('无法连接语音服务（' + req.url + '）：' + e.message);
  }
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 160); } catch (e) {}
    throw new Error('语音服务返回错误 ' + res.status + (detail ? '：' + detail : ''));
  }
  const blob = await res.blob();
  if (!blob || blob.size === 0) throw new Error('语音服务返回了空音频');
  const reader = new FileReader();
  const base64 = await new Promise((resolve, reject) => {
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
  await FileSystem.writeAsStringAsync(uri, base64, { encoding: FileSystem.EncodingType.Base64 });
  return uri;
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
  const { sound: s } = await Audio.Sound.createAsync({ uri }, { shouldPlay: true });
  sound = s;
  s.setOnPlaybackStatusUpdate(st => {
    if (st.didJustFinish) { s.unloadAsync().catch(() => {}); if (sound === s) sound = null; }
  });
  return uri;
}

/** 播放一段文本，结束/出错时回调。返回 stop 函数 */
export function speakParagraph(text, settings, { onDone, onError }) {
  const token = ++playToken;
  let stopped = false;
  const stop = async () => {
    stopped = true;
    if (token === playToken) playToken++;
    Speech.stop();
    if (sound) { try { await sound.stopAsync(); await sound.unloadAsync(); } catch (e) {} sound = null; }
  };

  (async () => {
    try {
      const config = resolveActiveConfig(settings);
      if (config) {
        const uri = await synthesizeWithConfig(text, config, settings.ttsSpeed);
        if (stopped || token !== playToken) return;
        const { sound: s } = await Audio.Sound.createAsync(
          { uri }, { shouldPlay: true, rate: 1.0, shouldCorrectPitch: true });
        sound = s;
        s.setOnPlaybackStatusUpdate(st => {
          if (st.didJustFinish && !stopped && token === playToken) onDone && onDone();
        });
      } else {
        Speech.speak(normalizeSpeechText(text), {
          language: 'zh-CN',
          rate: Math.min(2.5, Math.max(0.8, settings.ttsSpeed)) * 0.95,
          onDone: () => { if (!stopped && token === playToken) onDone && onDone(); },
          onError: e => { if (!stopped && token === playToken) onError && onError(e); },
        });
      }
    } catch (e) {
      if (!stopped && token === playToken) onError && onError(e);
    }
  })();

  return stop;
}

/** 预取合成（只缓存不播放）：段间无缝衔接，失败静默（正式播放时会再试并报错） */
export function prefetchParagraph(text, settings) {
  const config = resolveActiveConfig(settings);
  if (!config || !text || !String(text).trim()) return;
  synthesizeWithConfig(text, config, settings.ttsSpeed).catch(() => {});
}

export async function pauseCloud() { if (sound) await sound.pauseAsync(); }
export async function resumeCloud() { if (sound) await sound.playAsync(); }

/* ---------------- 听书离线缓存（整章） ---------------- */

/** 某片段是否已缓存（按当前配置+语速） */
export async function isChunkCached(text, settings) {
  const config = resolveActiveConfig(settings);
  if (!config) return false;
  const uri = FileSystem.cacheDirectory + ttsCacheKey(config, text, settings.ttsSpeed);
  const info = await FileSystem.getInfoAsync(uri);
  return !!(info.exists && info.size > 0);
}

/** 本章缓存状态 {total, cached}（系统语音无需缓存，返回 system:true） */
export async function chapterCacheStatus(chapter, settings) {
  const config = resolveActiveConfig(settings);
  const chunks = chapterChunks(chapter);
  if (!config) return { system: true, total: chunks.length, cached: chunks.length };
  let cached = 0;
  for (const c of chunks) {
    const uri = FileSystem.cacheDirectory + ttsCacheKey(config, c, settings.ttsSpeed);
    const info = await FileSystem.getInfoAsync(uri);
    if (info.exists && info.size > 0) cached++;
  }
  return { system: false, total: chunks.length, cached };
}

/**
 * 一键缓存整章：逐片段合成（已缓存跳过），onProgress(done,total) 回报进度，
 * cancelRef.current=true 可取消。断网后播放直接命中缓存。
 */
export async function cacheChapterAudio(chapter, settings, onProgress, cancelRef) {
  const config = resolveActiveConfig(settings);
  if (!config) throw new Error('系统语音本身离线可用，无需缓存；云端语音请先选择语音配置');
  const chunks = chapterChunks(chapter);
  let done = 0;
  for (const c of chunks) {
    if (cancelRef && cancelRef.current) return { cancelled: true, done, total: chunks.length };
    await synthesizeWithConfig(c, config, settings.ttsSpeed);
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
export function speakWithVoice(text, settings, voiceId, { onDone, onError }) {
  const config = resolveActiveConfig(settings);
  if (!config || !voiceId || voiceId === config.voice) {
    return speakParagraph(text, settings, { onDone, onError });
  }
  const altSettings = {
    ...settings,
    ttsConfigs: (settings.ttsConfigs || []).map(c =>
      c.id === config.id ? { ...c, voice: voiceId } : c),
  };
  return speakParagraph(text, altSettings, { onDone, onError });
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
