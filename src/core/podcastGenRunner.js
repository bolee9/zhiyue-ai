import * as FileSystem from 'expo-file-system';
import * as Notifications from 'expo-notifications';
import {
  loadBookContent, loadGeneratedPodcasts, saveGeneratedPodcasts,
  loadGenQueue, saveGenQueue,
} from './store';
import { getAiService, isAiConfigured } from './ai';
import { synthesizeWithConfig } from './tts';
import {
  buildScriptPrompt, buildMultiChapterPrompt, buildDigestPrompt,
  buildWholeBookPrompt, parseScript, scriptStats, chapterText,
  planDigestBatches, chapterRangeLabel, chooseHostTtsPlan, segmentSynthConfig,
  createGenJob, transitionGenJob, nextQueuedJob, restoreGenQueue,
  buildTimeline, coverSpecFor, normalizeGeneratedEpisode, rerecordPlan,
} from './podcastGen';
import { mergeMp3Segments, inspectMp3, resolveGenPath } from './mp3Merge';

/**
 * 双人播客后台生成队列执行器（App 级单例，离开生成页继续跑）：
 * 队列状态持久化（重启后 running 回到 queued 从头跑，TTS 缓存命中不重复付费）；
 * 完成时 App 内横幅 + 本地通知（无通知权限降级为仅横幅并在横幅注明）。
 */
let queue = [];
let listeners = new Set();
let getSettings = () => ({});
let processing = false;
let initialized = false;

function emit(event) {
  listeners.forEach(cb => { try { cb(queue, event); } catch (e) {} });
}
function persist() {
  saveGenQueue(queue.slice(-50)).catch(() => {});
}
function setQueue(next, event) {
  queue = next; persist(); emit(event);
}
function patchJob(id, patch, event) {
  setQueue(queue.map(j => (j.id === id ? { ...j, ...patch } : j)), event);
}
function jobById(id) { return queue.find(j => j.id === id); }

export function getGenQueue() { return queue; }
export function subscribeGenQueue(cb) {
  listeners.add(cb);
  cb(queue, null);
  return () => listeners.delete(cb);
}

export async function initGenRunner(opts) {
  if (opts && opts.getSettings) getSettings = opts.getSettings;
  if (initialized) return;
  initialized = true;
  try {
    queue = restoreGenQueue(await loadGenQueue());
  } catch (e) { queue = []; }
  emit(null);
  processQueue();
}

export function enqueueGenJobs(fieldsList) {
  const jobs = (fieldsList || []).map(f => createGenJob(f));
  setQueue([...queue, ...jobs], { type: 'enqueued', jobs });
  processQueue();
  return jobs;
}

export function pauseGenJob(id) {
  setQueue(queue.map(j => (j.id === id ? transitionGenJob(j, 'pause') : j)));
}
export function resumeGenJob(id) {
  setQueue(queue.map(j => (j.id === id ? transitionGenJob(j, 'resume') : j)));
  processQueue();
}
export function cancelGenJob(id) {
  setQueue(queue.map(j => (j.id === id ? transitionGenJob(j, 'cancel') : j)));
}
export function retryGenJob(id) {
  setQueue(queue.map(j => (j.id === id ? transitionGenJob(j, 'requeue') : j)));
  processQueue();
}
export function pauseAllGenJobs() {
  setQueue(queue.map(j => transitionGenJob(j, 'pause')));
}
export function cancelAllGenJobs() {
  setQueue(queue.map(j => transitionGenJob(j, 'cancel')));
}
export function clearFinishedGenJobs() {
  setQueue(queue.filter(j => !['done', 'cancelled'].includes(j.status)));
}

class JobInterrupted extends Error {}

function checkInterrupt(id) {
  const j = jobById(id);
  if (!j || j.status === 'cancelled') throw new JobInterrupted('cancelled');
  if (j.status === 'paused') throw new JobInterrupted('paused');
}

const GEN_DIR = () => FileSystem.documentDirectory + 'podcast-gen/';
async function ensureGenDir(sub) {
  const dir = GEN_DIR() + (sub || '');
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  return dir;
}

function b64ToBytes(b64) {
  const bin = atob(b64); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  }
  return btoa(bin);
}
async function readBytes(uri) {
  return b64ToBytes(await FileSystem.readAsStringAsync(uri,
    { encoding: FileSystem.EncodingType.Base64 }));
}
async function writeBytes(uri, bytes) {
  await FileSystem.writeAsStringAsync(uri, bytesToB64(bytes),
    { encoding: FileSystem.EncodingType.Base64 });
}
/** 帧级净化合并分段（剥 ID3/Xing 头，校验采样率），返回合并信息 */
async function mergeSegmentFiles(files, destUri) {
  const parts = [];
  for (const f of files) parts.push(await readBytes(f));
  const merged = mergeMp3Segments(parts);
  await writeBytes(destUri, merged.bytes);
  return merged;
}

/**
 * 已生成节目修复（不付费）：路径按当前容器找回；有分段文件则净化重合并，
 * 无分段则净化整期文件本身（剥内嵌标签/头帧）。返回可播 uri 与更新后节目。
 */
export async function repairGeneratedEpisode(episode) {
  const ep = normalizeGeneratedEpisode(episode);
  const doc = FileSystem.documentDirectory;
  const url = resolveGenPath(ep.url, doc);
  const segFiles = (ep.segmentFiles || []).map(f => resolveGenPath(f, doc));
  const existingSegs = [];
  for (const f of segFiles) {
    const info = await FileSystem.getInfoAsync(f).catch(() => null);
    if (info && info.exists && info.size > 0) existingSegs.push(f);
  }
  await ensureGenDir();
  let durationSec = ep.durationSec;
  if (existingSegs.length && existingSegs.length === segFiles.length) {
    const merged = await mergeSegmentFiles(existingSegs, url);
    durationSec = Math.round(merged.durationSec) || durationSec;
  } else {
    const info = await FileSystem.getInfoAsync(url).catch(() => null);
    if (!info || !info.exists || !info.size) {
      throw new Error('音频文件找不到了（可能被系统清理），请重新生成本期');
    }
    const bytes = await readBytes(url);
    const check = inspectMp3(bytes);
    if (!check.ok) throw new Error('这期音频文件已损坏且没有分段可修复，请删除后重新生成');
    if (!check.clean) {
      const merged = mergeMp3Segments([bytes]);
      await writeBytes(url, merged.bytes);
      durationSec = Math.round(merged.durationSec) || durationSec;
    }
  }
  const updated = { ...ep, url, segmentFiles: segFiles, durationSec,
    chimeUri: ep.chimeUri ? resolveGenPath(ep.chimeUri, doc) : ep.chimeUri,
    coverUri: ep.coverUri ? resolveGenPath(ep.coverUri, doc) : ep.coverUri };
  const list = await loadGeneratedPodcasts().catch(() => []);
  if (list.some(x => x.id === ep.id)) {
    await saveGeneratedPodcasts(list.map(x => (x.id === ep.id ? updated : x)));
  }
  return updated;
}

/** 程序生成片头/片尾提示音 WAV（双音正弦渐弱），本地存一份复用 */
export async function ensureChimeUri() {
  const dir = await ensureGenDir();
  const uri = dir + 'chime.wav';
  const info = await FileSystem.getInfoAsync(uri);
  if (info.exists && info.size > 0) return uri;
  const sampleRate = 22050; const seconds = 1.2;
  const n = Math.floor(sampleRate * seconds);
  const data = new Uint8Array(44 + n * 2);
  const dv = new DataView(data.buffer);
  const wstr = (off, s) => { for (let i = 0; i < s.length; i++) data[off + i] = s.charCodeAt(i); };
  wstr(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); wstr(8, 'WAVEfmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, sampleRate, true); dv.setUint32(28, sampleRate * 2, true);
  dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  wstr(36, 'data'); dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const freq = t < 0.45 ? 880 : 1174.66; // A5 -> D6 双音提示
    const env = Math.min(1, t * 30) * Math.exp(-2.2 * t);
    dv.setInt16(44 + i * 2, Math.round(Math.sin(2 * Math.PI * freq * t) * env * 9000), true);
  }
  let binary = '';
  for (let i = 0; i < data.length; i += 8192) {
    binary += String.fromCharCode.apply(null, data.subarray(i, i + 8192));
  }
  await FileSystem.writeAsStringAsync(uri, btoa(binary),
    { encoding: FileSystem.EncodingType.Base64 });
  return uri;
}

async function notifyDone(episode) {
  let notified = false;
  try {
    const perm = await Notifications.getPermissionsAsync();
    if (perm.granted) {
      await Notifications.scheduleNotificationAsync({
        content: { title: 'AI 播客生成完成', body: episode.title },
        trigger: null,
      });
      notified = true;
    }
  } catch (e) { /* 无权限/失败降级 App 内横幅 */ }
  return notified;
}

async function genScriptForJob(job, settings) {
  if (!isAiConfigured(settings)) throw new Error('尚未配置 AI 服务，请到「设置 → AI 服务」填写');
  const content = await loadBookContent(job.bookId);
  const ai = getAiService(settings);
  const opts = { hosts: job.hosts, style: job.style, minutes: job.minutes,
    nextPreview: job.nextPreview };
  const actual = { aiCalls: 0, aiInputChars: 0, aiOutputChars: 0 };
  const ask = async prompt => {
    checkInterrupt(job.id);
    actual.aiCalls++; actual.aiInputChars += prompt.length;
    const reply = await ai.ask([{ role: 'user', content: prompt }]);
    actual.aiOutputChars += String(reply || '').length;
    return reply;
  };
  let prompt; let source = job.scopeLabel;
  if (job.mode === 'whole') {
    const batches = planDigestBatches(content.chapters);
    if (!batches.length) throw new Error('没有可用的正文章节（疑似只有目录/版权页）');
    const digests = [];
    for (let i = 0; i < batches.length; i++) {
      patchJob(job.id, { progress: '提取各章要点 ' + (i + 1) + '/' + batches.length,
        progressRatio: (i / batches.length) * 0.4 });
      digests.push(await ask(buildDigestPrompt(job.bookTitle, batches[i])));
    }
    source = '全书精华';
    prompt = buildWholeBookPrompt(job.bookTitle, digests, opts);
  } else if (job.mode === 'multi') {
    const chapters = [...job.chapterIndices].sort((a, b) => a - b).map(i => ({
      title: content.chapters[i].title, text: chapterText(content.chapters[i]),
    }));
    source = chapters.map(c => c.title).join('、');
    prompt = buildMultiChapterPrompt(job.bookTitle, chapters, opts);
  } else {
    const idx = job.chapterIndices[0] || 0;
    const ch = content.chapters[idx];
    if (!ch) throw new Error('章节不存在');
    source = ch.title || ('第' + (idx + 1) + '章');
    prompt = buildScriptPrompt(job.bookTitle, ch.title, chapterText(ch), opts);
  }
  patchJob(job.id, { progress: '生成剧本中…', progressRatio: 0.45 });
  const script = parseScript(await ask(prompt));
  return { script: script.map(s => ({ ...s, source })), aiActual: actual, content };
}

async function synthScript(job, script, settings, epId) {
  let plan = chooseHostTtsPlan(settings, job.hosts, job.synthMode);
  if (plan.mode === 'none') throw new Error(plan.reason);
  const dir = await ensureGenDir(epId + '/');
  const run = async usePlan => {
    const files = [];
    for (let i = 0; i < script.length; i++) {
      checkInterrupt(job.id);
      patchJob(job.id, {
        progress: '合成 ' + (i + 1) + '/' + script.length +
          (usePlan.mode === 'moss' ? '（MOSS 双人模型）' : '（双音色逐段）'),
        progressRatio: 0.5 + 0.45 * (i / script.length),
      });
      const { config, text } = segmentSynthConfig(usePlan, script[i]);
      const uri = await synthesizeWithConfig(text, config, 1, { timeoutMs: 60000 });
      const dest = dir + 'seg-' + i + '.mp3';
      await FileSystem.copyAsync({ from: uri, to: dest });
      files.push(dest);
    }
    return files;
  };
  let modeLabel = plan.mode === 'moss' ? 'MOSS-TTSD 双人模型' : '双音色逐段';
  let files;
  try {
    files = await run(plan);
  } catch (e) {
    if (plan.mode === 'moss' && !(e instanceof JobInterrupted)) {
      plan = chooseHostTtsPlan(settings, job.hosts, 'dual');
      if (plan.mode === 'none') throw e;
      modeLabel = '双音色逐段（MOSS 不可用已降级）';
      files = await run(plan);
    } else throw e;
  }
  // 合并分段为整期 mp3：帧级净化（剥每段 ID3/Xing 头），否则 AVPlayer -11800
  const uri = GEN_DIR() + epId + '.mp3';
  const merged = await mergeSegmentFiles(files, uri);
  return { uri, segmentFiles: files, modeLabel, synthMode: plan.mode,
    durationSec: Math.round(merged.durationSec) };
}

async function runJob(job) {
  const settings = getSettings();
  const epId = 'gen-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
  let script = job.script;
  let aiActual = job.aiActual || null;
  if (!script || !script.length) { // 已有剧本（含暂停恢复）不重复付 AI 费
    const r = await genScriptForJob(job, settings);
    script = r.script; aiActual = r.aiActual;
    patchJob(job.id, { script, aiActual });
  }
  checkInterrupt(job.id);
  const { uri, segmentFiles, modeLabel, synthMode, durationSec: realDur } =
    await synthScript(job, script, settings, epId);
  patchJob(job.id, { progress: '入库中…', progressRatio: 0.97 });
  // 自动封面：原书封面复制到节目目录（+标题/主播叠加规格）；无原封面用程序化封面卡
  let coverUri = '';
  if (job.coverFile) {
    try {
      const ext = (job.coverFile.split('.').pop() || 'jpg').toLowerCase();
      coverUri = GEN_DIR() + epId + '-cover.' + ext;
      await FileSystem.copyAsync({
        from: FileSystem.documentDirectory + 'covers/' + job.coverFile, to: coverUri });
    } catch (e) { coverUri = ''; }
  }
  const chimeUri = job.introOutro ? await ensureChimeUri().catch(() => '') : '';
  const stats = scriptStats(script);
  const episode = normalizeGeneratedEpisode({
    id: epId, title: '《' + job.bookTitle + '》' + (job.scopeLabel || ''),
    url: uri, desc: script.map(x => x.speaker + '：' + x.text).join('\n'),
    script, segmentFiles, bookId: job.bookId, bookTitle: job.bookTitle,
    chapterTitle: job.scopeLabel, genMode: job.mode, modeLabel, synthMode,
    hosts: job.hosts, style: job.style, minutes: job.minutes,
    seasonLabel: job.seasonLabel, coverUri,
    coverSpec: coverSpecFor(job.bookTitle, job.scopeLabel, job.hosts),
    introOutro: !!job.introOutro, chimeUri,
    timeline: buildTimeline(script, realDur || Math.round(stats.estMin * 60)),
    costActual: {
      ...(aiActual || {}), ttsChars: stats.chars,
    },
    createdAt: Date.now(), durationSec: realDur || Math.round(stats.estMin * 60),
  });
  const list = await loadGeneratedPodcasts();
  await saveGeneratedPodcasts([episode, ...list]);
  return episode;
}

async function processQueue() {
  if (processing) return;
  const next = nextQueuedJob(queue);
  if (!next) return;
  processing = true;
  setQueue(queue.map(j => (j.id === next.id
    ? transitionGenJob(j, 'start', { progress: '开始生成…', error: '' }) : j)));
  try {
    const episode = await runJob(jobById(next.id) || next);
    const notified = await notifyDone(episode);
    setQueue(queue.map(j => (j.id === next.id
      ? transitionGenJob(j, 'done', { progress: '已生成', progressRatio: 1,
          episodeId: episode.id }) : j)),
      { type: 'done', episode, notified });
  } catch (e) {
    if (e instanceof JobInterrupted) {
      // paused/cancelled 状态已由用户操作写入，不覆盖
      emit({ type: e.message, jobId: next.id });
    } else {
      setQueue(queue.map(j => (j.id === next.id
        ? transitionGenJob(j, 'fail', { error: e.message, progress: '' }) : j)),
        { type: 'failed', jobId: next.id, error: e.message });
    }
  } finally {
    processing = false;
    processQueue();
  }
}

/**
 * 单句重录：重合成该句替换分段文件并重合并整期（逐段/MOSS 分段文件均可）。
 * 返回更新后的节目；旧节目无分段文件抛 rerecordPlan 的如实原因。
 */
export async function rerecordSegment(episode, segmentIndex, settings) {
  const ep = normalizeGeneratedEpisode(episode);
  const planCheck = rerecordPlan(ep, segmentIndex, ep.synthMode);
  if (!planCheck.ok) throw new Error(planCheck.reason);
  const plan = chooseHostTtsPlan(settings, ep.hosts, ep.synthMode);
  if (plan.mode === 'none') throw new Error(plan.reason);
  const seg = ep.script[segmentIndex];
  const { config, text } = segmentSynthConfig(plan, seg);
  // 加空格后缀绕开旧缓存键，保证真重合成（否则命中旧音频等于没重录）
  const uri = await synthesizeWithConfig(text + ' ', config, 1, { timeoutMs: 60000 });
  const segFiles = ep.segmentFiles.map(f => resolveGenPath(f, FileSystem.documentDirectory));
  const epUrl = resolveGenPath(ep.url, FileSystem.documentDirectory);
  await FileSystem.copyAsync({ from: uri, to: segFiles[segmentIndex] });
  const merged = await mergeSegmentFiles(segFiles, epUrl);
  const updated = {
    ...ep, url: epUrl, segmentFiles: segFiles,
    durationSec: Math.round(merged.durationSec) || ep.durationSec,
    costActual: { ...(ep.costActual || {}),
      rerecordChars: ((ep.costActual || {}).rerecordChars || 0) + seg.text.length },
  };
  const list = await loadGeneratedPodcasts();
  await saveGeneratedPodcasts(list.map(x => (x.id === ep.id ? updated : x)));
  return updated;
}
