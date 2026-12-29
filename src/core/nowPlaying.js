import { requireNativeModule } from 'expo-modules-core';

/**
 * 锁屏/控制中心正在播放桥（本地原生模块 modules/now-playing）。
 * 根因：expo-av 只播放不写 Now Playing 信息，旧版从未设置标题/封面/进度，
 * 也没注册远程命令，锁屏自然不显示。旧包/Expo Go 无此模块时静默降级不崩。
 */
let native = null;
try { native = requireNativeModule('NowPlaying'); } catch (e) { native = null; }

export function setNowPlaying(info) {
  if (!native) return;
  try {
    native.setNowPlaying({
      title: info.title || '知阅 AI',
      artist: info.artist || '',
      album: info.album || '',
      duration: info.duration || 0,
      position: info.position || 0,
      playing: !!info.playing,
      rate: info.rate || 1,
      artworkUri: info.artworkUri || null,
    });
  } catch (e) {}
}

export function clearNowPlaying() {
  if (!native) return;
  try { native.clearNowPlaying(); } catch (e) {}
}

/** 远程命令订阅：play/pause/toggle/next/previous/skipForward/skipBackward/seek */
export function addRemoteCommandListener(handler) {
  if (!native || !native.addListener) return () => {};
  try {
    const sub = native.addListener('onRemoteCommand', handler);
    return () => { try { sub.remove(); } catch (e) {} };
  } catch (e) { return () => {}; }
}
