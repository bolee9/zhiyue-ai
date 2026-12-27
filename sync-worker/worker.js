/**
 * 知阅 AI — 账号同步服务（Cloudflare Worker + D1）
 *
 * 选 D1 而非 KV：需要按用户隔离 + 按 seq 增量拉取 + 回收站查询，
 * 关系查询天然适合；免费额度 5GB 存储 / 每天 500 万行读，个人使用绰绰有余。
 *
 * 安全：
 *  - 密码 PBKDF2-SHA256（10 万轮）+ 随机盐存储，绝不明文
 *  - 登录令牌为随机 32 字节，库里只存 SHA-256 哈希，30 天过期，可刷新轮换
 *  - 每请求校验令牌且所有查询带 user_id，用户间完全隔离
 *  - 登录失败限流：同一邮箱+IP 10 分钟内失败 10 次锁定
 *  - 全程 HTTPS（workers.dev 自带）
 *
 * 接口：
 *  GET  /health
 *  POST /auth/register {email,password} -> {token,refreshToken,email}
 *  POST /auth/login    {email,password} -> 同上
 *  POST /auth/refresh  {refreshToken}   -> {token,refreshToken}
 *  POST /auth/logout   (Bearer)         -> {ok}
 *  GET  /sync/pull?since=<seq> (Bearer) -> {records, seq}
 *  POST /sync/push {records:[...]} (Bearer) -> {seq, accepted}
 *  GET  /trash (Bearer)                 -> {items}  30 天内删除
 *  POST /trash/restore {id} (Bearer)    -> {ok}
 *  POST /trash/purge   {id} (Bearer)    -> {ok}  彻底删除
 *  PUT/GET /files/<fingerprint> (Bearer) 书籍文件同步（需绑定 R2 为 FILES，
 *                                        未绑定返回 501 说明，本期预留）
 */

const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;
const TRASH_RETENTION_MS = 30 * 24 * 3600 * 1000;
const PBKDF2_ITERATIONS = 100000;
const LOGIN_MAX_FAILS = 10;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;

const enc = new TextEncoder();
const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const fromHex = hex => new Uint8Array(hex.match(/.{2}/g).map(h => parseInt(h, 16)));
const randomHex = bytes => toHex(crypto.getRandomValues(new Uint8Array(bytes)).buffer);

async function sha256Hex(text) {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(saltHex), iterations: PBKDF2_ITERATIONS },
    key, 256);
  return toHex(bits);
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifyPassword(password, saltHex, expectedHex) {
  return timingSafeEqual(await hashPassword(password, saltHex), expectedHex);
}

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json' },
});
const err = (message, status = 400) => json({ error: message }, status);

async function issueTokens(db, userId) {
  const token = randomHex(32);
  const refreshToken = randomHex(32);
  const now = Date.now();
  await db.prepare(
    'INSERT INTO tokens (token_hash, refresh_hash, user_id, expires_at, created_at) VALUES (?,?,?,?,?)'
  ).bind(await sha256Hex(token), await sha256Hex(refreshToken), userId, now + TOKEN_TTL_MS, now).run();
  return { token, refreshToken, expiresAt: now + TOKEN_TTL_MS };
}

async function authUser(db, request) {
  const header = request.headers.get('Authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return null;
  const row = await db.prepare(
    'SELECT user_id, expires_at FROM tokens WHERE token_hash = ?'
  ).bind(await sha256Hex(token)).first();
  if (!row || row.expires_at < Date.now()) return null;
  return row.user_id;
}

const validEmail = e => typeof e === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 254;

async function handleAuth(db, request, action) {
  const body = await request.json().catch(() => ({}));
  if (action === 'refresh') {
    const refreshToken = body.refreshToken || '';
    if (!refreshToken) return err('缺少刷新令牌');
    const row = await db.prepare(
      'SELECT token_hash, user_id, expires_at FROM tokens WHERE refresh_hash = ?'
    ).bind(await sha256Hex(refreshToken)).first();
    if (!row || row.expires_at < Date.now()) return err('登录已过期，请重新登录', 401);
    await db.prepare('DELETE FROM tokens WHERE token_hash = ?').bind(row.token_hash).run();
    return json(await issueTokens(db, row.user_id));
  }

  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!validEmail(email)) return err('邮箱格式不正确');
  if (password.length < 8) return err('密码至少 8 位');

  if (action === 'register') {
    const exists = await db.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
    if (exists) return err('该邮箱已注册，请直接登录', 409);
    const salt = randomHex(16);
    const hash = await hashPassword(password, salt);
    const id = 'user_' + randomHex(12);
    await db.prepare(
      'INSERT INTO users (id, email, password_hash, password_salt, created_at) VALUES (?,?,?,?,?)'
    ).bind(id, email, hash, salt, Date.now()).run();
    return json({ email, ...(await issueTokens(db, id)) });
  }

  // login：限流（邮箱+IP 失败计数）
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const attemptKey = email + '|' + ip;
  const now = Date.now();
  const attempt = await db.prepare(
    'SELECT fails, window_start FROM login_attempts WHERE key = ?'
  ).bind(attemptKey).first();
  if (attempt && now - attempt.window_start < LOGIN_WINDOW_MS && attempt.fails >= LOGIN_MAX_FAILS) {
    return err('登录失败次数过多，请 10 分钟后再试', 429);
  }
  const user = await db.prepare(
    'SELECT id, password_hash, password_salt FROM users WHERE email = ?'
  ).bind(email).first();
  const ok = user && await verifyPassword(password, user.password_salt, user.password_hash);
  if (!ok) {
    if (attempt && now - attempt.window_start < LOGIN_WINDOW_MS) {
      await db.prepare('UPDATE login_attempts SET fails = fails + 1 WHERE key = ?').bind(attemptKey).run();
    } else {
      await db.prepare(
        'INSERT OR REPLACE INTO login_attempts (key, fails, window_start) VALUES (?,?,?)'
      ).bind(attemptKey, 1, now).run();
    }
    return err('邮箱或密码不正确', 401);
  }
  await db.prepare('DELETE FROM login_attempts WHERE key = ?').bind(attemptKey).run();
  return json({ email, ...(await issueTokens(db, user.id)) });
}

async function handlePull(db, userId, url) {
  const since = Math.max(0, parseInt(url.searchParams.get('since') || '0', 10) || 0);
  // 顺手清理过期回收站（30 天）
  await db.prepare(
    'DELETE FROM records WHERE user_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?'
  ).bind(userId, Date.now() - TRASH_RETENTION_MS).run();
  const { results } = await db.prepare(
    'SELECT id, kind, payload, updated_at, deleted_at, seq FROM records WHERE user_id = ? AND seq > ? ORDER BY seq ASC LIMIT 2000'
  ).bind(userId, since).all();
  const records = results.map(r => ({
    id: r.id, kind: r.kind,
    payload: r.payload ? JSON.parse(r.payload) : null,
    updated_at: r.updated_at, deleted_at: r.deleted_at, seq: r.seq,
  }));
  const seq = records.length ? records[records.length - 1].seq : since;
  return json({ records, seq });
}

async function handlePush(db, userId, request) {
  const body = await request.json().catch(() => ({}));
  const records = Array.isArray(body.records) ? body.records.slice(0, 2000) : [];
  let accepted = 0;
  for (const r of records) {
    if (!r || typeof r.id !== 'string' || typeof r.kind !== 'string' ||
        typeof r.updated_at !== 'number') continue;
    // 冲突以最新修改为准：仅当传入版本不旧于库中版本才覆盖（含墓碑防复活）
    const existing = await db.prepare(
      'SELECT updated_at, deleted_at FROM records WHERE user_id = ? AND id = ?'
    ).bind(userId, r.id).first();
    if (existing) {
      const existingTime = existing.deleted_at || existing.updated_at;
      const incomingTime = r.deleted_at || r.updated_at;
      if (incomingTime < existingTime) continue;
    }
    await db.prepare(
      `INSERT INTO records (user_id, id, kind, payload, updated_at, deleted_at, seq)
       VALUES (?,?,?,?,?,?,(SELECT COALESCE(MAX(seq), 0) + 1 FROM records))
       ON CONFLICT(user_id, id) DO UPDATE SET
         kind = excluded.kind, payload = excluded.payload,
         updated_at = excluded.updated_at, deleted_at = excluded.deleted_at,
         seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM records)`
    ).bind(userId, r.id, r.kind,
      r.payload ? JSON.stringify(r.payload) : null,
      r.updated_at, r.deleted_at || null).run();
    accepted++;
  }
  const row = await db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM records WHERE user_id = ?')
    .bind(userId).first();
  return json({ accepted, seq: row.seq });
}

async function handleTrash(db, userId, request, action) {
  if (action === 'list') {
    const { results } = await db.prepare(
      `SELECT id, kind, payload, deleted_at FROM records
       WHERE user_id = ? AND deleted_at IS NOT NULL AND deleted_at >= ?
       ORDER BY deleted_at DESC LIMIT 500`
    ).bind(userId, Date.now() - TRASH_RETENTION_MS).all();
    return json({
      items: results.map(r => ({
        id: r.id, kind: r.kind, deleted_at: r.deleted_at,
        title: r.payload ? (JSON.parse(r.payload).title || JSON.parse(r.payload).excerpt || '') : '',
      })),
    });
  }
  const body = await request.json().catch(() => ({}));
  const id = String(body.id || '');
  if (!id) return err('缺少记录 id');
  if (action === 'restore') {
    // 恢复需要原 payload：墓碑推送时客户端保留 payload 则可恢复；
    // payload 为空的墓碑恢复后由持有数据的设备下次同步补齐
    const now = Date.now();
    const res = await db.prepare(
      `UPDATE records SET deleted_at = NULL, updated_at = ?,
         seq = (SELECT COALESCE(MAX(seq), 0) + 1 FROM records)
       WHERE user_id = ? AND id = ? AND deleted_at IS NOT NULL`
    ).bind(now, userId, id).run();
    return json({ ok: true, changed: res.meta.changes });
  }
  // purge：彻底删除
  const res = await db.prepare(
    'DELETE FROM records WHERE user_id = ? AND id = ? AND deleted_at IS NOT NULL'
  ).bind(userId, id).run();
  return json({ ok: true, changed: res.meta.changes });
}

async function handleFile(env, userId, request, fingerprint) {
  if (!env.FILES) {
    return err('书籍文件同步未启用：需在 Cloudflare 绑定 R2 存储桶为 FILES（本期接口预留）', 501);
  }
  const key = userId + '/' + fingerprint;
  if (request.method === 'PUT') {
    await env.FILES.put(key, request.body);
    return json({ ok: true });
  }
  if (request.method === 'GET') {
    const obj = await env.FILES.get(key);
    if (!obj) return err('文件不存在', 404);
    return new Response(obj.body, { headers: { 'Content-Type': 'application/octet-stream' } });
  }
  if (request.method === 'DELETE') {
    await env.FILES.delete(key);
    return json({ ok: true });
  }
  return err('不支持的方法', 405);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const db = env.DB;
    if (!db) return err('服务未配置 D1 数据库绑定 DB', 500);
    try {
      if (path === '/health') return json({ ok: true, service: 'zhiyue-sync', version: 1 });
      if (request.method === 'POST' && path === '/auth/register') return handleAuth(db, request, 'register');
      if (request.method === 'POST' && path === '/auth/login') return handleAuth(db, request, 'login');
      if (request.method === 'POST' && path === '/auth/refresh') return handleAuth(db, request, 'refresh');

      const userId = await authUser(db, request);
      if (!userId) return err('未登录或登录已过期', 401);

      if (request.method === 'POST' && path === '/auth/logout') {
        const token = (request.headers.get('Authorization') || '').slice(7);
        await db.prepare('DELETE FROM tokens WHERE token_hash = ?').bind(await sha256Hex(token)).run();
        return json({ ok: true });
      }
      if (request.method === 'GET' && path === '/sync/pull') return handlePull(db, userId, url);
      if (request.method === 'POST' && path === '/sync/push') return handlePush(db, userId, request);
      if (request.method === 'GET' && path === '/trash') return handleTrash(db, userId, request, 'list');
      if (request.method === 'POST' && path === '/trash/restore') return handleTrash(db, userId, request, 'restore');
      if (request.method === 'POST' && path === '/trash/purge') return handleTrash(db, userId, request, 'purge');
      if (path.startsWith('/files/')) {
        return handleFile(env, userId, request, decodeURIComponent(path.slice('/files/'.length)));
      }
      return err('接口不存在', 404);
    } catch (e) {
      return err('服务器错误：' + (e && e.message ? e.message : 'unknown'), 500);
    }
  },
};

// 供 node 单测（密码哈希/验证逻辑），Worker 运行时忽略
export const __test = { hashPassword, verifyPassword, sha256Hex, timingSafeEqual, validEmail };
