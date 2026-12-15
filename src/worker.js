/**
 * 行程管理后端：用户 / 会话 / 行程 + 静态资源
 * 运行在 Cloudflare Workers（Static Assets + D1）
 */
import { TEMPLATE } from './template.js';

const SESSION_DAYS = 30;
const enc = new TextEncoder();

/* ---------------- 基础工具 ---------------- */

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra }
  });

const uid = () => crypto.randomUUID();

const b64 = (bytes) => {
  let s = '';
  const arr = new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
  return btoa(s);
};

const b64url = (bytes) =>
  b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function parseCookies(req) {
  const out = {};
  const raw = req.headers.get('cookie') || '';
  raw.split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i < 0) return;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

const isHttps = (req) => new URL(req.url).protocol === 'https:';

function sessionCookie(token, req, clear = false) {
  const bits = [
    'sid=' + (clear ? '' : token),
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=' + (clear ? 0 : SESSION_DAYS * 86400)
  ];
  if (isHttps(req)) bits.push('Secure');
  return bits.join('; ');
}

/* ---------------- 密码 / 会话 ---------------- */

async function hashPassword(password, saltB64) {
  const salt = Uint8Array.from(atob(saltB64), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
    key,
    256
  );
  return b64(bits);
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function createSession(env, userId) {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  await env.DB.prepare(
    'INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).bind(token, userId, now, now + SESSION_DAYS * 86400000).run();
  return token;
}

async function currentUser(req, env) {
  const token = parseCookies(req).sid;
  if (!token) return null;
  const row = await env.DB.prepare(
    'SELECT s.token, s.expires_at, u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?'
  ).bind(token).first();
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }
  return { id: row.id, email: row.email, name: row.name, token };
}

/* ---------------- 数据形状 ---------------- */

const emptyTrip = (title = '新行程') => ({
  meta: { title, subtitle: '', start: '', end: '', days: 0, nights: 0, distance: '', companions: '', note: '' },
  days: [],
  budget: [],
  checklist: [],
  tips: []
});

const cloneTemplate = (title) => {
  const t = JSON.parse(JSON.stringify(TEMPLATE));
  if (title) t.meta.title = title;
  return t;
};

/* ---------------- 路由 ---------------- */

async function readJson(req) {
  try {
    const data = await req.json();
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  const method = request.method.toUpperCase();

  /* ---- 注册 ---- */
  if (method === 'POST' && path === '/api/auth/register') {
    const body = await readJson(request);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const name = String(body.name || '').trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: '邮箱格式不对' }, 400);
    if (password.length < 6) return json({ error: '密码至少 6 位' }, 400);

    const exists = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
    if (exists) return json({ error: '这个邮箱已经注册过了' }, 409);

    const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
    const hash = await hashPassword(password, salt);
    const id = uid();
    await env.DB.prepare(
      'INSERT INTO users (id, email, name, password_hash, salt, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(id, email, name, hash, salt, Date.now()).run();

    const token = await createSession(env, id);
    return json(
      { user: { id, email, name } },
      201,
      { 'set-cookie': sessionCookie(token, request) }
    );
  }

  /* ---- 登录 ---- */
  if (method === 'POST' && path === '/api/auth/login') {
    const body = await readJson(request);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');

    const row = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
    if (!row) return json({ error: '邮箱或密码不对' }, 401);

    const hash = await hashPassword(password, row.salt);
    if (!safeEqual(hash, row.password_hash)) return json({ error: '邮箱或密码不对' }, 401);

    const token = await createSession(env, row.id);
    return json(
      { user: { id: row.id, email: row.email, name: row.name } },
      200,
      { 'set-cookie': sessionCookie(token, request) }
    );
  }

  /* ---- 登出 ---- */
  if (method === 'POST' && path === '/api/auth/logout') {
    const token = parseCookies(request).sid;
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', request, true) });
  }

  /* ---- 当前用户 ---- */
  if (method === 'GET' && path === '/api/auth/me') {
    const user = await currentUser(request, env);
    if (!user) return json({ error: '未登录' }, 401);
    return json({ user: { id: user.id, email: user.email, name: user.name } });
  }

  /* ---- 以下都需要登录 ---- */
  const user = await currentUser(request, env);
  if (!user) return json({ error: '未登录' }, 401);

  /* ---- 行程列表 ---- */
  if (method === 'GET' && path === '/api/trips') {
    const { results } = await env.DB.prepare(
      'SELECT id, title, subtitle, start_date, end_date, version, created_at, updated_at, length(data) AS size FROM trips WHERE user_id = ? ORDER BY updated_at DESC'
    ).bind(user.id).all();
    return json({ trips: results || [] });
  }

  /* ---- 新建行程 ---- */
  if (method === 'POST' && path === '/api/trips') {
    const body = await readJson(request);
    const title = String(body.title || '').trim() || '新行程';
    const data = body.template === false ? emptyTrip(title) : cloneTemplate(title);
    const id = uid();
    const now = Date.now();
    await env.DB.prepare(
      'INSERT INTO trips (id, user_id, title, subtitle, start_date, end_date, data, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)'
    ).bind(
      id, user.id, title,
      data.meta.subtitle || '', data.meta.start || '', data.meta.end || '',
      JSON.stringify(data), now, now
    ).run();
    return json({ trip: { id, title, version: 1 } }, 201);
  }

  /* ---- 单个行程 ---- */
  const m = path.match(/^\/api\/trips\/([^/]+)$/);
  if (m) {
    const id = m[1];
    const row = await env.DB.prepare('SELECT * FROM trips WHERE id = ? AND user_id = ?').bind(id, user.id).first();
    if (!row) return json({ error: '行程不存在' }, 404);

    if (method === 'GET') {
      return json({
        trip: {
          id: row.id, title: row.title, subtitle: row.subtitle,
          start_date: row.start_date, end_date: row.end_date,
          version: row.version, updated_at: row.updated_at,
          data: JSON.parse(row.data)
        }
      });
    }

    if (method === 'PUT') {
      const body = await readJson(request);
      const data = body.data;
      if (!data || !Array.isArray(data.days)) return json({ error: '数据格式不对' }, 400);

      const expect = Number(body.version || 0);
      if (expect && expect !== row.version) {
        return json({ error: '对方刚改过，请刷新后再保存', version: row.version }, 409);
      }

      const now = Date.now();
      const nextVersion = row.version + 1;
      await env.DB.prepare(
        'UPDATE trips SET data = ?, title = ?, subtitle = ?, start_date = ?, end_date = ?, version = ?, updated_at = ? WHERE id = ? AND user_id = ?'
      ).bind(
        JSON.stringify(data),
        (data.meta && data.meta.title) || row.title,
        (data.meta && data.meta.subtitle) || '',
        (data.meta && data.meta.start) || '',
        (data.meta && data.meta.end) || '',
        nextVersion, now, id, user.id
      ).run();
      return json({ version: nextVersion, updated_at: now });
    }

    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM trips WHERE id = ? AND user_id = ?').bind(id, user.id).run();
      return json({ ok: true });
    }
  }

  return json({ error: '接口不存在' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env);
      } catch (err) {
        return json({ error: '服务器错误：' + (err && err.message ? err.message : 'unknown') }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  }
};
