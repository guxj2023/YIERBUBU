'use strict';

const { randomBytes } = require('node:crypto');
const { cookieValue } = require('./auth');
const { requestOrigin } = require('./updater');

const COOKIE = 'relay_session';
const LIFETIME = 12 * 60 * 60 * 1000;
const MAX_SESSIONS = 12;
const MAX_FAILURES = 6;
const WINDOW = 60_000;
const MAX_LOGIN_BYTES = 2048;

async function readLogin(req) {
  // 兼容旧版工作台和验收脚本。新版只发一次 JSON 请求，不依赖网关转发 Authorization。
  if (req.method === 'GET') {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Basic ') || auth.length > 1024) return { status: 401 };
    const value = Buffer.from(auth.slice(6), 'base64').toString('utf8');
    if (!value.startsWith('admin:') || !value.slice(6)) return { status: 401 };
    return { password: value.slice(6) };
  }
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return { status: 415 };
  }
  if (Number(req.headers['content-length']) > MAX_LOGIN_BYTES) return { status: 413 };
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes <= MAX_LOGIN_BYTES) chunks.push(chunk);
  }
  if (bytes > MAX_LOGIN_BYTES) return { status: 413 };
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return { status: 400 }; }
  if (typeof body?.password !== 'string' || !body.password) return { status: 400 };
  return { password: body.password };
}

function sameSite(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.origin;
  if (!origin) return true; // 同源 GET 和发版验收通常不带 Origin。
  return origin === requestOrigin(req) || origin === 'https://' + req.headers.host
    || (origin === 'http://' + req.headers.host && /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin));
}

function sessionCookie(id) {
  // 网关在中继前终止 TLS。浏览器只通过 HTTPS 或本机回环传送 Secure Cookie。
  return COOKIE + '=' + id + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + (id ? LIFETIME / 1000 : 0);
}

function createSessions(verify) {
  const active = new Map();
  const failures = [];
  let checking = false;

  function revoke(id) {
    const session = active.get(id);
    if (!session) return;
    active.delete(id);
    clearTimeout(session.timer);
    for (const socket of session.sockets) socket.close(4401, 'session expired');
  }

  function lookup(req) {
    if (!sameSite(req)) return;
    const id = cookieValue(req.headers.cookie, COOKIE);
    const session = active.get(id);
    if (session && Date.now() >= session.expires) revoke(id);
    else return session;
  }

  function bindSocket(req, socket) {
    const session = lookup(req);
    if (!session) return false;
    session.sockets.add(socket);
    socket.once('close', () => session.sockets.delete(socket));
    return true;
  }

  async function handle(req, res, logout) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'Authorization, Cookie');
    const finish = status => { res.writeHead(status); res.end(); };
    if (req.method !== 'GET' && (logout || req.method !== 'POST')) return finish(405);
    if (!sameSite(req)) return finish(403);
    const previous = cookieValue(req.headers.cookie, COOKIE);
    if (logout) {
      if (req.headers['x-relay-action'] !== 'logout') return finish(403);
      revoke(previous);
      res.setHeader('Set-Cookie', sessionCookie(''));
      return finish(204);
    }

    const { password, status } = await readLogin(req);
    if (status) return finish(status);

    // 单管理员共用失败计数。串行校验限制 scrypt 内存占用。
    while (failures.length && failures[0] <= Date.now() - WINDOW) failures.shift();
    if (checking || failures.length >= MAX_FAILURES) {
      res.setHeader('Retry-After', checking ? 1 : Math.ceil((failures[0] + WINDOW - Date.now()) / 1000));
      return finish(429);
    }
    checking = true;
    try {
      if (!await verify(password)) {
        failures.push(Date.now());
        // 只有实际校验未通过时才给出这个标记，网关也可能直接返回 401。
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, code: 'password_mismatch' }));
        return;
      }
    } finally {
      checking = false;
    }
    if (res.destroyed) return;
    failures.length = 0;
    revoke(previous);
    if (active.size >= MAX_SESSIONS) revoke(active.keys().next().value);
    const id = randomBytes(32).toString('hex');
    const timer = setTimeout(() => revoke(id), LIFETIME).unref();
    active.set(id, { timer, expires: Date.now() + LIFETIME, sockets: new Set() });
    res.setHeader('Set-Cookie', sessionCookie(id));
    finish(204);
  }

  return { lookup, bindSocket, handle };
}

module.exports = { createSessions };
