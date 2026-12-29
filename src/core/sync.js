import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system';
import {
  listBooks, saveBooksMeta, loadSettings, saveSettings,
  loadVocab, saveVocab, loadPodcastSubs, savePodcastSubs,
  loadPodcastProgress, savePodcastProgress, loadStats, saveStats,
  loadAiChats, saveAiChats, loadPlayHistory, savePlayHistory,
} from './store';
import { buildRecords, diffLocal, applyRemoteToBooks, visibleTrashItems } from './syncCore';
import {
  buildChanges, diffChanges, applyChangesToBooks, resolveSyncEngine, changeKey,
} from './syncV1Core';
import { splitSyncSecrets, mergeSyncSecrets } from './secureSecrets';
import { planUploads, planDownloads, enqueueRetry, dequeueRetry } from './fileSync';
import { secureGetJson, secureSetJson, SYNC_SECRETS_KEY } from './secureStore';

/**
 * 知阅 AI — 账号同步客户端
 * 未登录/未配置服务地址时完全本地可用；同步失败只记录状态，不影响阅读。
 * 状态存 AsyncStorage：服务地址、邮箱、令牌、增量游标、同步基线、墓碑、孤儿记录。
 */
const SYNC_KEY = 'zhiyue.sync.v1';
const BOOK_DIR = FileSystem.documentDirectory + 'books/';

const DEFAULT_STATE = {
  serverUrl: '', email: '', token: '', refreshToken: '',
  lastSyncAt: 0, lastSeq: 0, base: {}, basePayloads: {},
  tombstones: {}, orphans: [], fileSync: false, lastError: '',
  // v1 结构化同步（步骤 2）：默认 legacy，后台 featureFlags.syncV1 灰度/回退
  syncEngine: 'legacy', v1Cursor: 0, v1Base: {}, v1BasePayloads: {},
  v1Tombstones: {}, v1Orphans: [], pendingChanges: [],
  fileSyncedFps: [], fileRetry: [], fileSyncStatus: null,
};

export async function loadSyncState() {
  try {
    const raw = await AsyncStorage.getItem(SYNC_KEY);
    const plain = raw ? JSON.parse(raw) : {};
    let secrets = await secureGetJson(SYNC_SECRETS_KEY);
    if (plain.token || plain.refreshToken) { // 旧明文令牌迁移
      const split = splitSyncSecrets(plain);
      if (await secureSetJson(SYNC_SECRETS_KEY, split.secrets)) {
        await AsyncStorage.setItem(SYNC_KEY, JSON.stringify(split.plain));
        secrets = split.secrets;
      }
    }
    return { ...DEFAULT_STATE, ...mergeSyncSecrets(plain, secrets) };
  } catch (e) { return { ...DEFAULT_STATE }; }
}
export async function saveSyncState(state) {
  const { plain, secrets } = splitSyncSecrets(state);
  const ok = await secureSetJson(SYNC_SECRETS_KEY, secrets);
  await AsyncStorage.setItem(SYNC_KEY, JSON.stringify(ok ? plain : state));
}

const trimUrl = u => String(u || '').trim().replace(/\/+$/, '');

async function api(state, path, options = {}, retry = true) {
  const url = trimUrl(state.serverUrl) + path;
  let res;
  try {
    res = await fetch(url, {
      method: options.method || 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(state.token ? { Authorization: 'Bearer ' + state.token } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch (e) {
    throw new Error('连不上同步服务，请检查地址与网络');
  }
  if (res.status === 401 && retry && state.refreshToken && !path.startsWith('/auth/')) {
    const refreshed = await api(state, '/auth/refresh', {
      method: 'POST', body: { refreshToken: state.refreshToken },
    }, false).catch(() => null);
    if (refreshed && refreshed.token) {
      state.token = refreshed.token;
      state.refreshToken = refreshed.refreshToken;
      await saveSyncState(state);
      return api(state, path, options, false);
    }
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ('同步服务错误 HTTP ' + res.status));
  return data;
}

export async function checkHealth(serverUrl) {
  const state = { ...DEFAULT_STATE, serverUrl };
  return api(state, '/health');
}

export async function registerOrLogin(serverUrl, email, password, mode) {
  const state = await loadSyncState();
  state.serverUrl = trimUrl(serverUrl);
  let data;
  try {
    data = await api(state, mode === 'register' ? '/v1/auth/register' : '/v1/auth/login', {
      method: 'POST', body: { email: email.trim(), password },
    });
  } catch (e) {
    if (!/HTTP 404|HTTP 405/.test(e.message)) throw e; // 旧自建服务无 v1 路由时回退
    data = await api(state, mode === 'register' ? '/auth/register' : '/auth/login', {
      method: 'POST', body: { email: email.trim(), password },
    });
  }
  // 换账号登录时重置同步基线，避免串号
  if (state.email && state.email !== data.email) {
    state.base = {}; state.basePayloads = {}; state.tombstones = {};
    state.orphans = []; state.lastSeq = 0; state.lastSyncAt = 0;
    state.v1Base = {}; state.v1BasePayloads = {}; state.v1Tombstones = {};
    state.v1Orphans = []; state.v1Cursor = 0; state.pendingChanges = [];
  }
  state.email = data.email;
  state.token = data.token;
  state.refreshToken = data.refreshToken;
  state.lastError = '';
  await saveSyncState(state);
  return state;
}

export async function logout() {
  const state = await loadSyncState();
  if (state.token && state.serverUrl) {
    await api(state, '/auth/logout', { method: 'POST' }).catch(() => {});
  }
  state.token = ''; state.refreshToken = ''; state.email = '';
  state.base = {}; state.basePayloads = {}; state.tombstones = {};
  state.orphans = []; state.lastSeq = 0; state.lastSyncAt = 0;
  state.v1Base = {}; state.v1BasePayloads = {}; state.v1Tombstones = {};
  state.v1Orphans = []; state.v1Cursor = 0; state.pendingChanges = [];
  await saveSyncState(state);
  return state;
}

let syncing = false;
/**
 * 执行一次同步：拉取远端变更并应用 -> 计算本地变更（含删除墓碑）-> 推送。
 * onSettingsApplied(patch) 通知 UI 刷新设置。返回 {pushed, pulled} 或抛错。
 */
export async function syncNow(options = {}) {
  if (syncing) return { skipped: true };
  const state = await loadSyncState();
  if (!state.serverUrl) throw new Error('尚未配置同步服务地址');
  if (!state.token) throw new Error('尚未登录');
  syncing = true;
  try {
    const engine = resolveSyncEngine(state, options.remoteConfig);
    if (engine !== state.syncEngine) { state.syncEngine = engine; }
    // 文件同步（步骤4）：先上传本地书文件并写回 r2FileKey 随元数据推送，
    // 元数据同步后再下载云端占位书缺失的正文。失败进重试队列不阻塞数据同步。
    let fileResult = null;
    if (state.fileSync) {
      fileResult = await syncBookFiles(state, options).catch(e => ({ error: e.message }));
    }
    const result = engine === 'v1'
      ? await syncNowV1(state, options)
      : await syncNowLegacy(state, options);
    if (state.fileSync) {
      const dl = await downloadMissingBooks(state, options).catch(e => ({ error: e.message }));
      fileResult = { ...(fileResult || {}), ...(dl || {}) };
      await saveSyncState(state).catch(() => {});
    }
    return { ...result, fileSync: fileResult };
  } catch (e) {
    state.lastError = e.message;
    await saveSyncState(state).catch(() => {});
    throw e;
  } finally {
    syncing = false;
  }
}

async function syncNowLegacy(state, { onSettingsApplied } = {}) {
  try {
    const settings = await loadSettings();
    let books = await listBooks();
    let playHistory = await loadPlayHistory().catch(() => ({ entries: [], deleted: {} }));
    const localRecords = buildRecords(books, settings, Date.now(), { playHistory });
    const localById = {};
    for (const r of localRecords) localById[r.id] = r;
    for (const [id, deletedAt] of Object.entries(state.tombstones)) {
      if (!localById[id]) {
        localById[id] = { id, kind: id.split(':')[0], payload: state.basePayloads[id] || null, updated_at: deletedAt, deleted_at: deletedAt };
      }
    }

    const pull = await api(state, '/sync/pull?since=' + (state.lastSeq || 0));
    const remoteRecords = [...(state.orphans || []), ...pull.records];
    const idsByFp = new Map(books.map(b => [b.fingerprint, b.id]));
    const applied = applyRemoteToBooks(books, remoteRecords, localById, state.base);
    books = applied.books;
    // 云端删除传播到本地：删正文文件
    for (const fp of applied.deletedBookFps) {
      const localId = idsByFp.get(fp);
      if (localId) await FileSystem.deleteAsync(BOOK_DIR + localId + '.json', { idempotent: true }).catch(() => {});
      state.tombstones['book:' + fp] = Date.now();
    }
    await saveBooksMeta(books);
    if (applied.settingsPatch) {
      const merged = { ...settings, ...applied.settingsPatch };
      await saveSettings(merged);
      if (onSettingsApplied) onSettingsApplied(merged);
    }
    state.orphans = applied.orphans;
    if (applied.playHistoryPatch) {
      playHistory = applied.playHistoryPatch;
      await savePlayHistory(playHistory).catch(() => {});
    }

    const currentSettings = applied.settingsPatch
      ? { ...settings, ...applied.settingsPatch } : settings;
    const current = buildRecords(books, currentSettings, Date.now(), { playHistory });
    const { toPush, tombstones } = diffLocal(
      state.base, current, state.tombstones, Date.now(), state.basePayloads);
    const pushRecords = [...toPush, ...tombstones];
    let seq = pull.seq;
    if (pushRecords.length) {
      const pushed = await api(state, '/sync/push', { method: 'POST', body: { records: pushRecords } });
      seq = Math.max(seq, pushed.seq || 0);
    }
    for (const t of tombstones) state.tombstones[t.id] = t.deleted_at;
    state.base = {};
    state.basePayloads = {};
    for (const r of current) {
      state.base[r.id] = r.updated_at;
      state.basePayloads[r.id] = r.payload;
    }
    state.lastSeq = seq;
    state.lastSyncAt = Date.now();
    state.lastError = '';
    await saveSyncState(state);
    return { pushed: pushRecords.length, pulled: pull.records.length, lastSyncAt: state.lastSyncAt, engine: 'legacy' };
  } catch (e) {
    throw e;
  }
}

/**
 * v1 同步：先重试待同步队列 -> pull（cursor 分页）-> apply -> diff -> push 分批。
 * push 失败（断网/5xx）changes 进 pendingChanges 持久化，下次先重试，不阻塞阅读。
 * rejected: stale 以服务端为准更新基线，不死循环重试。
 */
async function syncNowV1(state, { onSettingsApplied, remoteConfig } = {}) {
  const aiChatSync = !(remoteConfig && remoteConfig.featureFlags &&
    remoteConfig.featureFlags.syncAiChats === false);
  const loadExtras = async () => ({
    vocab: await loadVocab().catch(() => []),
    podcastSubs: (await loadPodcastSubs().catch(() => null)) || [],
    podcastProgress: await loadPodcastProgress().catch(() => ({})),
    stats: await loadStats().catch(() => ({ days: {} })),
    aiChats: await loadAiChats().catch(() => ({})),
    playHistory: await loadPlayHistory().catch(() => ({ entries: [], deleted: {} })),
    aiChatSync,
  });
  // 1) 待同步队列先重试
  if (state.pendingChanges && state.pendingChanges.length) {
    await pushV1(state, state.pendingChanges);
    state.pendingChanges = [];
    await saveSyncState(state);
  }
  // 2) pull 分页拉完
  const remoteChanges = [...(state.v1Orphans || [])];
  let cursor = state.v1Cursor || 0;
  for (let page = 0; page < 20; page++) {
    const pull = await api(state, '/v1/sync/pull?since=' + cursor + '&limit=500');
    remoteChanges.push(...(pull.changes || []));
    cursor = pull.cursor || cursor;
    if (!pull.hasMore) break;
  }
  // 3) apply
  const settings = await loadSettings();
  let books = await listBooks();
  const extras = await loadExtras();
  const localChanges = buildChanges(books, settings, extras, Date.now());
  const localByKey = {};
  for (const c of localChanges) localByKey[changeKey(c)] = c;
  for (const [k, deletedAt] of Object.entries(state.v1Tombstones || {})) {
    if (!localByKey[k]) {
      const sep = k.indexOf(':');
      localByKey[k] = {
        ...(state.v1BasePayloads[k] || {}),
        table: k.slice(0, sep), id: k.slice(sep + 1),
        updated_at: deletedAt, deleted_at: deletedAt,
      };
    }
  }
  const idsByFp = new Map(books.map(b => [b.fingerprint, b.id]));
  const applied = applyChangesToBooks(books, remoteChanges, localByKey, state.v1Base || {}, extras);
  books = applied.books;
  for (const fp of applied.deletedBookFps) {
    const localId = idsByFp.get(fp);
    if (localId) await FileSystem.deleteAsync(BOOK_DIR + localId + '.json', { idempotent: true }).catch(() => {});
    state.v1Tombstones['books:book:' + fp] = Date.now();
  }
  await saveBooksMeta(books);
  const ep = applied.extrasPatch || {};
  if (ep.stats) await saveStats(ep.stats).catch(() => {});
  if (ep.vocab) await saveVocab(ep.vocab).catch(() => {});
  if (ep.podcastSubs) await savePodcastSubs(ep.podcastSubs).catch(() => {});
  if (ep.podcastProgress) await savePodcastProgress(ep.podcastProgress).catch(() => {});
  if (ep.aiChats) await saveAiChats(ep.aiChats).catch(() => {});
  if (ep.playHistory) await savePlayHistory(ep.playHistory).catch(() => {});
  if (applied.settingsPatch) {
    const merged = { ...settings, ...applied.settingsPatch };
    await saveSettings(merged);
    if (onSettingsApplied) onSettingsApplied(merged);
  }
  state.v1Orphans = applied.orphans;
  // 4) diff + push（失败进待同步队列）
  const currentSettings = applied.settingsPatch
    ? { ...settings, ...applied.settingsPatch } : settings;
  const currentExtras = { ...extras, ...ep, aiChatSync };
  const current = buildChanges(books, currentSettings, currentExtras, Date.now());
  const { toPush, tombstones } = diffChanges(
    state.v1Base || {}, current, state.v1Tombstones || {}, Date.now(), state.v1BasePayloads || {});
  const pushList = [...toPush, ...tombstones];
  let rejected = [];
  if (pushList.length) {
    try {
      rejected = await pushV1(state, pushList);
    } catch (e) {
      state.pendingChanges = pushList; // 断网/5xx：持久化待重试，不丢变更
      state.v1Cursor = cursor;
      state.lastError = e.message;
      await saveSyncState(state);
      throw e;
    }
  }
  for (const t of tombstones) state.v1Tombstones[changeKey(t)] = t.deleted_at;
  // 5) 基线更新；stale 被拒的以服务端时间为准（下次 pull 对齐，不重试死循环）
  state.v1Base = {};
  state.v1BasePayloads = {};
  for (const c of current) {
    state.v1Base[changeKey(c)] = c.updated_at;
    state.v1BasePayloads[changeKey(c)] = c;
  }
  for (const r of rejected) {
    const k = r.table + ':' + r.id;
    if (r.reason === 'stale' && r.server_updated_at) state.v1Base[k] = r.server_updated_at;
  }
  state.v1Cursor = cursor;
  state.lastSyncAt = Date.now();
  state.lastError = '';
  await saveSyncState(state);
  return {
    pushed: pushList.length - rejected.length, pulled: remoteChanges.length,
    rejected: rejected.length, pending: (state.pendingChanges || []).length,
    lastSyncAt: state.lastSyncAt, engine: 'v1',
  };
}

/** 分批 push（≤500/批），返回 rejected 数组 */
async function pushV1(state, changes) {
  const rejected = [];
  for (let i = 0; i < changes.length; i += 500) {
    const r = await api(state, '/v1/sync/push', {
      method: 'POST', body: { changes: changes.slice(i, i + 500) },
    });
    rejected.push(...(r.rejected || []));
  }
  return rejected;
}

/** 防抖自动同步：进度变化/切后台时调用，失败静默（状态里留 lastError） */
let debounceTimer = null;
export function scheduleSync(options, delayMs = 15000) {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => { syncNow(options).catch(() => {}); }, delayMs);
}

/** 上传本地书籍正文 JSON 到 R2（fingerprint 作 file_hash 去重），写回 r2FileKey */
async function syncBookFiles(state, options = {}) {
  const books = await listBooks();
  const uploads = planUploads(books, state.fileSyncedFps);
  let uploaded = 0; let deduped = 0; let lastError = '';
  const report = (phase, done, total) => {
    state.fileSyncStatus = { phase, done, total, at: Date.now() };
    if (options.onFileProgress) options.onFileProgress(state.fileSyncStatus);
  };
  for (let i = 0; i < uploads.length; i++) {
    const b = uploads[i];
    report('upload', i, uploads.length);
    try {
      const uri = BOOK_DIR + b.id + '.json';
      const info = await FileSystem.getInfoAsync(uri);
      if (!info.exists) continue;
      const cred = await api(state, '/v1/files/upload-url', {
        method: 'POST',
        body: { file_hash: b.fingerprint, size: info.size || 1, ext: 'json',
                kind: 'book', book_id: 'book:' + b.fingerprint },
      });
      if (cred.deduped) {
        deduped++;
      } else {
        const up = await FileSystem.uploadAsync(
          trimUrl(state.serverUrl) + cred.uploadUrl, uri, {
            httpMethod: 'PUT',
            uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
            headers: { Authorization: 'Bearer ' + state.token,
                       'Content-Type': 'application/json' },
          });
        if (up.status < 200 || up.status >= 300) {
          throw new Error(up.status === 413 ? '云端文件配额不足（8GB）'
            : '上传失败 HTTP ' + up.status);
        }
        uploaded++;
      }
      b.r2FileKey = cred.key;
      b.metaUpdatedAt = Date.now();
      if (!state.fileSyncedFps.includes(b.fingerprint)) state.fileSyncedFps.push(b.fingerprint);
      state.fileRetry = dequeueRetry(state.fileRetry, b.fingerprint, 'upload');
    } catch (e) {
      lastError = /配额/.test(e.message) ? e.message
        : '《' + b.title + '》' + e.message;
      state.fileRetry = enqueueRetry(state.fileRetry,
        { fp: b.fingerprint, action: 'upload', title: b.title, error: e.message });
      if (/配额/.test(e.message)) break; // 配额满不再逐本试
    }
  }
  await saveBooksMeta(books);
  state.fileSyncStatus = lastError
    ? { phase: 'error', error: lastError, retryCount: state.fileRetry.length, at: Date.now() }
    : { phase: 'done', uploaded, deduped, downloaded: 0, at: Date.now() };
  await saveSyncState(state);
  return { uploaded, deduped, error: lastError || undefined };
}

/** 下载云端占位书正文，成功后解除 syncedOnly */
async function downloadMissingBooks(state, options = {}) {
  const books = await listBooks();
  const downloads = planDownloads(books);
  let downloaded = 0; let lastError = '';
  for (let i = 0; i < downloads.length; i++) {
    const b = downloads[i];
    state.fileSyncStatus = { phase: 'download', done: i, total: downloads.length, at: Date.now() };
    if (options.onFileProgress) options.onFileProgress(state.fileSyncStatus);
    try {
      const dirInfo = await FileSystem.getInfoAsync(BOOK_DIR);
      if (!dirInfo.exists) await FileSystem.makeDirectoryAsync(BOOK_DIR, { intermediates: true });
      const dest = BOOK_DIR + b.id + '.json';
      const dl = await FileSystem.downloadAsync(
        trimUrl(state.serverUrl) + '/v1/files/' + b.r2FileKey, dest,
        { headers: { Authorization: 'Bearer ' + state.token } });
      if (dl.status < 200 || dl.status >= 300) throw new Error('下载失败 HTTP ' + dl.status);
      const content = JSON.parse(await FileSystem.readAsStringAsync(dest));
      b.syncedOnly = false;
      b.chapters = (content.chapters || []).length || b.chapters;
      b.chapterParas = (content.chapters || []).map(c => (c.paragraphs || []).length);
      b.totalParas = b.chapterParas.reduce((n, x) => n + x, 0);
      if (!state.fileSyncedFps.includes(b.fingerprint)) state.fileSyncedFps.push(b.fingerprint);
      state.fileRetry = dequeueRetry(state.fileRetry, b.fingerprint, 'download');
      downloaded++;
    } catch (e) {
      lastError = '《' + b.title + '》' + e.message;
      state.fileRetry = enqueueRetry(state.fileRetry,
        { fp: b.fingerprint, action: 'download', title: b.title, error: e.message });
    }
  }
  if (downloads.length) await saveBooksMeta(books);
  const prev = state.fileSyncStatus || {};
  state.fileSyncStatus = lastError
    ? { phase: 'error', error: lastError, retryCount: state.fileRetry.length, at: Date.now() }
    : { phase: 'done', uploaded: prev.uploaded || 0, deduped: prev.deduped || 0,
        downloaded, at: Date.now() };
  await saveSyncState(state);
  return { downloaded, error: lastError || undefined };
}

async function fetchTrashRaw() {
  const state = await loadSyncState();
  if (state.syncEngine === 'v1') {
    const data = await api(state, '/v1/trash');
    return (data.items || []).map(it => ({ ...it, title: it.title || it.word || '' }));
  }
  const data = await api(state, '/trash');
  return data.items || [];
}
export async function fetchTrash() {
  return visibleTrashItems(await fetchTrashRaw());
}
export async function restoreTrash(id, table) {
  const state = await loadSyncState();
  if (state.syncEngine === 'v1') {
    await api(state, '/v1/trash/' + encodeURIComponent(id) + '/restore', {
      method: 'POST', body: table ? { table } : {},
    });
    for (const k of Object.keys(state.v1Tombstones || {})) {
      if (k.endsWith(':' + id)) delete state.v1Tombstones[k];
    }
    state.v1Cursor = 0; // 恢复后全量 pull 确保拉到
    await saveSyncState(state);
    return;
  }
  await api(state, '/trash/restore', { method: 'POST', body: { id } });
  delete state.tombstones[id];
  state.lastSeq = 0; // 恢复记录 seq 已更新，重置游标确保拉到
  await saveSyncState(state);
}
export async function purgeTrash(id, table) {
  const state = await loadSyncState();
  if (state.syncEngine === 'v1') {
    await api(state, '/v1/trash/' + encodeURIComponent(id) + '/purge',
      { method: 'POST', body: table ? { table } : {} });
    return;
  }
  await api(state, '/trash/purge', { method: 'POST', body: { id } });
}
/** 清空回收站（含 progress 等内部墓碑一并彻底删除） */
export async function clearTrash() {
  const items = await fetchTrashRaw();
  for (const it of items) await purgeTrash(it.id, it.table);
  return items.length;
}
