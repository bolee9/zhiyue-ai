import { requireNativeViewManager } from 'expo-modules-core';

/**
 * 完整原生阅读器视图（本地模块 modules/native-reader）：
 * iOS TextKit / Android 原生文本布局渲染正文，原生分页滑动、
 * 长按选区+手柄、划线高亮、听读高亮。模块不可用（Expo Go 等）
 * 时导出 null，ReaderScreen 回退 v0.6.10 原型 FlatList。
 */
let NativeReaderView = null;
try {
  NativeReaderView = requireNativeViewManager('NativeReader');
} catch (e) {
  NativeReaderView = null;
}

export default NativeReaderView;
