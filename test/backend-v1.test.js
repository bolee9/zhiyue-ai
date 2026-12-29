'use strict';
/* 后端 v1 单测：node:sqlite 模拟 D1、内存模拟 R2，验证
 * JWT 鉴权 / pull-push 增量 / LWW 与幂等 Upsert / 墓碑与回收站 /
 * 文件去重+Range / RSS 解析 / 验证码未配置 501 / 旧接口仍可用 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };

function makeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, '../sync-worker/schema.sql'), 'utf8'));
  db.exec(fs.readFileSync(path.join(__dirname, '../sync-worker/schema-v1.sql'), 'utf8'));
  return {
    prepare(sql) {
      let params = [];
      const stmt = {
        bind(...p) { params = p.map(v => (v === undefined ? null : v)); return stmt; },
        async first() { return db.prepare(sql).get(...params) || null; },
        async all() { return { results: db.prepare(sql).all(...params) }; },
        async run() {
          const r = db.prepare(sql).run(...params);
          return { meta: { changes: Number(r.changes) } };
        },
      };
      return stmt;
    },
  };
}

function makeR2() {
  const store = new Map();
  return {
    async put(key, body, opts) {
      const buf = Buffer.from(await new Response(body).arrayBuffer());
      store.set(key, { buf, type: opts && opts.httpMetadata && opts.httpMetadata.contentType });
    },
    async head(key) { const o = store.get(key); return o ? { size: o.buf.length } : null; },
    async get(key, opts) {
      const o = store.get(key);
      if (!o) return null;
      let buf = o.buf; let range = null;
      if (opts && opts.range) {
        const start = opts.range.offset || 0;
        const len = opts.range.length || (o.buf.length - start);
        buf = o.buf.subarray(start, start + len);
        range = { offset: start, length: buf.length };
      }
      return { body: buf, size: o.buf.length, range, httpMetadata: { contentType: o.type } };
    },
    async delete(key) { store.delete(key); },
  };
}

(async () => {
  const worker = (await import('../sync-worker/worker.js')).default;
  const env = { DB: makeD1(), FILES: makeR2(), JWT_SECRET: 'test-secret-not-real' };
  const call = async (method, p, { token, body, headers } = {}) => {
    const res = await worker.fetch(new Request('https://test.local' + p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(headers || {}) },
      body: body === undefined ? undefined : (typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body)),
    }), env, { waitUntil() {} });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* 非 JSON */ }
    return { status: res.status, data, text, headers: res.headers };
  };

  // 注册签发 JWT；旧接口令牌也能用
  let r = await call('POST', '/v1/auth/register', { body: { email: 'a@test.local', password: 'password123' } });
  ok(r.status === 200 && r.data.tokenType === 'jwt' && r.data.token.split('.').length === 3, 'v1 注册签发 JWT');
  const tokenA = r.data.token;
  r = await call('POST', '/auth/register', { body: { email: 'b@test.local', password: 'password123' } });
  ok(r.status === 200 && r.data.token, '旧接口注册仍可用');
  const tokenB = r.data.token;

  // 未登录拒绝；验证码未配置 501 明说
  r = await call('GET', '/v1/sync/pull?since=0');
  ok(r.status === 401, '未登录 pull 401');
  r = await call('POST', '/v1/auth/email-code/send', { body: { email: 'a@test.local' } });
  ok(r.status === 501 && /未启用/.test(r.data.error), '验证码未配置返回 501 说明');

  // push：书籍+进度+笔记
  const t0 = Date.now() - 10000;
  r = await call('POST', '/v1/sync/push', {
    token: tokenA,
    body: {
      changes: [
        { table: 'books', id: 'book:fp1', title: '认知觉醒', author: '周岭', format: 'epub', file_hash: 'fp1', updated_at: t0 },
        { table: 'reading_progress', id: 'progress:book:fp1:read', book_id: 'book:fp1', mode: 'read', chapter_index: 3, offset: 12, percent: 20, updated_at: t0 },
        { table: 'notes', id: 'note1', book_id: 'book:fp1', type: 'highlight', chapter_index: 3, quote: '摘录', content: '想法', updated_at: t0 },
        { table: 'reading_stats', id: 'stats:2026-12-29', date: '2026-12-29', read_seconds: 600, listen_seconds: 0, updated_at: t0 },
      ],
    },
  });
  ok(r.status === 200 && r.data.accepted === 4 && r.data.rejected.length === 0, 'push 4 条全接受');
  const cursor1 = r.data.cursor;

  // pull 全量与增量游标
  r = await call('GET', '/v1/sync/pull?since=0', { token: tokenA });
  ok(r.data.changes.length === 4 && r.data.cursor >= cursor1, 'pull since=0 返回 4 条');
  const cursor2 = r.data.cursor;
  r = await call('GET', '/v1/sync/pull?since=' + cursor2, { token: tokenA });
  ok(r.data.changes.length === 0, 'pull 增量游标后无变更');
  // 用户隔离
  r = await call('GET', '/v1/sync/pull?since=0', { token: tokenB });
  ok(r.data.changes.length === 0, 'B 用户看不到 A 的数据（旧令牌调 v1 可用）');

  // LWW：旧进度不覆盖新进度
  r = await call('POST', '/v1/sync/push', {
    token: tokenA,
    body: { changes: [{ table: 'reading_progress', id: 'progress:book:fp1:read', book_id: 'book:fp1', mode: 'read', chapter_index: 1, offset: 0, percent: 5, updated_at: t0 - 5000 }] },
  });
  ok(r.data.accepted === 0 && r.data.rejected[0].reason === 'stale', '旧进度被拒（LWW）');
  r = await call('POST', '/v1/sync/push', {
    token: tokenA,
    body: { changes: [{ table: 'reading_progress', id: 'progress:book:fp1:read', book_id: 'book:fp1', mode: 'read', chapter_index: 5, offset: 2, percent: 35, updated_at: t0 + 5000 }] },
  });
  ok(r.data.accepted === 1, '新进度接受');

  // 幂等 Upsert：同版本重复推送结果一致、不重复建行
  const noteChange = { table: 'notes', id: 'note1', book_id: 'book:fp1', type: 'highlight', chapter_index: 3, quote: '摘录', content: '想法', updated_at: t0 };
  r = await call('POST', '/v1/sync/push', { token: tokenA, body: { changes: [noteChange, noteChange] } });
  ok(r.data.accepted === 2, '重复推送幂等接受');
  r = await call('GET', '/v1/sync/pull?since=0&tables=notes', { token: tokenA });
  ok(r.data.changes.length === 1, '笔记仍只有 1 行');

  // reading_stats 时长取较大值
  r = await call('POST', '/v1/sync/push', {
    token: tokenA,
    body: { changes: [{ table: 'reading_stats', id: 'stats:2026-12-29', date: '2026-12-29', read_seconds: 300, listen_seconds: 900, updated_at: t0 + 6000 }] },
  });
  r = await call('GET', '/v1/sync/pull?since=0&tables=reading_stats', { token: tokenA });
  ok(r.data.changes[0].read_seconds === 600 && r.data.changes[0].listen_seconds === 900, '统计时长取较大值合并');

  // 软删除 -> pull 墓碑 -> 回收站 -> 恢复；旧版本不能复活墓碑
  const tDel = t0 + 20000;
  r = await call('POST', '/v1/sync/push', {
    token: tokenA,
    body: { changes: [{ table: 'books', id: 'book:fp1', title: '认知觉醒', updated_at: tDel, deleted_at: tDel }] },
  });
  ok(r.data.accepted === 1, '软删除接受');
  r = await call('POST', '/v1/sync/push', {
    token: tokenA,
    body: { changes: [{ table: 'books', id: 'book:fp1', title: '认知觉醒', updated_at: t0 }] },
  });
  ok(r.data.accepted === 0, '旧版本不能复活已删书籍');
  r = await call('GET', '/v1/trash', { token: tokenA });
  ok(r.data.items.length === 1 && r.data.items[0].table === 'books' && r.data.items[0].title === '认知觉醒', '回收站列出已删书籍');
  r = await call('POST', '/v1/trash/' + encodeURIComponent('book:fp1') + '/restore', { token: tokenA, body: { table: 'books' } });
  ok(r.status === 200 && r.data.ok, '回收站恢复');
  r = await call('GET', '/v1/trash', { token: tokenA });
  ok(r.data.items.length === 0, '恢复后回收站为空');

  // 文件：upload-url 去重、直传、Range 下载、越权拒绝
  const hash = 'a'.repeat(64);
  r = await call('POST', '/v1/files/upload-url', { token: tokenA, body: { file_hash: hash, size: 11, ext: 'txt', kind: 'book' } });
  ok(r.status === 200 && r.data.deduped === false && r.data.uploadUrl.startsWith('/v1/files/users/'), '获取直传地址');
  const uploadUrl = r.data.uploadUrl;
  r = await call('PUT', uploadUrl, { token: tokenA, body: new TextEncoder().encode('hello world') });
  ok(r.status === 200 && r.data.size === 11, '直传文件');
  r = await call('POST', '/v1/files/upload-url', { token: tokenA, body: { file_hash: hash, size: 11, ext: 'txt' } });
  ok(r.data.deduped === true, '同 hash 去重免上传');
  r = await call('GET', uploadUrl, { token: tokenA, headers: { Range: 'bytes=6-10' } });
  ok(r.status === 206 && r.text === 'world' && /bytes 6-10\/11/.test(r.headers.get('Content-Range')), 'Range 下载 206');
  r = await call('GET', uploadUrl, { token: tokenB });
  ok(r.status === 403, '他人文件越权拒绝');

  // RSS 解析（itunes:image 封面 + enclosure）
  const { __test } = await import('../sync-worker/worker.js');
  const parsed = __test.parseFeedXml(
    '<rss><channel><title>测试播客</title><itunes:image href="https://x/cover.jpg"/>' +
    '<item><title>第一期</title><guid>g1</guid><pubDate>Mon, 28 Dec 2026</pubDate>' +
    '<enclosure url="https://x/1.mp3" type="audio/mpeg"/><itunes:duration>30:00</itunes:duration></item>' +
    '</channel></rss>', 'https://x/feed.xml');
  ok(parsed.title === '测试播客' && parsed.coverUrl === 'https://x/cover.jpg' &&
    parsed.episodes.length === 1 && parsed.episodes[0].audioUrl === 'https://x/1.mp3', 'RSS 解析封面与单集');

  // app/config 空配置兜底（admin 回退在本地 fetch 失败时不报错）
  const envNoNet = { ...env, ADMIN_CONFIG_URL: 'https://invalid.local/config.json' };
  const resCfg = await worker.fetch(new Request('https://test.local/v1/app/config'), envNoNet, { waitUntil() {} });
  const cfg = await resCfg.json();
  ok(resCfg.status === 200 && cfg.source === 'empty', 'app/config 无配置时空兜底');

  console.log('backend-v1.test.js OK (' + n + ' assertions)');
})().catch(e => { console.error(e); process.exit(1); });
