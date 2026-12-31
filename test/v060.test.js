'use strict';
/* v0.6.1 Google Drive 备份：纯逻辑 + 源码级锁定 */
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
ok(appJson.expo.version === '0.6.10', '版本号 0.6.1');
ok(JSON.stringify(appJson).includes(d.GOOGLE_IOS_REDIRECT_SCHEME), 'iOS 回调 scheme 入 app.json');
ok(appJson.expo.extra.googleIosClientId === d.GOOGLE_IOS_CLIENT_ID, 'extra iOS Client ID');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
ok(pkg.version === '0.6.10' && pkg.dependencies['expo-auth-session'] &&
  pkg.dependencies['expo-web-browser'] && pkg.dependencies['expo-crypto'] &&
  pkg.dependencies['expo-network'], '依赖与版本');

console.log('v060 ok (' + n + ' assertions)');

/* ---- 听书/播客历史记录（同版追加） ---- */
const ph = require('../src/core/playHistory');
let h = ph.upsertHistory(null, { type: 'book', bookId: 'b1', fingerprint: 'fp1', title: '书A', chapter: 2, paragraph: 5 }, 1000);
ok(h.entries.length === 1 && h.entries[0].key === 'book:fp1', '历史记录听书');
h = ph.upsertHistory(h, { type: 'podcast', epId: 'e1', epUrl: 'https://x/a.mp3', title: '节目1', subName: '播客X', posSec: 65 }, 2000);
ok(h.entries[0].type === 'podcast' && h.entries.length === 2, '最近在前');
h = ph.upsertHistory(h, { type: 'book', bookId: 'b1', fingerprint: 'fp1', title: '书A', chapter: 3, paragraph: 1 }, 3000);
ok(h.entries.length === 2 && h.entries[0].chapter === 3, '同书覆盖续播位置置顶');
ok(ph.historySubtitle(h.entries[1]).includes('1:05'), '播客副标题位置');
const h2 = ph.removeHistory(h, 'podcast:e1', 4000);
ok(h2.entries.length === 1 && h2.deleted['podcast:e1'] === 4000, '删单条留墓碑');
const merged = ph.mergeHistory(h2, h); // 旧设备还有被删条目
ok(!merged.entries.some(e => e.key === 'podcast:e1'), '墓碑防同步复活');
const replayed = ph.upsertHistory(merged, { type: 'podcast', epId: 'e1', epUrl: 'https://x/a.mp3', title: '节目1', posSec: 10 }, 5000);
ok(replayed.entries.some(e => e.key === 'podcast:e1') && !replayed.deleted['podcast:e1'], '重新播放清墓碑');
const cleared = ph.clearHistory(replayed, 6000);
ok(cleared.entries.length === 0 && Object.keys(cleared.deleted).length >= 2, '清空全部留墓碑');
let many = null;
for (let i = 0; i < 60; i++) many = ph.upsertHistory(many, { type: 'book', bookId: 'b' + i, title: '书' + i }, 10000 + i);
ok(many.entries.length === 50, '上限 50 条');
// 同步记录（旧引擎 playhistory + v1 settings 载荷）
const { buildRecords, applyRemoteToBooks } = require('../src/core/syncCore');
const recs = buildRecords([], { fontSize: 19 }, 7000, { playHistory: replayed });
const phRec = recs.find(r => r.kind === 'playhistory');
ok(!!phRec && phRec.payload.entries.length === 2, '旧引擎历史同步记录');
const applied = applyRemoteToBooks([], [phRec], {}, {});
ok(applied.playHistoryPatch && applied.playHistoryPatch.entries.length === 2, '旧引擎应用历史');
const { buildChanges, applyChangesToBooks } = require('../src/core/syncV1Core');
const changes = buildChanges([], { fontSize: 19 }, { playHistory: replayed }, 7000);
const setChange = changes.find(c => c.table === 'user_settings');
ok(setChange.payload.playHistory.entries.length === 2, 'v1 历史随 settings 载荷');
const appliedV1 = applyChangesToBooks([], [setChange], {}, {}, {});
ok(appliedV1.extrasPatch.playHistory.entries.length === 2 &&
  !('playHistory' in appliedV1.settingsPatch), 'v1 应用历史且不污染 settings');
const listenSrc = fs.readFileSync(path.join(root, 'src/screens/ListenScreen.js'), 'utf8');
ok(/播放历史/.test(listenSrc) && /清空/.test(listenSrc) && /onResumeHistory/.test(listenSrc),
  '听书页历史区（续播/删/清空）');
const appSrc = fs.readFileSync(path.join(root, 'App.js'), 'utf8');
ok(/recordHistory\(\{ type: 'book'/.test(appSrc) && /recordHistory\(\{ type: 'podcast'/.test(appSrc),
  '听书播客都记录历史');
console.log('v060 history ok');

/* ---- 历史详细规格 + 播客稳定排序/缓存 + 主卡去重 ---- */
const pod = require('../src/core/podcast');
const subs2 = [{ id: 's1', name: '乙播客' }, { id: 's2', name: '甲播客' }];
const epsBySub = {
  s1: [{ id: 'a', title: 'A', date: '2026-12-29T08:00:00Z' },
       { id: 'b', title: 'B', date: '2026-12-28T08:00:00Z' },
       { id: 'nodate', title: '无日期' }],
  s2: [{ id: 'c', title: 'C', date: '2026-12-29T08:00:00Z' },
       { id: 'd', title: 'D', date: '2026-12-29T09:00:00Z' }],
};
const latest1 = pod.latestEpisodes(epsBySub, subs2, 0).map(x => x.ep.id).join(',');
const latest2 = pod.latestEpisodes(
  { s2: epsBySub.s2, s1: epsBySub.s1 }, subs2, 0).map(x => x.ep.id).join(',');
ok(latest1 === 'd,a,c,b,nodate', '最新节目发布时间倒序+无日期沉底: ' + latest1);
ok(latest1 === latest2, '输入顺序变化排序不变（稳定防跳回）');
const prog = { a: { posSec: 100, done: false }, d: { posSec: 600, done: true } };
const allEps = pod.latestEpisodes(epsBySub, subs2, 0).map(x => x.ep);
ok(pod.filterEpisodes(allEps, prog, { filter: 'unfinished' })
  .every(e => e.id !== 'd'), '未听完筛选排除已听完');
ok(pod.filterEpisodes(allEps, prog, { filter: 'history', historyIds: new Set(['a', 'd']) })
  .map(e => e.id).join(',') === 'd,a', '播放历史筛选');
const pcSrc = fs.readFileSync(path.join(root, 'src/screens/PodcastCenter.js'), 'utf8');
ok(/loadPodcastEpisodesCache/.test(pcSrc) && /savePodcastEpisodesCache/.test(pcSrc),
  '播客节目本地缓存先上屏');
ok(/'未听完'/.test(pcSrc) && /'播放历史'/.test(pcSrc), '查看全部三筛选');
const listenSrc2 = fs.readFileSync(path.join(root, 'src/screens/ListenScreen.js'), 'utf8');
ok(/showHistory/.test(listenSrc2) && /播放历史/.test(listenSrc2) && />历史</.test(listenSrc2),
  '听书页右上历史入口+独立历史页');
ok((listenSrc2.match(/nowProgressText\(mainBook, speed\)/g) || []).length === 1,
  '继续收听进度文案只出现一次（去重）');
ok(/progressTrack\(listenProgressRatio\(mainBook\)\)/.test(listenSrc2), '主卡保留细进度条');
console.log('v060 history-spec ok');
