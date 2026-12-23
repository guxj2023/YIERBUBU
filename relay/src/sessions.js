'use strict';

const { randomBytes } = require('node:crypto');
const { cookieValue } = require('./auth');
const { requestOrigin } = require('./updater');

const COOKIE = 'relay_session';
const LIFETIME = 12 * 60 * 60 * 1000;
const MAX_SESSIONS = 12;
const MAX_FAILURES = 6;
const WINDOW = 60_000;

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
    if (req.method !== 'GET') return finish(405);
    if (!sameSite(req)) return finish(403);
    const previous = cookieValue(req.headers.cookie, COOKIE);
    if (logout) {
      if (req.headers['x-relay-action'] !== 'logout') return finish(403);
      revoke(previous);
      res.setHeader('Set-Cookie', sessionCookie(''));
      return finish(204);
    }

    // WorkBuddy 网关可能限制 POST。只在登录请求的 Authorization 头中接收密码。
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Basic ') || auth.length > 1024) return finish(401);
    const value = Buffer.from(auth.slice(6), 'base64').toString('utf8');
    if (!value.startsWith('admin:') || !value.slice(6)) return finish(401);

    // 单管理员共用失败计数。串行校验限制 scrypt 内存占用。
    while (failures.length && failures[0] <= Date.now() - WINDOW) failures.shift();
    if (checking || failures.length >= MAX_FAILURES) {
      res.setHeader('Retry-After', checking ? 1 : Math.ceil((failures[0] + WINDOW - Date.now()) / 1000));
      return finish(429);
    }
    checking = true;
    try {
      if (!await verify(value.slice(6))) {
        failures.push(Date.now());
        return finish(401);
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
