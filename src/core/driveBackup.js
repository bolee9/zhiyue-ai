'use strict';
/**
 * Google Drive 备份通道纯逻辑（v0.6.0，可单测）。
 * Client ID 非密钥（公开标识），可入仓；refresh token 只存 SecureStore，绝不进备份/日志。
 */
const GOOGLE_IOS_CLIENT_ID =
  '188772348723-km78sl8egt1d75brjd0leg13rihe7omt.apps.googleusercontent.com';
const GOOGLE_WEB_CLIENT_ID =
  '188772348723-4al9j3hep6ufsd7ouqpuleqq2iq4qi78.apps.googleusercontent.com';
/** iOS 原生客户端回调 scheme = Client ID 反写 */
const GOOGLE_IOS_REDIRECT_SCHEME =
  'com.googleusercontent.apps.188772348723-km78sl8egt1d75brjd0leg13rihe7omt';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const BACKUP_PREFIX = 'zhiyue-backup-';
const KEEP_BACKUPS = 5;
const AUTO_BACKUP_INTERVAL_MS = 24 * 3600 * 1000;

function backupFileName(date) {
  const d = date instanceof Date ? date : new Date(date || Date.now());
  const p = n => String(n).padStart(2, '0');
  return BACKUP_PREFIX + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
    '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '.json';
}
function isBackupFile(name) {
  return typeof name === 'string' && name.startsWith(BACKUP_PREFIX) && name.endsWith('.json');
}
/** 按创建时间倒序（新在前），只保留知阅备份文件 */
function sortBackups(files) {
  return (files || []).filter(f => f && isBackupFile(f.name))
    .slice().sort((a, b) =>
      String(b.createdTime || b.name).localeCompare(String(a.createdTime || a.name)));
}
/** 超出保留份数的旧备份（待删除） */
function backupsToPrune(files, keep) {
  return sortBackups(files).slice(keep == null ? KEEP_BACKUPS : keep);
}
function formatBackupTime(iso) {
  if (!iso) return '未知时间';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
    ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function formatBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return v + ' B';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
  return (v / 1024 / 1024).toFixed(1) + ' MB';
}
/** access token 是否已过期（提前 60 秒刷新） */
function tokenExpired(expiresAt, now) {
  return !expiresAt || (now || Date.now()) >= expiresAt - 60000;
}
/**
 * 自动备份是否到期：开关开 + 已连接 + 距上次自动备份 ≥24h
 * + （仅 Wi-Fi 时网络类型必须是 WIFI）。返回 {due, reason}
 */
function autoBackupDecision(opts) {
  const o = opts || {};
  if (!o.enabled) return { due: false, reason: 'off' };
  if (!o.connected) return { due: false, reason: 'not-connected' };
  if (o.wifiOnly && o.networkType !== 'WIFI') return { due: false, reason: 'not-wifi' };
  const now = o.now || Date.now();
  if (o.lastAutoAt && now - o.lastAutoAt < AUTO_BACKUP_INTERVAL_MS) {
    return { due: false, reason: 'not-due' };
  }
  return { due: true, reason: 'due' };
}
/** 把 Google/网络错误翻译成用户能懂的中文（不回显 token 等敏感内容） */
function friendlyDriveError(err) {
  const msg = String((err && err.message) || err || '');
  const status = err && err.status;
  if (/redirect_uri_mismatch/i.test(msg)) {
    return 'Google 授权回调地址不匹配（Android 尚未建原生 OAuth 客户端，见设置说明）';
  }
  if (/access_denied|user_cancel|cancel/i.test(msg)) return '已取消 Google 授权';
  if (/invalid_grant/i.test(msg)) return 'Google 授权已失效，请断开后重新连接';
  if (status === 401 || /unauthenticated|invalid.*token/i.test(msg)) {
    return 'Google 登录已过期，请重新连接 Drive';
  }
  if (status === 403 && /quota|storageQuotaExceeded/i.test(msg)) {
    return 'Google Drive 空间不足，备份未完成';
  }
  if (status === 403) return 'Google 拒绝访问（权限不足或 Drive API 未启用）';
  if (status === 404) return 'Drive 上找不到这份备份，可能已被删除';
  if (status === 429 || status >= 500) return 'Google 服务暂时不可用，请稍后再试';
  if (/network|fetch|timeout|offline/i.test(msg)) return '网络连接失败，请检查网络后重试';
  return msg ? 'Drive 操作失败：' + msg.slice(0, 160) : 'Drive 操作失败，请重试';
}
module.exports = {
  GOOGLE_IOS_CLIENT_ID, GOOGLE_WEB_CLIENT_ID, GOOGLE_IOS_REDIRECT_SCHEME,
  DRIVE_SCOPE, BACKUP_PREFIX, KEEP_BACKUPS, AUTO_BACKUP_INTERVAL_MS,
  backupFileName, isBackupFile, sortBackups, backupsToPrune,
  formatBackupTime, formatBytes, tokenExpired, autoBackupDecision,
  friendlyDriveError,
};
