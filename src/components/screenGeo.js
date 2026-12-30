import { Platform } from 'react-native';
import { screenGeometry } from '../core/layout';

/** 当前平台共享容器几何（单一来源，见 core/layout）。 */
export const SCREEN_GEO = screenGeometry(Platform.OS);
