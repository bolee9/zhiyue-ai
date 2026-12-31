'use strict';
const assert = require('assert');
const { extractMp3Frames, mergeMp3Segments, inspectMp3, resolveGenPath,
  friendlyPlaybackError } = require('../src/core/mp3Merge');

// 造 MPEG1 LayerIII 128kbps 44100Hz 帧（帧长 417）
function frame(fill, xing) {
  const len = Math.floor(144 * 128000 / 44100);
  const b = new Uint8Array(len).fill(fill || 0);
  b[0] = 0xff; b[1] = 0xfb; b[2] = 0x90; b[3] = 0x00;
  if (xing) { const s = 'Xing'; for (let i = 0; i < 4; i++) b[36 + i] = s.charCodeAt(i); }
  return b;
}
function id3(payloadLen) {
  const b = new Uint8Array(10 + payloadLen);
  b.set([0x49, 0x44, 0x33, 3, 0, 0,
    (payloadLen >> 21) & 0x7f, (payloadLen >> 14) & 0x7f,
    (payloadLen >> 7) & 0x7f, payloadLen & 0x7f]);
  return b;
}
function cat(...parts) {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(n); let o = 0;
  parts.forEach(p => { out.set(p, o); o += p.length; });
  return out;
}
const segA = cat(id3(20), frame(1, true), frame(2), frame(3));
const segB = cat(id3(10), frame(4, true), frame(5));
const merged = mergeMp3Segments([segA, segB]);
assert.strictEqual(merged.frameCount, 3, '剥 ID3 与 Xing 后剩 3 帧');
assert.strictEqual(merged.sampleRate, 44100);
assert.ok(merged.durationSec === 0.1);
assert.ok(inspectMp3(merged.bytes).clean, '合并结果帧连续无标签');
assert.ok(!inspectMp3(cat(segA, segB)).clean, '旧字节拼接不干净（复现根因）');
// 旧整期文件净化救回
const rescued = mergeMp3Segments([cat(segA, segB)]);
assert.strictEqual(rescued.frameCount, 3);
// 无效段抛中文错误
assert.throws(() => mergeMp3Segments([new Uint8Array([1, 2, 3])]), /不是有效的 MP3/);
// 采样率不一致（MPEG2 22050 帧头 0xFFF3, 64kbps idx8? 用 V2 表 idx=8->64k, sr idx0=22050, 帧长 72*64000/22050=208）
function frame22k() {
  const len = Math.floor(72 * 64000 / 22050);
  const b = new Uint8Array(len);
  b[0] = 0xff; b[1] = 0xf3; b[2] = 0x80; b[3] = 0x00;
  return b;
}
assert.throws(() => mergeMp3Segments([cat(frame(1), frame(2)), cat(frame22k(), frame22k())]),
  /采样率不一致/);
// 路径找回：容器 UUID 变化
assert.strictEqual(
  resolveGenPath('file:///var/mobile/Containers/Data/Application/OLD-UUID/Documents/podcast-gen/gen-1.mp3',
    'file:///var/mobile/Containers/Data/Application/NEW-UUID/Documents/'),
  'file:///var/mobile/Containers/Data/Application/NEW-UUID/Documents/podcast-gen/gen-1.mp3');
assert.strictEqual(resolveGenPath('podcast-gen/gen-1/seg-0.mp3', 'file:///doc/'),
  'file:///doc/podcast-gen/gen-1/seg-0.mp3');
// 中文提示不露英文原始错误
const tip = friendlyPlaybackError(new Error('发生未知错误 (-17913) - AVPlayerItem -11800 AVFoundationErrorDomain'), true);
assert.ok(/修复/.test(tip) && !/AVFoundation/.test(tip));
console.log('v069 ok');
// 选书层标签拉伸守卫：横向 ScrollView 必须定高+flexGrow0
const picker = require('fs').readFileSync('src/components/BookPicker.js', 'utf8');
assert.ok(/chipScroll: \{ height: 42, flexGrow: 0, flexShrink: 0 \}/.test(picker), '筛选标签行定高防拉伸');
assert.ok(/chip: \{\s+height: 30/.test(picker), '胶囊标签定高');
assert.ok(picker.includes('style={styles.chipScroll}'), '标签行用定高样式');
console.log('v069 picker guard ok');
