import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system';
import { listBooks, saveBooksMeta, loadSettings, saveSettings } from './store';
import { buildRecords, diffLocal, applyRemoteToBooks } from './syncCore';
import { splitSyncSecrets, mergeSyncSecrets } from './secureSecrets';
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
  const data = await api(state, mode === 'register' ? '/auth/register' : '/auth/login', {
    method: 'POST', body: { email: email.trim(), password },
  });
  // 换账号登录时重置同步基线，避免串号
  if (state.email && state.email !== data.email) {
    state.base = {}; state.basePayloads = {}; state.tombstones = {};
    state.orphans = []; state.lastSeq = 0; state.lastSyncAt = 0;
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
  await saveSyncState(state);
  return state;
}

let syncing = false;
/**
 * 执行一次同步：拉取远端变更并应用 -> 计算本地变更（含删除墓碑）-> 推送。
 * onSettingsApplied(patch) 通知 UI 刷新设置。返回 {pushed, pulled} 或抛错。
 */
export async function syncNow({ onSettingsApplied } = {}) {
  if (syncing) return { skipped: true };
  const state = await loadSyncState();
  if (!state.serverUrl) throw new Error('尚未配置同步服务地址');
  if (!state.token) throw new Error('尚未登录');
  syncing = true;
  try {
    const settings = await loadSettings();
    let books = await listBooks();
    const localRecords = buildRecords(books, settings, Date.now());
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

    const currentSettings = applied.settingsPatch
      ? { ...settings, ...applied.settingsPatch } : settings;
    const current = buildRecords(books, currentSettings, Date.now());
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
    return { pushed: pushRecords.length, pulled: pull.records.length, lastSyncAt: state.lastSyncAt };
  } catch (e) {
    state.lastError = e.message;
    await saveSyncState(state).catch(() => {});
    throw e;
  } finally {
    syncing = false;
  }
}

/** 防抖自动同步：进度变化/切后台时调用，失败静默（状态里留 lastError） */
let debounceTimer = null;
export function scheduleSync(options, delayMs = 15000) {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => { syncNow(options).catch(() => {}); }, delayMs);
}

export async function fetchTrash() {
  const state = await loadSyncState();
  const data = await api(state, '/trash');
  return data.items || [];
}
export async function restoreTrash(id) {
  const state = await loadSyncState();
  await api(state, '/trash/restore', { method: 'POST', body: { id } });
  delete state.tombstones[id];
  state.lastSeq = 0; // 恢复记录 seq 已更新，重置游标确保拉到
  await saveSyncState(state);
}
export async function purgeTrash(id) {
  const state = await loadSyncState();
  await api(state, '/trash/purge', { method: 'POST', body: { id } });
}
