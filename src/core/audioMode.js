'use strict';
/**
 * 音频会话模式（v0.5.9 听筒模式修复，纯逻辑可单测）。
 * 根因：iOS allowsRecordingIOS=true（PlayAndRecord 类别）时系统默认把输出路由到
 * 听筒（receiver）而非扬声器，expo-av 文档明示须在录音结束后设回 false 恢复扬声器。
 * 旧代码录音陪读停止后只在 askCompanion 成功路径 initAudioMode，识别失败/异常/
 * 取消路径不恢复，之后听书/播客一直走听筒（声音小、贴耳才听得见）。
 * 播放模式：不强制路由——蓝牙/耳机连接时系统仍走外设，仅无外设时走扬声器。
 */
const PLAYBACK_AUDIO_MODE = {
  allowsRecordingIOS: false, // 关键：false 才走扬声器（true 走听筒）
  playsInSilentModeIOS: true,
  staysActiveInBackground: true,
  interruptionModeIOS: 1, // DoNotMix
  interruptionModeAndroid: 2, // DuckOthers
  shouldDuckAndroid: true,
  playThroughEarpieceAndroid: false, // Android 明确不走听筒
};
const RECORDING_AUDIO_MODE = {
  ...PLAYBACK_AUDIO_MODE,
  allowsRecordingIOS: true, // 仅录音期间，结束必须恢复 PLAYBACK_AUDIO_MODE
};
module.exports = { PLAYBACK_AUDIO_MODE, RECORDING_AUDIO_MODE };
