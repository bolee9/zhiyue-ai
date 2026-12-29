'use strict';
/* v0.6.0 Google Drive 备份：纯逻辑 + 源码级锁定 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const d = require('../src/core/driveBackup');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };

// Client ID / scope 锁定（仅 appdata，绝不扩大权限）
ok(d.GOOGLE_IOS_CLIENT_ID.endsWith('.apps.googleusercontent.com'), 'ios client id');
ok(d.GOOGLE_WEB_CLIENT_ID.endsWith('.apps.googleusercontent.com'), 'web client id');
ok(d.GOOGLE_IOS_CLIENT_ID !== d.GOOGLE_WEB_CLIENT_ID, 'ios/web 分开');
ok(d.DRIVE_SCOPE === 'https://www.googleapis.com/auth/drive.appdata', 'scope 仅 appdata');
ok(d.GOOGLE_IOS_REDIRECT_SCHEME.startsWith('com.googleusercontent.apps.188772348723-'),
  'ios 回调 scheme 反写');

// 文件名/筛选/排序/保留 5 份
ok(/^zhiyue-backup-\d{8}-\d{6}\.json$/.test(d.backupFileName(new Date(2026, 11, 29, 14, 5, 9))),
  '备份文件名格式');
ok(d.backupFileName(new Date(2026, 11, 29, 14, 5, 9)) === 'zhiyue-backup-20261229-140509.json',
  '备份文件名时间戳');
ok(d.isBackupFile('zhiyue-backup-20261229-140509.json'), '识别备份');
ok(!d.isBackupFile('other.json') && !d.isBackupFile(null), '非备份排除');
const files = Array.from({ length: 8 }, (_, i) => ({
  id: 'f' + i, name: 'zhiyue-backup-2026122' + i + '-120000.json',
  createdTime: '2026-12-2' + i + 'T12:00:00Z', size: '1024',
})).concat([{ id: 'x', name: 'random.json', createdTime: '2026-12-29T00:00:00Z' }]);
ok(d.sortBackups(files).length === 8, '只留知阅备份');
ok(d.sortBackups(files)[0].id === 'f7', '新在前');
ok(d.backupsToPrune(files).map(f => f.id).join(',') === 'f2,f1,f0', '只保留最近 5 份删旧');
ok(d.backupsToPrune(files.slice(0, 5)).length === 0, '5 份内不删');
ok(d.formatBackupTime('2026-12-29T06:05:00Z').startsWith('2026-12-29'), '时间格式化');
ok(d.formatBytes(1536) === '1.5 KB' && d.formatBytes(0) === '0 B', '大小格式化');

// token 过期提前刷新
ok(d.tokenExpired(Date.now() + 30 * 1000), '60 秒内过期视为过期');
ok(!d.tokenExpired(Date.now() + 3600 * 1000), '未过期');
ok(d.tokenExpired(0), '无过期时间视为过期');

// 自动备份决策
const now = Date.now();
ok(!d.autoBackupDecision({ enabled: false, connected: true }).due, '开关关不备份');
ok(!d.autoBackupDecision({ enabled: true, connected: false }).due, '未连接不备份');
ok(!d.autoBackupDecision({ enabled: true, connected: true, wifiOnly: true,
  networkType: 'CELLULAR' }).due, '仅 Wi-Fi 时移动网络不备份');
ok(d.autoBackupDecision({ enabled: true, connected: true, wifiOnly: true,
  networkType: 'WIFI', now }).due, 'Wi-Fi 到期备份');
ok(!d.autoBackupDecision({ enabled: true, connected: true, wifiOnly: false,
  lastAutoAt: now - 3600e3, now }).due, '24h 内不重复');
ok(d.autoBackupDecision({ enabled: true, connected: true, wifiOnly: false,
  lastAutoAt: now - 25 * 3600e3, now }).due, '超 24h 到期');
ok(d.autoBackupDecision({ enabled: true, connected: true, wifiOnly: false, now }).due,
  '从未自动备份到期');

// 错误翻译明确、不回显敏感内容
ok(/回调地址不匹配/.test(d.friendlyDriveError(new Error('redirect_uri_mismatch'))), '回调不匹配');
ok(/已取消/.test(d.friendlyDriveError(new Error('access_denied'))), '取消授权');
ok(/重新连接/.test(d.friendlyDriveError(new Error('invalid_grant'))), '授权失效');
const e401 = new Error('x'); e401.status = 401;
ok(/过期/.test(d.friendlyDriveError(e401)), '401 过期');
const eQuota = new Error('storageQuotaExceeded'); eQuota.status = 403;
ok(/空间不足/.test(d.friendlyDriveError(eQuota)), '空间不足');
const e404 = new Error('x'); e404.status = 404;
ok(/找不到/.test(d.friendlyDriveError(e404)), '404');
ok(/网络/.test(d.friendlyDriveError(new Error('Network request failed'))), '网络错误');

// 源码级锁定：PKCE/SecureStore/appDataFolder/resumable/恢复前本地备份/密钥不进备份
const root = path.join(__dirname, '..');
const drive = fs.readFileSync(path.join(root, 'src/core/drive.js'), 'utf8');
ok(/usePKCE:\s*true/.test(drive), 'PKCE 授权');
ok(/access_type:\s*'offline'/.test(drive), 'offline 拿 refresh token');
ok(/secureSetJson\(DRIVE_SECRETS_KEY/.test(drive), 'refresh token 存 SecureStore');
ok(!/AsyncStorage\.setItem\([^)]*refreshToken/.test(drive), 'token 不进 AsyncStorage');
ok(/parents:\s*\['appDataFolder'\]/.test(drive), '上传到 appDataFolder');
ok(/spaces=appDataFolder/.test(drive), '只列 appDataFolder');
ok(/uploadType=resumable/.test(drive), 'resumable 上传防大文件超限');
ok(/pre-restore-/.test(drive) && /exportBackup\(\)/.test(drive), '恢复前本地自动备份');
ok(/revocationEndpoint|oauth2\.googleapis\.com\/revoke/.test(drive), '断开撤销授权');
ok(!/console\.log/.test(drive), '不打日志防 token 泄露');
const store = fs.readFileSync(path.join(root, 'src/core/store.js'), 'utf8');
ok(/vocab: await loadVocab\(\)/.test(store), '生词本进备份');
ok(/splitSettingsSecrets\(await loadSettings\(\)\)\.plain/.test(store), '备份不含密钥');
ok(/driveAutoBackup: false/.test(store), '自动备份默认关');
ok(/driveAutoWifiOnly: true/.test(store), '仅 Wi-Fi 默认开');
const settings = fs.readFileSync(path.join(root, 'src/screens/SettingsScreen.js'), 'utf8');
ok(/Google Drive 备份/.test(settings) && /立即备份/.test(settings) &&
  /从 Drive 恢复/.test(settings) && /自动备份（每日）/.test(settings), '设置页 Drive 区齐全');
const app = fs.readFileSync(path.join(root, 'App.js'), 'utf8');
ok(/maybeAutoBackup\(settingsRef\.current\)/.test(app), 'App 前台检查自动备份');
const appJson = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
ok(appJson.expo.version === '0.6.0', '版本号 0.6.0');
ok(JSON.stringify(appJson).includes(d.GOOGLE_IOS_REDIRECT_SCHEME), 'iOS 回调 scheme 入 app.json');
ok(appJson.expo.extra.googleIosClientId === d.GOOGLE_IOS_CLIENT_ID, 'extra iOS Client ID');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
ok(pkg.version === '0.6.0' && pkg.dependencies['expo-auth-session'] &&
  pkg.dependencies['expo-web-browser'] && pkg.dependencies['expo-crypto'] &&
  pkg.dependencies['expo-network'], '依赖与版本');

console.log('v060 ok (' + n + ' assertions)');
