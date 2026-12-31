import { Platform, StatusBar } from 'react-native';
import { requireNativeModule } from 'expo-modules-core';

/**
 * 设备环境桥（本地原生模块 modules/now-playing 扩展）：
 * - getSafeInsets：安卓实测状态栏+挖孔+导航栏 insets（dp），
 *   iOS 返回 safeAreaInsets。旧包/Expo Go 无此函数时返回 null，
 *   调用方走保守兜底，绝不假装测到了。
 * - 车载识别：iOS AVAudioSession 路由 carAudio（CarPlay）；
 *   安卓 UiMode 车载模式（Android Auto）或已连接蓝牙设备类别为
 *   车载音频。普通蓝牙耳机与车载蓝牙在路由层不可区分，不误报。
 */
let native = null;
try { native = requireNativeModule('NowPlaying'); } catch (e) { native = null; }

export function getSafeInsets() {
  if (native && native.getSafeInsets) {
    try {
      const r = native.getSafeInsets();
      if (r && (r.top > 0 || r.bottom > 0)) {
        return { top: Number(r.top) || 0, bottom: Number(r.bottom) || 0 };
      }
    } catch (e) {}
  }
  if (Platform.OS === 'android') {
    // JS 兜底：RN StatusBar.currentHeight 为状态栏高（dp）；
    // 底部手势区无 JS 接口，给保守值。原生实测优先于此。
    const top = StatusBar.currentHeight || 0;
    return { top: Math.max(top, 28), bottom: 24 };
  }
  return null;
}

export function getCarState() {
  if (native && native.getCarState) {
    try {
      const r = native.getCarState();
      if (r) return { connected: !!r.connected, kind: r.kind || '' };
    } catch (e) {}
  }
  return { connected: false, kind: '' };
}

export function addCarStateListener(handler) {
  if (!native || !native.addListener) return () => {};
  try {
    const sub = native.addListener('onCarStateChanged', handler);
    return () => { try { sub.remove(); } catch (e) {} };
  } catch (e) { return () => {}; }
}
