import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as AuthSession from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import * as Network from 'expo-network';
import * as FileSystem from 'expo-file-system';
import { secureGetJson, secureSetJson } from './secureStore';
import { exportBackup, importBackup } from './store';
import {
  GOOGLE_IOS_CLIENT_ID, GOOGLE_WEB_CLIENT_ID, GOOGLE_IOS_REDIRECT_SCHEME,
  DRIVE_SCOPE, backupFileName, sortBackups, backupsToPrune, tokenExpired,
  autoBackupDecision, friendlyDriveError,
} from './driveBackup';

/**
 * Google Drive 备份通道运行时（v0.6.0）。
 * - 授权：expo-auth-session 系统浏览器 + PKCE，scope 仅 drive.appdata
 *   （应用专属隐藏文件夹，看不见也碰不到用户其他文件）。
 * - iOS 用原生客户端（反写 scheme 回调）；Android 尚无原生客户端
 *   （CI 每版 debug 签名 SHA-1 都变，绑了也会失效），暂走 Web 客户端，
 *   Google 若报 redirect_uri_mismatch 会明确提示，待固定签名后补建。
 * - refresh token 只存 SecureStore（Keychain/Keystore），不进备份不打日志。
 * - 上传走 resumable（备份含书籍正文可能超 multipart 的 5MB 上限）。
 */
WebBrowser.maybeCompleteAuthSession();

const DRIVE_SECRETS_KEY = 'zhiyue.secrets.drive.v1';
const DRIVE_META_KEY = 'zhiyue.driveBackup.meta.v1';
const DISCOVERY = {
  authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenEndpoint: 'https://oauth2.googleapis.com/token',
  revocationEndpoint: 'https://oauth2.googleapis.com/revoke',
};

function clientConfig() {
  if (Platform.OS === 'ios') {
    return { clientId: GOOGLE_IOS_CLIENT_ID,
      redirectUri: GOOGLE_IOS_REDIRECT_SCHEME + ':/oauth2redirect' };
  }
  return { clientId: GOOGLE_WEB_CLIENT_ID,
    redirectUri: AuthSession.makeRedirectUri({ scheme: 'zhiyueai', path: 'oauth' }) };
}

export async function loadDriveMeta() {
  try {
    const raw = await AsyncStorage.getItem(DRIVE_META_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) { return {}; }
}
async function saveDriveMeta(patch) {
  const meta = { ...(await loadDriveMeta()), ...patch };
  await AsyncStorage.setItem(DRIVE_META_KEY, JSON.stringify(meta)).catch(() => {});
  return meta;
}
export async function isDriveConnected() {
  const sec = await secureGetJson(DRIVE_SECRETS_KEY);
  return !!(sec && sec.refreshToken);
}

/** 连接 Drive：系统浏览器授权（首次需用户点同意）。返回 meta。 */
export async function connectDrive() {
  const { clientId, redirectUri } = clientConfig();
  const request = new AuthSession.AuthRequest({
    clientId,
    scopes: [DRIVE_SCOPE],
    redirectUri,
    usePKCE: true,
    extraParams: { access_type: 'offline', prompt: 'consent' },
  });
  const result = await request.promptAsync(DISCOVERY);
  if (result.type !== 'success' || !result.params || !result.params.code) {
    const err = (result.params && (result.params.error_description || result.params.error)) ||
      (result.type === 'cancel' || result.type === 'dismiss' ? 'user_cancel' : result.type);
    throw new Error(friendlyDriveError(new Error(String(err))));
  }
  let token;
  try {
    token = await AuthSession.exchangeCodeAsync({
      clientId,
      code: result.params.code,
      redirectUri,
      extraParams: { code_verifier: request.codeVerifier || '' },
    }, DISCOVERY);
  } catch (e) { throw new Error(friendlyDriveError(e)); }
  if (!token.refreshToken) {
    throw new Error('Google 未返回长期授权（refresh token），请断开后重新连接并同意授权');
  }
  const ok = await secureSetJson(DRIVE_SECRETS_KEY, {
    refreshToken: token.refreshToken,
    accessToken: token.accessToken,
    expiresAt: Date.now() + (token.expiresIn || 3600) * 1000,
  });
  if (!ok) throw new Error('本机安全存储不可用，无法保存 Google 授权');
  return saveDriveMeta({ connectedAt: Date.now(), lastError: '' });
}

/** 断开：撤销授权（失败也清本地）+ 清 token 与状态 */
export async function disconnectDrive() {
  const sec = await secureGetJson(DRIVE_SECRETS_KEY);
  if (sec && sec.refreshToken) {
    try {
      await fetch(DISCOVERY.revocationEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'token=' + encodeURIComponent(sec.refreshToken),
      });
    } catch (e) { /* 离线也清本地 */ }
  }
  await secureSetJson(DRIVE_SECRETS_KEY, null);
  await AsyncStorage.removeItem(DRIVE_META_KEY).catch(() => {});
}

async function getAccessToken() {
  const sec = await secureGetJson(DRIVE_SECRETS_KEY);
  if (!sec || !sec.refreshToken) throw new Error('尚未连接 Google Drive，请先连接');
  if (sec.accessToken && !tokenExpired(sec.expiresAt)) return sec.accessToken;
  const { clientId } = clientConfig();
  let token;
  try {
    token = await AuthSession.refreshAsync(
      { clientId, refreshToken: sec.refreshToken }, DISCOVERY);
  } catch (e) { throw new Error(friendlyDriveError(e)); }
  await secureSetJson(DRIVE_SECRETS_KEY, {
    refreshToken: token.refreshToken || sec.refreshToken,
    accessToken: token.accessToken,
    expiresAt: Date.now() + (token.expiresIn || 3600) * 1000,
  });
  return token.accessToken;
}

async function driveFetch(url, options) {
  const accessToken = await getAccessToken();
  let res;
  try {
    res = await fetch(url, {
      ...(options || {}),
      headers: { Authorization: 'Bearer ' + accessToken, ...((options || {}).headers || {}) },
    });
  } catch (e) { throw new Error(friendlyDriveError(e)); }
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 300); } catch (e) { /* ignore */ }
    const err = new Error(detail || ('HTTP ' + res.status));
    err.status = res.status;
    throw new Error(friendlyDriveError(err));
  }
  return res;
}

/** 列出 appDataFolder 里的知阅备份（新在前） */
export async function listDriveBackups() {
  const q = encodeURIComponent("name contains 'zhiyue-backup-' and trashed = false");
  const url = 'https://www.googleapis.com/drive/v3/files?spaces=appDataFolder' +
    '&q=' + q + '&orderBy=createdTime desc&pageSize=50' +
    '&fields=' + encodeURIComponent('files(id,name,size,createdTime)');
  const res = await driveFetch(url);
  const data = await res.json();
  return sortBackups(data.files || []);
}

/** resumable 上传一份备份 JSON，返回文件信息 */
async function uploadBackup(json, name) {
  const accessToken = await getAccessToken();
  let sessionRes;
  try {
    sessionRes = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + accessToken,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': 'application/json',
        },
        body: JSON.stringify({ name, parents: ['appDataFolder'],
          mimeType: 'application/json' }),
      });
  } catch (e) { throw new Error(friendlyDriveError(e)); }
  if (!sessionRes.ok) {
    const err = new Error((await sessionRes.text().catch(() => '')).slice(0, 300));
    err.status = sessionRes.status;
    throw new Error(friendlyDriveError(err));
  }
  const sessionUrl = sessionRes.headers.get('Location');
  if (!sessionUrl) throw new Error('Google 未返回上传会话地址，请重试');
  let putRes;
  try {
    putRes = await fetch(sessionUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: json,
    });
  } catch (e) { throw new Error(friendlyDriveError(e)); }
  if (!putRes.ok) {
    const err = new Error((await putRes.text().catch(() => '')).slice(0, 300));
    err.status = putRes.status;
    throw new Error(friendlyDriveError(err));
  }
  return putRes.json().catch(() => ({}));
}

/** 立即备份：导出（含正文/进度/笔记/生词/设置，密钥不进）→ 上传 → 只留最近 5 份 */
export async function backupToDrive() {
  const json = await exportBackup();
  const name = backupFileName(new Date());
  const file = await uploadBackup(json, name);
  // 清理旧备份（删除失败不影响本次备份成功）
  try {
    const all = await listDriveBackups();
    for (const old of backupsToPrune(all)) {
      await driveFetch('https://www.googleapis.com/drive/v3/files/' + old.id,
        { method: 'DELETE' }).catch(() => {});
    }
  } catch (e) { /* 列表失败下次再清 */ }
  const meta = await saveDriveMeta({
    lastBackupAt: Date.now(), lastBackupName: name, lastError: '',
  });
  return { file, name, bytes: json.length, meta };
}

/**
 * 从 Drive 恢复指定备份：先把当前数据自动备份到本机
 * documentDirectory/backups/（防误覆盖），再下载并覆盖恢复。
 */
export async function restoreFromDrive(file) {
  if (!file || !file.id) throw new Error('未选择要恢复的备份');
  const dir = FileSystem.documentDirectory + 'backups/';
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  const localName = 'pre-restore-' + backupFileName(new Date());
  await FileSystem.writeAsStringAsync(dir + localName, await exportBackup());
  const res = await driveFetch(
    'https://www.googleapis.com/drive/v3/files/' + file.id + '?alt=media');
  const text = await res.text();
  const count = await importBackup(text);
  await saveDriveMeta({ lastRestoreAt: Date.now(), lastError: '' });
  return { count, localBackupName: localName };
}

/** 自动备份检查（App 打开/切前台时调用）：到期才备份，失败只记 meta 不打扰 */
export async function maybeAutoBackup(settings) {
  try {
    const connected = await isDriveConnected();
    const meta = await loadDriveMeta();
    let networkType = '';
    try {
      const state = await Network.getNetworkStateAsync();
      networkType = state && state.type ? String(state.type) : '';
    } catch (e) { /* 拿不到按非 Wi-Fi 处理 */ }
    const decision = autoBackupDecision({
      enabled: !!(settings && settings.driveAutoBackup),
      wifiOnly: !settings || settings.driveAutoWifiOnly !== false,
      connected, networkType,
      lastAutoAt: meta.lastAutoAt, now: Date.now(),
    });
    if (!decision.due) return decision;
    await backupToDrive();
    await saveDriveMeta({ lastAutoAt: Date.now() });
    return { due: true, reason: 'done' };
  } catch (e) {
    await saveDriveMeta({ lastError: friendlyDriveError(e) }).catch(() => {});
    return { due: false, reason: 'error' };
  }
}
