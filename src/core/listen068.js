'use strict';
/**
* 知阅 AI v0.6.8 — 听书纯逻辑（可 node 测试，不依赖 RN）
* 章节已听/缓存状态、离线缓存计划与占用、睡眠渐弱曲线、
* 跳过长停顿/标题重复的文本预处理、时间戳书签、车载大按钮尺寸、
* 听书+阅读合并统计。播放队列的实际消费在 core/player.js（集成层接线）。
*/
const { dayKey, summarize, splitTotals} = require('./stats');

/* ---------------- 章节列表：已听标记 + 缓存状态 ---------------- */
/**
* cacheMap: { [chapterIndex]: {cached,total} | boolean}（缺省未知）
* 返回 [{index,title,state:'heard'|'current'|'todo',cache:'full'|'partial'|'none'|'unknown'|'system'}]
*/
function chapterRows(chapters, position, cacheMap, opts) {
const cur = Math.max(0, (position && position.chapter) || 0);
const system =!!(opts && opts.systemVoice);
return (chapters || []).map((ch, i) => {
let cache = 'unknown';
if (system) cache = 'system';
else if (cacheMap && cacheMap[i]!= null) {
const v = cacheMap[i];
if (v === true) cache = 'full';
else if (v === false) cache = 'none';
else if (v.total > 0 && v.cached >= v.total) cache = 'full';
else if (v.cached > 0) cache = 'partial';
else cache = 'none';
}
return {
index: i,
title: (ch && ch.title) || ('第 ' + (i + 1) + ' 章'),
state: i < cur? 'heard': (i === cur? 'current': 'todo'),
cache,
};
});
}
const CACHE_LABEL = {
full: '已缓存', partial: '部分缓存', none: '未缓存',
unknown: '缓存检查中', system: '系统语音免缓存',
};
function cacheBadgeText(cache) { return CACHE_LABEL[cache] || '';}

/* ---------------- 离线缓存管理 ---------------- */
/** 缓存接下来 N 章的计划：从当前章起（含当前章）往后 count 章，越界截断 */
function cacheNextPlan(chapterCount, fromChapter, count) {
const total = Math.max(0, chapterCount || 0);
const start = Math.max(0, Math.min(fromChapter || 0, Math.max(0, total - 1)));
const n = Math.max(1, count || 5);
const out = [];
for (let i = start; i < Math.min(total, start + n); i++) out.push(i);
return total? out: [];
}
function formatBytes(bytes) {
const b = Math.max(0, Number(bytes) || 0);
if (b < 1024) return b + ' B';
if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
if (b < 1024 * 1024 * 1024) return (b / 1024 / 1024).toFixed(1) + ' MB';
return (b / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}
/** 缓存占用文案：{bytes,files}（来自 tts.ttsCacheStats） */
function cacheUsageText(stats) {
if (!stats ||!stats.files) return '暂无语音缓存';
return '语音缓存 ' + formatBytes(stats.bytes) + ' · ' + stats.files + ' 个片段';
}
/**
* 缓存字数粗估占用：云端 MP3 约 1.3KB/字（24kHz 单声道量级），仅作量级提示，
* 界面须带「约」。返回字节数。
*/
function estimateCacheBytes(chars) {
return Math.round(Math.max(0, Number(chars) || 0) * 1300);
}
function chaptersChars(chapters, indices) {
return (indices || []).reduce((sum, i) => {
const ch = (chapters || [])[i];
if (!ch) return sum;
return sum + (ch.paragraphs || [])
.filter(p =>!String(p).startsWith('\u0001IMG:'))
.reduce((n, p) => n + String(p).length, 0);
}, 0);
}

/* ---------------- 睡眠定时音量渐弱 ---------------- */
/**
* 音量曲线：渐弱窗之前保持 1，窗内平滑（smoothstep）降到 floor，
* 到时 done=true 由调用方暂停。fadeMs 默认取总时长 20% 与 2 分钟的较小者，
* 但至少 10 秒（短定时也能听出渐弱）。
*/
function sleepFadeMs(totalMs) {
const t = Math.max(0, Number(totalMs) || 0);
return Math.max(10000, Math.min(120000, t * 0.2));
}
function sleepVolumeAt(elapsedMs, totalMs, opts) {
const total = Math.max(1, Number(totalMs) || 1);
const elapsed = Math.max(0, Number(elapsedMs) || 0);
const floor = opts && opts.floor!= null? opts.floor: 0.05;
const fade = (opts && opts.fadeMs) || sleepFadeMs(total);
const fadeStart = Math.max(0, total - fade);
if (elapsed <= fadeStart) return 1;
if (elapsed >= total) return floor;
const p = (elapsed - fadeStart) / Math.max(1, total - fadeStart);
const smooth = p * p * (3 - 2 * p);
return Math.max(floor, 1 - smooth * (1 - floor));
}
/** 一次 tick 的完整状态：{volume, dim, remainingMs, done, fading} */
function sleepTickState(startedAt, totalMs, now) {
const elapsed = Math.max(0, (now || Date.now()) - startedAt);
const total = Math.max(1, Number(totalMs) || 1);
const volume = sleepVolumeAt(elapsed, total);
return {
volume,
dim: Math.min(0.65, (1 - volume) * 0.7),
remainingMs: Math.max(0, total - elapsed),
done: elapsed >= total,
fading: volume < 1,
};
}
const SLEEP_FADE_OPTIONS = [10, 20, 30, 45]; // 分钟

/* ---------------- 跳过长停顿 / 章节标题重复朗读 ---------------- */
const LONG_PAUSE_RE = /([…‥]{2,}|[.。]{3,}|[—\-~～]{3,})/g;
/**
* 朗读前文本预处理（纯逻辑，player.js 消费）：
* - skipTitleRepeat：段首与章节标题重复（标题+标点/空白）时剥掉标题，只读正文；
* 整段就是标题则 skip=true（整段跳过）。
* - skipLongPause：省略号/破折号长停顿标记压缩为单个逗号停顿，
* 连续空行/多空格压平；纯标点段 skip=true。
* 返回 {text, skip, reason}
*/
function preprocessSpeechText(text, opts) {
const o = opts || {};
let t = String(text || '');
if (!t.trim()) return { text: '', skip: true, reason: 'empty'};
if (o.skipTitleRepeat && o.chapterTitle) {
const title = String(o.chapterTitle).trim();
const head = t.trimStart();
if (title && head.startsWith(title)) {
const rest = head.slice(title.length).replace(/^[\s:：、,.。;；\-—]+/, '');
if (!rest.trim()) return { text: '', skip: true, reason: 'title-only'};
t = rest;
}
}
if (o.skipLongPause) {
t = t.replace(LONG_PAUSE_RE, '，')
.replace(/([，。！？；：])\1+/g, '$1')
.replace(/\s*\n\s*/g, '')
.replace(/[ \t]{2,}/g, ' ');
}
if (!t.replace(/[\s，。！？；：、,.!?;:'"“”‘’（）()《》\-—…]/g, '')) {
return { text: '', skip: true, reason: 'punctuation-only'};
}
return { text: t.trim(), skip: false, reason: ''};
}
/** 跳过长停顿开时，段间停顿封顶 300ms（不改用户原设置，播放层取此有效值） */
function effectiveParaPauseMs(settings) {
const base = Number(settings && settings.ttsParaPauseMs) || 0;
if (settings && settings.ttsSkipLongPause) return Math.min(base, 300);
return base;
}
/** 换音色/语速的如实说明（界面提示用，与 player.updateSettings 行为一致） */
function voiceSwitchNote(isSystemVoice) {
return isSystemVoice
? '系统语音换语速从下一段生效；换云端音色请点「音色」选择配置'
: '换倍速不中断当前段；换音色会用新音色重新合成当前段，可能有短暂停顿';
}

/* ---------------- 时间戳书签：回听 + 转笔记 ---------------- */
/** 书签形状：{id, chapter, paragraph, chapterTitle, excerpt, atSec, createdAt} */
function normalizeAudioBookmarks(list) {
const seen = new Set();
const out = [];
for (const b of list || []) {
if (!b || b.chapter == null) continue;
const key = b.chapter + ':' + (b.paragraph || 0);
if (seen.has(key)) continue;
seen.add(key);
out.push({
id: b.id || ('abm_' + key),
chapter: Math.max(0, b.chapter | 0),
paragraph: Math.max(0, (b.paragraph || 0) | 0),
chapterTitle: b.chapterTitle || '',
excerpt: String(b.excerpt || '').slice(0, 120),
atSec: b.atSec!= null? Math.max(0, Math.round(b.atSec)): null,
createdAt: b.createdAt || b.at || 0,
});
}
return out.sort((a, b) =>
a.chapter - b.chapter || a.paragraph - b.paragraph || a.createdAt - b.createdAt);
}
/** 添加书签：同位置已存在返回 {list, added:false}，不重复 */
function addAudioBookmark(list, bm) {
const cur = normalizeAudioBookmarks(list);
const key = (bm.chapter | 0) + ':' + ((bm.paragraph || 0) | 0);
if (cur.some(b => b.chapter + ':' + b.paragraph === key)) {
return { list: cur, added: false};
}
const next = normalizeAudioBookmarks([...cur, {
...bm, id: bm.id || ('abm_' + Date.now().toString(36)),
createdAt: bm.createdAt || Date.now(),
}]);
return { list: next, added: true};
}
function removeAudioBookmark(list, id) {
return normalizeAudioBookmarks(list).filter(b => b.id!== id);
}
function formatTimestamp(sec) {
const s = Math.max(0, Math.round(Number(sec) || 0));
const h = Math.floor(s / 3600);
const m = Math.floor((s % 3600) / 60);
const ss = String(s % 60).padStart(2, '0');
return h? h + ':' + String(m).padStart(2, '0') + ':' + ss: m + ':' + ss;
}
function bookmarkLabel(bm) {
const ch = '第 ' + ((bm.chapter || 0) + 1) + ' 章' +
(bm.chapterTitle? ' · ' + bm.chapterTitle: '');
return bm.atSec!= null? ch + ' · ' + formatTimestamp(bm.atSec): ch;
}
/** 转笔记：生成 store.addNote 可直接用的 note 对象（kind:'note'） */
function bookmarkToNote(bm, bookTitle) {
return {
kind: 'note',
chapter: bm.chapter, paragraph: bm.paragraph,
startOffset: 0, endParagraph: bm.paragraph,
endOffset: String(bm.excerpt || '').length,
excerpt: bm.excerpt || '',
text: '听书书签' + (bookTitle? '《' + bookTitle + '》': '') + ' ' + bookmarkLabel(bm),
};
}

/* ---------------- 车载大按钮模式 ---------------- */
/** 按屏宽给车载模式按钮尺寸（播放钮最大，拇指盲操） */
function carButtonSizes(screenWidth) {
const w = Math.max(320, Number(screenWidth) || 375);
return {
play: Math.min(168, Math.round(w * 0.42)),
chapter: Math.min(104, Math.round(w * 0.26)),
seek: Math.min(88, Math.round(w * 0.22)),
exitHeight: 56,
titleSize: 26,
};
}

/* ---------------- 听书 + 阅读合并统计 ---------------- */
function sumSplitBetween(stats, fromKey, toKey) {
const read = (stats && stats.readDays) || {};
const listen = (stats && stats.listenDays) || {};
const days = (stats && stats.days) || {};
let r = 0, l = 0, total = 0;
for (const k of Object.keys(days)) {
if (k < fromKey || k > toKey) continue;
total += days[k] || 0;
l += Math.min(days[k] || 0, listen[k] || 0);
r += Math.min(days[k] || 0, read[k] || 0);
}
// 旧数据未拆分部分计入阅读，保证 read+listen=total
if (r + l < total) r += total - r - l;
return { read: r, listen: l, total};
}
/**
* 合并展示口径（与 stats.summarize 一致：今日=阅读+听书，周一起算本周）：
* {today:{read,listen,total}, week:{...}, total:{...}, streak, activeDays}
*/
function mergedListenStats(stats, now) {
const n = now? new Date(now): new Date();
const today = new Date(n.getFullYear(), n.getMonth(), n.getDate());
const dow = (today.getDay() + 6) % 7;
const weekStart = new Date(today); weekStart.setDate(today.getDate() - dow);
const sum = summarize(stats, n);
const totals = splitTotals(stats);
const totalAll = sum.total;
const totalListen = Math.min(totalAll, totals.listen);
return {
today: { read: sum.todayRead, listen: sum.todayListen, total: sum.today},
week: sumSplitBetween(stats, dayKey(weekStart), dayKey(today)),
total: { read: totalAll - totalListen, listen: totalListen, total: totalAll},
streak: sum.streak, activeDays: sum.activeDays,
};
}

module.exports = {
chapterRows, CACHE_LABEL, cacheBadgeText,
cacheNextPlan, formatBytes, cacheUsageText, estimateCacheBytes, chaptersChars,
sleepFadeMs, sleepVolumeAt, sleepTickState, SLEEP_FADE_OPTIONS,
preprocessSpeechText, effectiveParaPauseMs, voiceSwitchNote,
normalizeAudioBookmarks, addAudioBookmark, removeAudioBookmark,
formatTimestamp, bookmarkLabel, bookmarkToNote,
carButtonSizes, sumSplitBetween, mergedListenStats,
};
