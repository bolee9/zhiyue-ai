// admin 运维五项单测：限流/日志/历史回滚/备份/健康/用量（mock KV+D1+R2）
// 运行：node test/admin-ops.test.js
import assert from 'node:assert';
import worker, { __test } from '../admin-worker/worker.js';

let passed = 0;
const ok = (cond, name) => { assert(cond, name); passed++; console.log('ok -', name); };

function mockKV() {
  const store = new Map();
  return { store,
    async get(k) { return store.has(k) ? store.get(k) : null; },
    async put(k, v) { store.set(k, v); },
    async delete(k) { store.delete(k); } };
}
function mockR2() {
  const store = new Map();
  return { store,
    async put(k, v) { store.set(k, { body: v, size: new TextEncoder().encode(v).length, uploaded: new Date() }); },
    async head(k) { return store.get(k) || null; },
    async get(k) { const o = store.get(k); return o ? { body: o.body, size: o.size } : null; },
    async delete(k) { store.delete(k); },
    async list({ prefix = '', limit = 1000 } = {}) {
      const objects = [...store.entries()].filter(([k]) => k.startsWith(prefix))
        .slice(0, limit).map(([key, o]) => ({ key, size: o.size, uploaded: o.uploaded }));
      return { objects, truncated: false };
    } };
}
function mockDB() {
  const tables = {
    users: [{ id: 'u1', email: 'a@b.c', password_hash: 'h' }],
    records: [{ id: 'r1' }, { id: 'r2' }],
    source_health: [
      { url: 'https://ok.example/opds', ok: 1, status_code: 200, checked_at: Date.now(), error: null },
      { url: 'https://bad.example/opds', ok: 0, status_code: 503, checked_at: Date.now(), error: 'HTTP 503' },
    ],
    podcast_feed_cache: [
      { feed_url: 'https://feed.example/rss', title: '示例播客', cover_url: '', fetched_at: Date.now(), error: null },
    ],
    podcast_subs: [{ feed_url: 'https://feed.example/rss' }, { feed_url: 'https://new.example/rss' }],
  };
  const rate = new Map(); const oplog = []; const history = [];
  return { async batch(stmts) { for (const s of stmts) await s.run(); },
    prepare(sql) { let args = []; return { bind(...a) { args = a; return this; },
    async all() {
      if (sql.includes('FROM admin_oplog')) return { results: [...oplog].reverse().slice(0, args[0]) };
      if (sql.includes('FROM config_history')) return { results: [...history].reverse().slice(0, args[0]) };
      const m = sql.match(/FROM (\w+)/);
      return { results: tables[m[1]] || [] };
    },
    async first() {
      if (sql.includes('COUNT(*) AS c FROM config_history')) return { c: history.length };
      if (sql.includes('COUNT(*) AS c FROM admin_oplog')) return { c: oplog.length };
      if (sql.includes('admin_rate_limit')) return rate.get(args[0]) || null;
      if (sql.includes('PRAGMA page_count')) return { page_count: 100 };
      if (sql.includes('PRAGMA page_size')) return { page_size: 4096 };
      if (sql.includes('COUNT(*)')) return { users: 1, records: 2, books: 3, notes: 4,
        vocab: 5, ai_chats: 6, podcast_subs: 2, reading_progress: 7,
        reading_stats: 8, files_ready_bytes: 12345, content_bytes: 409600 };
      return null;
    },
    async run() {
      if (sql.includes('INSERT INTO admin_rate_limit')) {
        rate.set(args[0], { fails: args[1], window_start: args[2], locked_until: args[3] });
      } else if (sql.startsWith('DELETE FROM admin_rate_limit')) {
        rate.delete(args[0]);
      } else if (sql.includes('INSERT INTO admin_oplog')) {
        oplog.push({ at: args[0], ip: args[1], action: args[2], summary: args[3] });
      } else if (sql.startsWith('DELETE FROM admin_oplog')) {
        while (oplog.length > args[0]) oplog.shift();
      } else if (sql.includes('INSERT') && sql.includes('config_history')) {
        const i = history.findIndex(h => h.id === args[0]);
        const row = { id: args[0], archived_at: args[1], config_updated_at: args[2],
                      reason: args[3], summary: args[4], config_json: args[5] };
        if (i >= 0) history[i] = row; else history.push(row);
      } else if (sql.startsWith('DELETE FROM config_history')) {
        while (history.length > args[0]) history.shift();
      }
      return { meta: { changes: 1 } };
    } }; } };
}
const env = () => ({ ADMIN_KV: mockKV(), ADMIN_TOKEN: 'test-token', DB: mockDB(), FILES: mockR2() });
const req = (path, { method = 'GET', token = 'test-token', body, ip = '1.2.3.4' } = {}) =>
  new Request('https://admin' + path, { method,
    headers: { Authorization: 'Bearer ' + token, 'CF-Connecting-IP': ip,
               'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined });

// 1. 配置保存归档历史 + 回滚 + 日志
{
  const e = env();
  await e.ADMIN_KV.put('config', JSON.stringify({ version: 1, updatedAt: 't0', hotWords: ['旧'] }));
  let r = await worker.fetch(req('/api/config', { method: 'PUT', body: { hotWords: ['新'] } }), e);
  ok(r.status === 200 && (await r.json()).hotWords[0] === '新', '保存新配置');
  r = await worker.fetch(req('/api/config/history'), e);
  const hist = (await r.json()).history;
  ok(hist.length === 1 && hist[0].summary.includes('热词1') && !hist[0].config, '历史归档旧版且列表不含全文');
  r = await worker.fetch(req('/api/config/rollback', { method: 'POST', body: { id: hist[0].id } }), e);
  ok((await r.json()).hotWords[0] === '旧', '一键回滚到旧版');
  const hist2 = (await (await worker.fetch(req('/api/config/history'), e)).json()).history;
  ok(hist2.length === 2, '回滚前当前版也归档（可再滚回）');
  const log = (await (await worker.fetch(req('/api/oplog'), e)).json()).log;
  ok(log.some(l => l.action === 'config_save') && log.some(l => l.action === 'config_rollback'),
     '操作日志记录保存与回滚');
  r = await worker.fetch(req('/api/config/rollback', { method: 'POST', body: { id: 'nope' } }), e);
  ok(r.status === 404, '回滚不存在版本 404');
}

// 2. 历史上限 20
{
  const e = env();
  for (let i = 0; i < 25; i++) await __test.archiveConfig(e, { hotWords: [String(i)] }, 't');
  ok((await __test.loadHistory(e)).length === 20, '历史保留最近 20 版');
}

// 3. 登录限流：10 次失败锁定，正确令牌也被拒；其他 IP 不受影响
{
  const e = env();
  let last;
  for (let i = 0; i < 10; i++) {
    last = await worker.fetch(req('/api/login', { method: 'POST', token: 'wrong' }), e);
  }
  ok(last.status === 429, '10 次失败后锁定 429');
  const locked = await worker.fetch(req('/api/config'), e);
  ok(locked.status === 429, '锁定期正确令牌同样拒绝');
  const otherIp = await worker.fetch(req('/api/config', { ip: '5.6.7.8' }), e);
  ok(otherIp.status === 200, '其他 IP 不受锁定影响');
  const log = await __test.loadOplog(e);
  ok(log.some(l => l.action === 'auth_lock') && log.some(l => l.action === 'auth_fail'),
     '日志记录失败与锁定');
}

// 4. 备份生成/列表/清理过期/每日跳过
{
  const e = env();
  await e.FILES.put(`backups/${__test.backupDate(-40)}.json`, '{}');
  await e.FILES.put('users/u1/book.epub', 'x'.repeat(100));
  const r = await worker.fetch(req('/api/ops/backups', { method: 'POST' }), e);
  const data = await r.json();
  ok(r.status === 200 && data.key === `backups/${__test.backupDate()}.json` && data.cleaned === 1,
     '手动备份生成并清理 40 天前旧备份');
  const obj = await e.FILES.get(data.key);
  const payload = JSON.parse(obj.body);
  ok(payload.tables.users.count === 1 && payload.tables.records.count === 2 &&
     payload.excluded.includes('tokens'), '备份含关键表且排除会话表');
  const list = (await (await worker.fetch(req('/api/ops/backups'), e)).json()).backups;
  ok(list.length === 1 && list[0].date === __test.backupDate(), '备份列表');
  const dl = await worker.fetch(req(`/api/ops/backups/${__test.backupDate()}`), e);
  ok(dl.status === 200 && (await dl.text()).includes('"version":1'), '备份下载');
  const again = await worker.fetch(new Request('https://admin/internal/daily-backup',
    { method: 'POST', headers: { Authorization: 'Bearer test-token' } }), e);
  ok((await again.json()).skipped === true, '每日备份今日已有则跳过');
  const noauth = await worker.fetch(new Request('https://admin/internal/daily-backup',
    { method: 'POST' }), e);
  ok(noauth.status === 401, '内部备份接口需令牌');
}

// 5. 健康看板：失效标出、未探测合并
{
  const e = env();
  await e.ADMIN_KV.put('config', JSON.stringify({ version: 1,
    sourceRecommendations: [{ name: '新源', url: 'https://unchecked.example/opds' }],
    podcastRecommendations: [{ name: '推荐播客', url: 'https://rec.example/rss' }] }));
  const h = await (await worker.fetch(req('/api/ops/health'), e)).json();
  ok(h.sources.find(s => s.url.includes('bad')).status === 'fail', '失效书源标 fail');
  ok(h.sources.find(s => s.url.includes('unchecked')).status === 'unknown', '后台书源未探测 unknown');
  ok(h.podcasts.find(p => p.feedUrl.includes('feed.example')).status === 'ok', '播客抓取正常 ok');
  ok(h.podcasts.find(p => p.feedUrl.includes('new.example')).status === 'unknown', '已订阅未抓取 unknown');
}

// 6. 用量统计
{
  const e = env();
  await e.FILES.put('users/u1/a.epub', 'x'.repeat(1000));
  await e.FILES.put(`backups/${__test.backupDate()}.json`, 'y'.repeat(500));
  await e.ADMIN_KV.put('config', JSON.stringify({ version: 1, hotWords: ['a'] }));
  const u = await (await worker.fetch(req('/api/ops/usage'), e)).json();
  ok(u.r2.objects === 2 && u.r2.bytes === 1500 && u.r2.breakdown.backups === 500, 'R2 用量与分类');
  ok(u.db.users === 1 && u.db.records === 2 && u.db.sizeBytes === 409600, 'D1 用户/记录/体积');
  ok(u.kvBytes > 0 && u.quotas.length === 3 && u.quotas.every(q => q.warn === false), 'KV 大小与额度预警字段');
}

// 6b. IPv6 /64 归一 + 全局计数锁定
{
  ok(__test.rateKeyOf('2606:54c1:1:14ed::53e:7f') ===
     __test.rateKeyOf('2606:54c1:1:14ed::9999:1'), 'IPv6 同 /64 同计数键');
  ok(__test.rateKeyOf('1.2.3.4') === '1.2.3.4', 'IPv4 原样计数');
  const e = env();
  let last;
  for (let i = 0; i < 30; i++) {
    last = await worker.fetch(req('/api/login',
      { method: 'POST', token: 'wrong', ip: `10.0.0.${i}` }), e);
  }
  ok(last.status === 429, '全局 30 次失败锁定（防分布式爆破）');
}

// 7. 既有接口不破坏
{
  const e = env();
  const pub = await worker.fetch(new Request('https://admin/config.json'), e);
  ok(pub.status === 200 && (await pub.json()).version === 1, '公开 config.json 不变');
  const page = await worker.fetch(new Request('https://admin/admin'), e);
  const html = await page.text();
  ok(page.status === 200 && html.includes('运维看板') && html.includes('保存全部配置'), '后台页含看板与原编辑区');
  const unauth = await worker.fetch(req('/api/ops/usage', { token: 'wrong', ip: '9.9.9.9' }), e);
  ok(unauth.status === 401, '运维接口令牌保护');
}

console.log(`\nadmin-ops: ${passed} passed`);
