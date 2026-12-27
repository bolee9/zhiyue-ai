import * as Speech from 'expo-speech';
import { Audio } from 'expo-av';
import * as FileSystem from 'expo-file-system';
import {
  AZURE_VOICES, resolveActiveConfig, buildTtsRequest, ttsCacheKey,
} from './ttsConfig';
import { chapterChunks } from './textChunks';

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
        Speech.speak(text, {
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
