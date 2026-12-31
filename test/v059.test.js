'use strict';
const assert = require('assert');
const fs = require('fs');
const pf = require('../src/core/pageFlip');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const W = 390;

// --- 状态序列：正向翻页（点按）条带起始露旧页、终点整页对齐 ---
ok(pf.stripFlipStart(1, W, 0) === 0 && pf.stripRest(W) === -W, '正向翻页 0→-w');
// --- 状态序列：反向翻页 ---
ok(pf.stripFlipStart(-1, W, 0) === -2 * W && pf.stripRest(W) === -W, '反向翻页 -2w→-w');
// 拖动继承不跳变
ok(pf.stripFlipStart(1, W, -120) === -120, '左拖松手继承偏移');
ok(pf.stripFlipStart(-1, W, 120) === -2 * W + 120, '右拖松手继承偏移');

// --- 动画锁队列：快速连翻串行，同一时刻只执行一翻 ---
{
  const q = pf.createFlipQueue(4);
  const seq = [];
  seq.push(q.request(1));            // start（第1翻执行）
  seq.push(q.request(1));            // queued
  seq.push(q.request(1));            // queued
  seq.push(q.request(-1));           // queued（反向也排队，不并行）
  assert.deepStrictEqual(seq, ['start', 'queued', 'queued', 'queued']); n++;
  assert.deepStrictEqual(q.snapshot(), { active: 1, queued: [1, 1, -1] }); n++;
  ok(q.finish() === 1, '第1翻落定→执行第2翻');
  ok(q.finish() === 1, '第2翻落定→执行第3翻');
  ok(q.finish() === -1, '第3翻落定→执行反向翻');
  ok(q.finish() === null, '队列空→回空闲');
  ok(q.request(-1) === 'start', '空闲后可立即反向翻');
  q.reset();
  ok(q.snapshot().active === null && q.snapshot().queued.length === 0, 'reset 清空');
}
// 队列上限：连点爆页被丢弃，不无限积压
{
  const q = pf.createFlipQueue(4);
  q.request(1);
  const r = [q.request(1), q.request(1), q.request(1), q.request(1), q.request(1), q.request(1)];
  assert.deepStrictEqual(r, ['queued', 'queued', 'queued', 'queued', 'dropped', 'dropped']); n++;
  ok(q.request(0) === 'dropped', '非法方向丢弃');
}
// 边界推进：书尾请求开始后 finish 不卡死，后续请求可执行
{
  const q = pf.createFlipQueue(4);
  ok(q.request(1) === 'start' && q.request(-1) === 'queued', '边界前排队');
  ok(q.finish() === -1, '边界 finish 推进队列');
  ok(q.finish() === null, '推进后空闲');
}

// --- 跨章落点：下一章第1页、上一章末页、双页对齐 ---
ok(pf.crossChapterPage(1, 30, false) === 0, '跨到下一章第1页');
ok(pf.crossChapterPage(-1, 30, false) === 29, '跨到上一章末页');
ok(pf.crossChapterPage(-1, 30, true) === 28, '双页上一章末页偶数对齐');
ok(pf.crossChapterPage(-1, 1, false) === 0, '单页章不越界');

// --- 页脚模型：全书进度与本章页码标签区分、跨章从1是本章口径 ---
{
  const f = pf.footerModel({ clock: '13:27', chapterPage: 0, chapterPages: 12, bookPercent: 37 });
  ok(f.left === '全书 37%', '左=全书进度');
  ok(f.right === '13:27 · 本章 1/12 页', '右=本章页码明示口径');
  const g = pf.footerModel({ clock: '', chapterPage: 99, chapterPages: 12, bookPercent: 140 });
  ok(g.page === 12 && g.percent === 100, '页码/进度钳制不越界');
}

// --- 源码级锁定：clipping / 页脚单层 / 快照冻结 / 动画锁 / 跨章显式落点 ---
const reader = fs.readFileSync(__dirname + '/../src/screens/ReaderScreen.js', 'utf8');
ok(reader.includes("flex: 1, overflow: 'hidden'"), '页容器 clipping');
ok((reader.match(/overflow: 'hidden', backgroundColor: theme.bg/g) || []).length >= 3, '条带页槽 clipping（v0.6.6 当前槽统一 PageBody 后三槽）');
ok(!reader.includes('footerLeft') && !reader.includes('footerRight'), '纯文本页不再自带页脚');
ok((reader.match(/styles\.pageFooter,/g) || []).length === 3, '页脚每模式只渲染一层（原生/原型回退/条带三分支互斥，v0.6.11）');
ok(reader.includes('displayFooter') && reader.includes('footerModel'), '页脚单一数据源');
ok(reader.includes('stripFrozenRef') && reader.includes('stripPrev'), '翻页快照冻结');
ok(reader.includes('createFlipQueue(4)') && reader.includes('advanceFlipQueue'), '动画锁队列接入');
ok(reader.includes('if (flipRef.current) return; // 翻页动画中不拖页'), '动画中拖动不并行');
ok(reader.includes('crossChapterPage(1, 1, dualPage)'), '跨章显式落点');
ok(!reader.includes('setFlip({ dir, snap'), '死状态 flip.snap 已删');
ok(fs.existsSync(__dirname + '/../docs/pageflip-root-cause.md'), '定位报告存在');
console.log('v059 ok', n);

// --- 听筒模式修复 ---
const am = require('../src/core/audioMode');
ok(am.PLAYBACK_AUDIO_MODE.allowsRecordingIOS === false, '播放模式走扬声器');
ok(am.PLAYBACK_AUDIO_MODE.playsInSilentModeIOS === true, '静音模式可播');
ok(am.PLAYBACK_AUDIO_MODE.staysActiveInBackground === true, '后台播放');
ok(am.PLAYBACK_AUDIO_MODE.playThroughEarpieceAndroid === false, 'Android不走听筒');
ok(am.PLAYBACK_AUDIO_MODE.shouldDuckAndroid === true, 'Android ducking');
ok(am.RECORDING_AUDIO_MODE.allowsRecordingIOS === true, '录音模式仅录音期');
const player = fs.readFileSync(__dirname + '/../src/screens/PlayerScreen.js', 'utf8');
ok((player.match(/restorePlaybackAudioMode/g) || []).length >= 3, '录音停止+失败均恢复播放模式');
ok(!player.includes('allowsRecordingIOS: true'), '录音模式集中管理不散写');
const app = fs.readFileSync(__dirname + '/../App.js', 'utf8');
ok(app.includes('恢复播放前重置会话'), '播客恢复播放重置会话');
console.log('v059 audio ok');

// --- 锁屏正在播放 ---
ok(fs.existsSync(__dirname + '/../modules/now-playing/ios/NowPlayingModule.swift'), 'iOS NowPlaying模块');
ok(fs.existsSync(__dirname + '/../modules/now-playing/android/src/main/java/expo/modules/nowplaying/NowPlayingModule.kt'), 'Android MediaSession模块');
const swift = fs.readFileSync(__dirname + '/../modules/now-playing/ios/NowPlayingModule.swift', 'utf8');
ok(swift.includes('MPNowPlayingInfoCenter') && swift.includes('MPRemoteCommandCenter'), 'iOS信息中心+远程命令');
const kt = fs.readFileSync(__dirname + '/../modules/now-playing/android/src/main/java/expo/modules/nowplaying/NowPlayingModule.kt', 'utf8');
ok(kt.includes('MediaSession') && kt.includes('startForeground'), 'Android媒体会话+前台通知');
ok(app.includes('setNowPlaying') && app.includes('addRemoteCommandListener'), 'App上报+远程命令接线');
console.log('v059 nowplaying ok');
