/**
 * 行程管理后端：用户 / 会话 / 行程 / 成员共享
 * Cloudflare Workers（Static Assets + D1）
 */
import { TEMPLATE } from './template.js';

const SESSION_DAYS = 30;
const enc = new TextEncoder();
const ROLE = { owner: '归属人', editor: '可编辑', viewer: '只读' };

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra }
  });

const uid = () => crypto.randomUUID();
const now = () => Date.now();

const b64 = (bytes) => {
  const arr = new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
  return btoa(s);
};
const b64url = (bytes) => b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function parseCookies(req) {
  const out = {};
  (req.headers.get('cookie') || '').split(';').forEach((part) => {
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
  await env.DB.prepare(
    'INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).bind(token, userId, now(), now() + SESSION_DAYS * 86400000).run();
  return token;
}

async function currentUser(req, env) {
  const token = parseCookies(req).sid;
  if (!token) return null;
  const row = await env.DB.prepare(
    'SELECT s.expires_at, u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?'
  ).bind(token).first();
  if (!row) return null;
  if (row.expires_at < now()) {
    await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }
  return { id: row.id, email: row.email, name: row.name, token };
}

/* ---------------- 行程 ---------------- */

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

async function readJson(req) {
  try {
    const d = await req.json();
    return d && typeof d === 'object' ? d : {};
  } catch {
    return {};
  }
}

/** 取当前用户对某行程的角色 */
async function roleOf(env, tripId, userId) {
  const row = await env.DB.prepare(
    'SELECT role FROM trip_members WHERE trip_id = ? AND user_id = ?'
  ).bind(tripId, userId).first();
  return row ? row.role : null;
}

async function membersOf(env, tripId) {
  const { results } = await env.DB.prepare(
    'SELECT m.user_id, m.role, m.added_at, u.email, u.name FROM trip_members m JOIN users u ON u.id = m.user_id WHERE m.trip_id = ? ORDER BY CASE m.role WHEN \'owner\' THEN 0 WHEN \'editor\' THEN 1 ELSE 2 END, m.added_at'
  ).bind(tripId).all();
  return results || [];
}

/* ---------------- API ---------------- */

async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  const method = request.method.toUpperCase();

  /* ---- 注册已关闭 ---- */
  if (method === 'POST' && path === '/api/auth/register') {
    return json({ error: '当前不开放注册，请使用管理员分配的账号' }, 403);
  }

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

  if (method === 'POST' && path === '/api/auth/logout') {
    const token = parseCookies(request).sid;
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', request, true) });
  }

  if (method === 'GET' && path === '/api/auth/me') {
    const user = await currentUser(request, env);
    if (!user) return json({ error: '未登录' }, 401);
    return json({ user: { id: user.id, email: user.email, name: user.name } });
  }

  const user = await currentUser(request, env);
  if (!user) return json({ error: '未登录' }, 401);

  /* ---- 地点搜索（高德 Web 服务，服务端代理，key 不进前端） ---- */
  if (method === 'GET' && path === '/api/place/search') {
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) return json({ results: [] });
    if (!env.AMAP_KEY) return json({ error: 'AMAP_KEY 未配置' }, 500);
    const res = await fetch(
      'https://restapi.amap.com/v3/place/text?key=' + encodeURIComponent(env.AMAP_KEY) +
      '&keywords=' + encodeURIComponent(q) + '&offset=8&page=1&extensions=base'
    );
    const data = await res.json().catch(() => ({}));
    const pois = Array.isArray(data.pois) ? data.pois : [];
    const results = pois.map((p) => {
      const loc = String(p.location || '').split(',');
      return {
        name: p.name || '',
        address: [p.pname, p.cityname, p.adname, p.address].filter(Boolean).join(' '),
        lng: Number(loc[0]), lat: Number(loc[1]),
        type: p.type || ''
      };
    }).filter((r) => isFinite(r.lng) && isFinite(r.lat));
    return json({ results, status: data.status, info: data.info });
  }

  /* ---- 地图点选后取附近地名 ---- */
  if (method === 'GET' && path === '/api/place/near') {
    const lng = url.searchParams.get('lng');
    const lat = url.searchParams.get('lat');
    if (!lng || !lat) return json({ name: '' });
    if (!env.AMAP_KEY) return json({ name: '' });
    const res = await fetch(
      'https://restapi.amap.com/v3/place/around?key=' + encodeURIComponent(env.AMAP_KEY) +
      '&location=' + encodeURIComponent(lng + ',' + lat) + '&radius=500&offset=1&page=1&extensions=base'
    );
    const data = await res.json().catch(() => ({}));
    const p = (data.pois || [])[0];
    return json({ name: p ? p.name : '', address: p ? [p.pname, p.cityname, p.adname].filter(Boolean).join(' ') : '' });
  }
  /* ---- 行程列表（我建的 + 分享给我的） ---- */
  if (method === 'GET' && path === '/api/trips') {
    const { results } = await env.DB.prepare(
      `SELECT t.id, t.title, t.subtitle, t.start_date, t.end_date, t.version, t.created_at, t.updated_at,
              length(t.data) AS size, m.role,
              u.email AS owner_email, u.name AS owner_name,
              (SELECT COUNT(*) FROM trip_members x WHERE x.trip_id = t.id) AS members
         FROM trip_members m
         JOIN trips t ON t.id = m.trip_id
         JOIN users u ON u.id = t.user_id
        WHERE m.user_id = ?
     ORDER BY t.updated_at DESC`
    ).bind(user.id).all();
    return json({ trips: results || [] });
  }

  /* ---- 新建行程 ---- */
  if (method === 'POST' && path === '/api/trips') {
    const body = await readJson(request);
    const title = String(body.title || '').trim() || '新行程';
    const data = body.template === false ? emptyTrip(title) : cloneTemplate(title);
    const id = uid();
    const t = now();
    await env.DB.prepare(
      'INSERT INTO trips (id, user_id, title, subtitle, start_date, end_date, data, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)'
    ).bind(
      id, user.id, title,
      data.meta.subtitle || '', data.meta.start || '', data.meta.end || '',
      JSON.stringify(data), t, t
    ).run();
    await env.DB.prepare(
      "INSERT INTO trip_members (trip_id, user_id, role, added_at) VALUES (?, ?, 'owner', ?)"
    ).bind(id, user.id, t).run();
    return json({ trip: { id, title, version: 1, role: 'owner' } }, 201);
  }

  /* ---- 单个行程 ---- */
  const m = path.match(/^\/api\/trips\/([^/]+)$/);
  if (m) {
    const id = m[1];
    const role = await roleOf(env, id, user.id);
    if (!role) return json({ error: '没有权限访问这个行程' }, 403);
    const row = await env.DB.prepare('SELECT * FROM trips WHERE id = ?').bind(id).first();
    if (!row) return json({ error: '行程不存在' }, 404);

    if (method === 'GET') {
      const members = await membersOf(env, id);
      return json({
        trip: {
          id: row.id, title: row.title, subtitle: row.subtitle,
          start_date: row.start_date, end_date: row.end_date,
          version: row.version, updated_at: row.updated_at,
          role, owner_id: row.user_id,
          members: members.map((x) => ({ id: x.user_id, email: x.email, name: x.name, role: x.role })),
          data: JSON.parse(row.data)
        }
      });
    }

    if (method === 'PUT') {
      if (role !== 'owner' && role !== 'editor') return json({ error: '你在这个行程里是只读成员' }, 403);
      const body = await readJson(request);
      const data = body.data;
      if (!data || !Array.isArray(data.days)) return json({ error: '数据格式不对' }, 400);

      const expect = Number(body.version || 0);
      if (expect && expect !== row.version) {
        return json({ error: '对方刚改过，请刷新后再保存', version: row.version }, 409);
      }
      const nextVersion = row.version + 1;
      const t = now();
      await env.DB.prepare(
        'UPDATE trips SET data = ?, title = ?, subtitle = ?, start_date = ?, end_date = ?, version = ?, updated_at = ? WHERE id = ?'
      ).bind(
        JSON.stringify(data),
        (data.meta && data.meta.title) || row.title,
        (data.meta && data.meta.subtitle) || '',
        (data.meta && data.meta.start) || '',
        (data.meta && data.meta.end) || '',
        nextVersion, t, id
      ).run();
      return json({ version: nextVersion, updated_at: t });
    }

    if (method === 'DELETE') {
      if (role !== 'owner') return json({ error: '只有归属人可以删除行程' }, 403);
      await env.DB.prepare('DELETE FROM trip_members WHERE trip_id = ?').bind(id).run();
      await env.DB.prepare('DELETE FROM trips WHERE id = ?').bind(id).run();
      return json({ ok: true });
    }
  }

  /* ---- 成员管理 ---- */
  const mm = path.match(/^\/api\/trips\/([^/]+)\/members(?:\/([^/]+))?$/);
  if (mm) {
    const id = mm[1];
    const targetId = mm[2];
    const myRole = await roleOf(env, id, user.id);
    if (!myRole) return json({ error: '没有权限' }, 403);

    if (method === 'GET' && !targetId) {
      return json({ members: (await membersOf(env, id)).map((x) => ({ id: x.user_id, email: x.email, name: x.name, role: x.role })) });
    }

    if (method === 'POST' && !targetId) {
      if (myRole !== 'owner') return json({ error: '只有归属人可以添加成员' }, 403);
      const body = await readJson(request);
      const email = String(body.email || '').trim().toLowerCase();
      const role = String(body.role || 'editor');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: '邮箱格式不对' }, 400);
      if (!['editor', 'viewer'].includes(role)) return json({ error: '角色只能是可编辑或只读' }, 400);

      let target = await env.DB.prepare('SELECT id, email, name FROM users WHERE email = ?').bind(email).first();
      let created = false;
      if (!target) {
        const password = String(body.password || '');
        if (password.length < 6) return json({ error: '新成员需要设置至少 6 位的初始密码' }, 400);
        const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
        const hash = await hashPassword(password, salt);
        const newId = uid();
        await env.DB.prepare(
          'INSERT INTO users (id, email, name, password_hash, salt, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        ).bind(newId, email, String(body.name || '').trim(), hash, salt, now()).run();
        target = { id: newId, email, name: String(body.name || '').trim() };
        created = true;
      }

      const exists = await roleOf(env, id, target.id);
      if (exists) return json({ error: '这个人已经在行程里了' }, 409);
      await env.DB.prepare('INSERT INTO trip_members (trip_id, user_id, role, added_at) VALUES (?, ?, ?, ?)')
        .bind(id, target.id, role, now()).run();
      return json({ member: { id: target.id, email: target.email, name: target.name, role }, created }, 201);
    }

    if (method === 'PATCH' && targetId) {
      if (myRole !== 'owner') return json({ error: '只有归属人可以调整角色' }, 403);
      const body = await readJson(request);
      const role = String(body.role || '');
      if (!['editor', 'viewer'].includes(role)) return json({ error: '角色只能是可编辑或只读' }, 400);
      const cur = await roleOf(env, id, targetId);
      if (!cur) return json({ error: '这个人不在行程里' }, 404);
      if (cur === 'owner') return json({ error: '不能修改归属人的角色' }, 400);
      await env.DB.prepare('UPDATE trip_members SET role = ? WHERE trip_id = ? AND user_id = ?').bind(role, id, targetId).run();
      return json({ ok: true });
    }

    if (method === 'DELETE' && targetId) {
      const cur = await roleOf(env, id, targetId);
      if (!cur) return json({ error: '这个人不在行程里' }, 404);
      const isSelf = targetId === user.id;
      if (!isSelf && myRole !== 'owner') return json({ error: '只有归属人可以移除成员' }, 403);
      if (cur === 'owner') return json({ error: '归属人不能退出，请先转移归属权或删除行程' }, 400);
      await env.DB.prepare('DELETE FROM trip_members WHERE trip_id = ? AND user_id = ?').bind(id, targetId).run();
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

