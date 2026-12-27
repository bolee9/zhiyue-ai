import * as Speech from 'expo-speech';
import { Audio } from 'expo-av';
import * as FileSystem from 'expo-file-system';

/**
 * TTS 双引擎：
 * - system: 设备系统中文语音（免费、离线；后台受 iOS 限制）
 * - cloud:  用户自建语音代理（神经语音，支持后台/锁屏）；API Key 只在代理服务端
 * 代理协议: POST {proxyUrl}/tts  {text, voice, speed} -> audio/mpeg
 */
export const CLOUD_VOICES = [
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓 · 温暖女声' },
  { id: 'zh-CN-YunxiNeural', name: '云希 · 清朗男声' },
  { id: 'zh-CN-YunjianNeural', name: '云健 · 沉稳男声' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊 · 活泼女声' },
  { id: 'zh-CN-YunyangNeural', name: '云扬 · 播音男声' },
];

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

/** 合成一段云端语音并缓存到本地，返回文件 uri */
export async function synthesizeCloud(text, settings) {
  if (!settings.ttsProxyUrl) throw new Error('未配置语音代理地址，请在设置中填写');
  const res = await fetch(settings.ttsProxyUrl.replace(/\/$/, '') + '/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice: settings.ttsVoice, speed: settings.ttsSpeed }),
  });
  if (!res.ok) throw new Error('语音服务返回错误 ' + res.status);
  const blob = await res.blob();
  const reader = new FileReader();
  const base64 = await new Promise((resolve, reject) => {
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
  const uri = FileSystem.cacheDirectory + 'tts_' + Date.now() + '.mp3';
  await FileSystem.writeAsStringAsync(uri, base64, { encoding: FileSystem.EncodingType.Base64 });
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
      if (settings.ttsEngine === 'cloud') {
        const uri = await synthesizeCloud(text, settings);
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
