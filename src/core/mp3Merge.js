'use strict';
/**
 * MP3 分段合并净化（v0.6.9 热修复）。
 * 根因：逐段 TTS 返回的 MP3 各带 ID3v2 标签与 Xing/Info 头帧，旧实现原始
 * 字节拼接，标签与错误的总帧数头混在流中间，iOS AVPlayer 报 -11800
 * (AVFoundationErrorDomain unknown) 无法解码。
 * 本模块只保留合法 MPEG Layer III 音频帧：剥 ID3v2/ID3v1/APE 标签、
 * 丢 Xing/Info 头帧、帧对齐扫描，并校验采样率一致后拼接。
 */
const BITRATES_V1 = [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320,0];
const BITRATES_V2 = [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160,0];
const SAMPLE_RATES = { 3: [44100,48000,32000], 2: [22050,24000,16000], 0: [11025,12000,8000] };

function parseFrameHeader(b, off) {
  if (off + 4 > b.length) return null;
  const h = (b[off] << 24) | (b[off+1] << 16) | (b[off+2] << 8) | b[off+3];
  if ((h >>> 21) !== 0x7ff) return null;              // sync
  const version = (h >>> 19) & 3;                     // 3=MPEG1 2=MPEG2 0=MPEG2.5
  if (version === 1) return null;
  const layer = (h >>> 17) & 3;
  if (layer !== 1) return null;                       // Layer III only
  const brIdx = (h >>> 12) & 15;
  const srIdx = (h >>> 10) & 3;
  if (brIdx === 0 || brIdx === 15 || srIdx === 3) return null;
  const padding = (h >>> 9) & 1;
  const bitrate = (version === 3 ? BITRATES_V1 : BITRATES_V2)[brIdx] * 1000;
  const sampleRate = SAMPLE_RATES[version][srIdx];
  const coef = version === 3 ? 144 : 72;
  const frameLength = Math.floor(coef * bitrate / sampleRate) + padding;
  if (frameLength < 24 || off + frameLength > b.length) return null;
  const samplesPerFrame = version === 3 ? 1152 : 576;
  return { version, bitrate, sampleRate, frameLength,
    durationSec: samplesPerFrame / sampleRate };
}

function isXingFrame(b, off, len) {
  // Xing/Info 标记位于帧头+side info 之后，扫描帧前 64 字节足够
  const end = Math.min(off + len, off + 64);
  for (let i = off + 4; i + 4 <= end; i++) {
    const s = String.fromCharCode(b[i], b[i+1], b[i+2], b[i+3]);
    if (s === 'Xing' || s === 'Info' || s === 'VBRI') return true;
  }
  return false;
}

/** 从一段 MP3 字节中提取合法音频帧（剥标签/头帧），返回 {frames, sampleRate, durationSec} */
function extractMp3Frames(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const frames = [];
  let sampleRate = 0; let durationSec = 0; let i = 0;
  while (i + 4 <= b.length) {
    // ID3v2 标签：10 字节头 + syncsafe 尺寸（+可选 footer 10）
    if (b[i] === 0x49 && b[i+1] === 0x44 && b[i+2] === 0x33 && i + 10 <= b.length) {
      const size = ((b[i+6] & 0x7f) << 21) | ((b[i+7] & 0x7f) << 14) |
        ((b[i+8] & 0x7f) << 7) | (b[i+9] & 0x7f);
      i += 10 + size + ((b[i+5] & 0x10) ? 10 : 0);
      continue;
    }
    if (b[i] === 0x54 && b[i+1] === 0x41 && b[i+2] === 0x47) break; // ID3v1 TAG 在尾部
    const fh = parseFrameHeader(b, i);
    if (!fh) { i++; continue; } // 帧对齐扫描，跳过杂字节
    // 下一帧须紧随其后（或已到尾部/标签），防把随机 0xFFEx 当帧
    const next = i + fh.frameLength;
    const nextOk = next + 4 > b.length || !!parseFrameHeader(b, next) ||
      (b[next] === 0x49 && b[next+1] === 0x44 && b[next+2] === 0x33) ||
      (b[next] === 0x54 && b[next+1] === 0x41 && b[next+2] === 0x47);
    if (!nextOk) { i++; continue; }
    if (!isXingFrame(b, i, fh.frameLength)) {
      frames.push(b.subarray(i, next));
      if (!sampleRate) sampleRate = fh.sampleRate;
      durationSec += fh.durationSec;
    }
    i = next;
  }
  return { frames, sampleRate, durationSec };
}

/**
 * 合并多段 MP3 为 AVPlayer 可播文件字节。
 * 任一段无合法帧或采样率不一致抛中文错误（不产出坏文件冒充成功）。
 */
function mergeMp3Segments(segmentBytesList) {
  const list = segmentBytesList || [];
  if (!list.length) throw new Error('没有可合并的音频分段');
  let sampleRate = 0; let total = 0; let durationSec = 0;
  const all = [];
  list.forEach((bytes, idx) => {
    const { frames, sampleRate: sr, durationSec: d } = extractMp3Frames(bytes);
    if (!frames.length) {
      throw new Error('第 ' + (idx + 1) + ' 段音频不是有效的 MP3（可能合成返回了错误内容），请重新生成本期');
    }
    if (!sampleRate) sampleRate = sr;
    else if (sr !== sampleRate) {
      throw new Error('分段音频采样率不一致（' + sampleRate + 'Hz 与 ' + sr +
        'Hz），无法直接合并；请把两位主播换成同一平台音色后重新生成');
    }
    frames.forEach(f => { all.push(f); total += f.length; });
    durationSec += d;
  });
  const out = new Uint8Array(total);
  let off = 0;
  all.forEach(f => { out.set(f, off); off += f.length; });
  return { bytes: out, sampleRate, durationSec: Math.round(durationSec * 10) / 10,
    frameCount: all.length };
}

/** 校验单文件是否为干净 MP3（无内嵌标签/头帧且帧连续），供播放前检查 */
function inspectMp3(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const { frames, sampleRate, durationSec } = extractMp3Frames(b);
  const cleanBytes = frames.reduce((n, f) => n + f.length, 0);
  return { ok: frames.length > 0, clean: cleanBytes === b.length,
    sampleRate, durationSec: Math.round(durationSec * 10) / 10,
    frameCount: frames.length, cleanBytes, totalBytes: b.length };
}

/**
 * 本地节目路径找回：存的是绝对路径，覆盖安装/重签名后 iOS 容器 UUID
 * 变化旧路径失效。按 podcast-gen/ 相对尾巴在当前 documentDirectory 下重组。
 */
function resolveGenPath(stored, documentDirectory) {
  const s = String(stored || '');
  if (!s || !documentDirectory) return s;
  if (!s.startsWith('file:') && !s.startsWith('/')) {
    return documentDirectory + s.replace(/^\.?\//, '');
  }
  const marker = 'podcast-gen/';
  const at = s.indexOf(marker);
  if (at >= 0) return documentDirectory + s.slice(at);
  const name = s.split('/').pop();
  return name ? documentDirectory + marker + name : s;
}

/** 播放失败中文提示（不把 AVFoundation 原始英文错误甩给用户） */
function friendlyPlaybackError(err, isGenerated) {
  const msg = String((err && err.message) || err || '');
  if (/-11800|-17913|AVFoundation|AVPlayerItem/.test(msg)) {
    return isGenerated
      ? '这期音频文件损坏或格式不兼容，已尝试自动修复仍无法播放。可以点「修复」用已保存的分段重新合并（不重新付费合成），或删除后重新生成。'
      : '音频文件损坏或格式不兼容，无法播放。';
  }
  if (/no such file|not exist|ENOENT|不存在/i.test(msg)) {
    return '音频文件找不到了（可能被系统清理），请重新生成或重新下载。';
  }
  return '播放失败：' + msg;
}

module.exports = { parseFrameHeader, extractMp3Frames, mergeMp3Segments,
  inspectMp3, resolveGenPath, friendlyPlaybackError };
