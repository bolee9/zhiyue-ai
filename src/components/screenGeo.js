import { Platform } from 'react-native';
import { screenGeometry } from '../core/layout';
import { getSafeInsets } from '../core/deviceEnv';

/**
 * 当前平台共享容器几何（单一来源，见 core/layout）。
 * 安卓 insets 启动时原生实测一次注入；所有页面/Tab/弹层只从
 * SCREEN_GEO 取顶底距，不再各写写死值。iOS 保持原几何。
 */
export const DEVICE_INSETS = Platform.OS === 'android' ? getSafeInsets() : null;
export const SCREEN_GEO = screenGeometry(Platform.OS, DEVICE_INSETS);
