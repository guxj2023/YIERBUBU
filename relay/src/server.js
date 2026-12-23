'use strict';

/**
 * YIERBUBU 陪伴模式的线上中继。
 *
 * 只做一件事：按房间号把一端的帧转发给同房间的其他人。协议见 protocol.js，
 * 桌面端 net.rs 按同一份格式收发。
 *
 * 另外带一个状态页（工作台）：谁连着、最近干了什么，附虚拟用户测试入口。
 * 页面是只读观察者，不进房间、不算在线成员。
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { WebSocketServer } = require('ws');
const { IP2Region } = require('ip2region/node');

const { attach } = require('./hub');
const { broadcastOnline, memberCount, onlineCount, rooms, snapshot } = require('./rooms');
const { attachmentDisposition, manifestSharecode, requestOrigin, rewriteUpdaterManifest, updaterUpstreamName } = require('./updater');
const { createReleaseProbe } = require('./release');
const { loadPassword } = require('./password');
const { createSessions } = require('./sessions');
const {
  ADMIN_COOKIE, ADMIN_HEADER, cookieValue, isAdminRequest, isAdminToken, resolveAdminDigest,
} = require('./auth');
const { buildDownloadFiles } = require('./download');
const { resolvePublicFile } = require('./static');
const { createRankings } = require('./rankings');
const { MAX_NOTE, createNoteStore } = require('./notes');
const { version: packageVersion } = require('../package.json');

const port = Number(process.env.PORT || 3000);
const version = process.env.RELAY_VERSION || packageVersion;
const verifyPassword = loadPassword(process.env.RELAY_ADMIN_PASSWORD_FILE);
const sessions = verifyPassword ? createSessions(verifyPassword) : null;
const ADMIN_DIGEST = resolveAdminDigest(process.env, process.argv.slice(2), !!sessions);
if (!sessions && !ADMIN_DIGEST) {
  console.warn('未配置工作台密码或管理员令牌，工作台、管理接口和 watch 订阅已关闭。');
}
const authorized = req => sessions ? !!sessions.lookup(req) : isAdminRequest(req, ADMIN_DIGEST);
const startedAt = Date.now();
const MAX_FRAME = 8 * 1024;
const HEARTBEAT_MS = 35 * 1000; // 代理链路会悄悄断，靠心跳把死连接清掉

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const loginPage = sessions && fs.readFileSync(path.join(PUBLIC_DIR, 'login.html'));
const passwordWorkbench = sessions && fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8')
  .replace('data-auth="token"', 'data-auth="password"');
// 未授权访问工作台时的空白页：没有可见文字、没有脚本、没有标题。
const EMPTY_PAGE = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title></title></head><body></body></html>';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.exe': 'application/vnd.microsoft.portable-executable',
  '.sig': 'text/plain; charset=utf-8',
  '.gz': 'application/gzip',
  '.dmg': 'application/x-apple-diskimage',
  '.deb': 'application/vnd.debian.binary-package',
};

// 状态页是只读观察者：不进房间、不算在线成员，只在状态变化时收一份快照。
const watchers = new Set();
// 镜像测试的观察口：收房间里的原始帧（测试台的「镜像」虚拟用户从这里拿）。
const frameWatchers = new Set();

// 离线 IP 库，只装 IPv4（内置双栈 48MB，IPv6 用不上）。
let geo = null;
try {
  geo = new IP2Region({ families: [4] });
} catch (error) {
  console.warn('ip2region 不可用，归属地留空:', error.message);
}

/** '中国|湖北省|武汉市|移动' → '湖北武汉 · 移动'。保留字段的都跳过。 */
function regionOf(ip) {
  if (!geo || !ip) return '';
  try {
    const raw = geo.lookup(ip)?.extensions?.raw || {};
    const province = (raw.region_name || '').replace(/省$|市$|自治区$|特别行政区$/, '');
    const city = (raw.city_name || '').replace(/市$/, '');
    const isp = raw.isp || '';
    if (province === 'Reserved' || province === '0') return '';
    const place = province && city && city !== province ? province + city : (province || city);
    return [place, isp].filter(Boolean).join(' · ');
  } catch {
    return '';
  }
}

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) return String(forwarded).split(',')[0].trim();
  const real = req.headers['x-real-ip'];
  if (real) return String(real).trim();
  return req.socket.remoteAddress || '';
}

// 自动更新缓存目录：中继把 GitHub Release 的安装包代理给客户端，并落盘缓存一份。
const UPDATER_DIR = path.resolve(process.env.UPDATER_DIR || path.join(__dirname, '..', 'updater'));
const UPDATER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const UPDATER_GITHUB_REPO = process.env.UPDATER_GITHUB_REPO || 'guxj2023/YIERBUBU';
const releaseProbe = createReleaseProbe({ repo: UPDATER_GITHUB_REPO });
const ADMIN_ROUTES = new Set(['/status', '/rankings', '/notes', '/push-update', '/release']);
// 重启时从本地 JSON 文件恢复备注，跨部署保留取决于数据目录是否持久化。
const notes = createNoteStore();
const rankings = createRankings();
process.once('exit', rankings.flush);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0));
// 下载页的安装包存在性探测（HEAD 回源 GitHub），按版本缓存 60 秒。
const ASSET_PROBE_TTL_MS = 60_000;
const assetProbe = { version: '', at: 0, available: {} };

function updaterFilePath(name) {
  if (!UPDATER_NAME.test(name)) return null;
  const file = path.join(UPDATER_DIR, name);
  return path.dirname(file) === UPDATER_DIR ? file : null;
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function serveUpdaterFile(req, res, file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }
  const headers = {
    'content-type': MIME[path.extname(file)] || 'application/octet-stream',
    'content-length': stat.size,
    'content-disposition': attachmentDisposition(path.basename(file)),
    'cache-control': 'public, max-age=3600',
  };
  if (req.method === 'HEAD') {
    res.writeHead(200, headers);
    res.end();
    return;
  }
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
}

async function fetchGithubUpdater(url, timeoutMs, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { redirect: 'follow', ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 探测每个安装包在最新 Release 里是否存在。
 * GitHub 的 /releases/latest/download/<name> 对不存在的资产会先 302 再回 404，
 * 所以用 HEAD 跟随重定向，看最终状态码：404 视为「这次没出这个包」；
 * 限流 / 超时等异常保留入口（点下载时再报明确错误）。
 */
async function installerAvailability(version, files) {
  if (assetProbe.version === version && Date.now() - assetProbe.at < ASSET_PROBE_TTL_MS) {
    return assetProbe.available;
  }
  const entries = await Promise.all(files.map(async ({ fileName }) => {
    try {
      const upstream = await fetchGithubUpdater(
        `https://github.com/${UPDATER_GITHUB_REPO}/releases/latest/download/${encodeURIComponent(fileName)}`,
        8_000,
        { method: 'HEAD' },
      );
      if (upstream.body && typeof upstream.body.cancel === 'function') upstream.body.cancel().catch(() => {});
      return [fileName, upstream.status !== 404];
    } catch {
      return [fileName, true];
    }
  }));
  assetProbe.version = version;
  assetProbe.at = Date.now();
  assetProbe.available = Object.fromEntries(entries);
  return assetProbe.available;
}

async function proxyUpdaterManifest(req, res) {
  let upstream;
  try {
    upstream = await fetchGithubUpdater(
      `https://github.com/${UPDATER_GITHUB_REPO}/releases/latest/download/latest.json`,
      20_000,
    );
  } catch (error) {
    sendJson(res, 502, { ok: false, error: `github fetch failed: ${error.message}` });
    return;
  }
  if (!upstream.ok) {
    // 仓库还没发过 Release（或还没有 latest.json 附件）时 GitHub 返回 404：
    // 按 Tauri updater 的约定回 204，客户端会得到“暂无更新”而不是检查失败。
    if (upstream.status === 404) {
      res.writeHead(204, { 'cache-control': 'no-store' });
      res.end();
      return;
    }
    res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('upstream error');
    return;
  }
  let manifest;
  try {
    manifest = await upstream.json();
  } catch {
    sendJson(res, 502, { ok: false, error: 'invalid upstream manifest' });
    return;
  }
  const origin = requestOrigin(req);
  // 网关转发时通常不带 sharecode，回退逻辑见 manifestSharecode（否则下载地址被网关 403）。
  const sharecode = manifestSharecode(req);
  rewriteUpdaterManifest(manifest, origin, sharecode);
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(manifest));
}

async function proxyUpdaterFile(req, res, name) {
  let upstream;
  try {
    upstream = await fetchGithubUpdater(
      `https://github.com/${UPDATER_GITHUB_REPO}/releases/latest/download/${encodeURIComponent(name)}`,
      20_000,
    );
  } catch (error) {
    sendJson(res, 502, { ok: false, error: `github fetch failed: ${error.message}` });
    return;
  }
  if (!upstream.ok || !upstream.body) {
    res.writeHead(upstream.status === 404 ? 404 : 502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(upstream.status === 404 ? 'not found' : 'upstream error');
    return;
  }
  const headers = {
    'content-type': upstream.headers.get('content-type') || MIME[path.extname(name)] || 'application/octet-stream',
    'content-disposition': attachmentDisposition(name),
    'cache-control': 'public, max-age=3600',
  };
  const length = upstream.headers.get('content-length');
  if (length) headers['content-length'] = length;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    if (typeof upstream.body.cancel === 'function') upstream.body.cancel().catch(() => {});
    res.end();
    return;
  }
  const stream = Readable.fromWeb(upstream.body);
  const target = updaterFilePath(name);
  let cache = null;
  let tmp = null;
  if (target) {
    try {
      fs.mkdirSync(UPDATER_DIR, { recursive: true });
      tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 10)}.tmp`;
      cache = fs.createWriteStream(tmp);
      cache.on('error', () => {
        cache = null;
        if (tmp) fs.rm(tmp, { force: true }, () => {});
      });
      cache.on('finish', () => {
        if (tmp) fs.rename(tmp, target, () => {});
      });
    } catch {
      cache = null;
    }
  }
  stream.on('error', () => {
    if (cache) cache.destroy();
    if (tmp) fs.rm(tmp, { force: true }, () => {});
    res.destroy();
  });
  if (cache) stream.pipe(cache);
  stream.pipe(res);
}

function pushSnapshot() {
  if (!watchers.size) return;
  const frame = JSON.stringify({ t: 'snapshot', data: snapshot(startedAt, version, notes.all()) });
  for (const socket of watchers) {
    if (socket.readyState === socket.OPEN) socket.send(frame);
  }
}

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (sessions && (url === '/admin/session' || url === '/admin/logout')) {
    sessions.handle(req, res, url === '/admin/logout').catch(() => res.writeHead(500).end());
    return;
  }
  if (ADMIN_ROUTES.has(url) && !authorized(req)) {
    sendJson(res, 401, { ok: false, error: '请登录工作台' });
    return;
  }
  // 工作台的写操作也兼容网关的 GET。密码登录后只接受工作台脚本主动发起的写请求。
  if (sessions && (url === '/push-update' || (url === '/notes'
    && (req.method === 'POST' || new URL(req.url, 'http://relay.local').searchParams.has('id'))))
    && req.headers['x-relay-action'] !== 'write') {
    sendJson(res, 403, { ok: false, error: '请从工作台发起操作' });
    return;
  }
  if (url === '/health') {
    // 平台健康检查要求根路径返回 HTML，所以 / 给页面，/health 给机器读。
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify({
      ok: true,
      version,
      startedAt: new Date(startedAt).toISOString(),
      rooms: rooms.size,
      online: onlineCount(),
      members: memberCount(),
    }));
    return;
  }
  if (url === '/download-info') {
    // 公开下载页的数据：最新版本 + 三端安装包的中继下载地址（走 /updater 缓存代理）。
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('method not allowed');
      return;
    }
    releaseProbe.get().then(async ({ release }) => {
      if (!release) {
        sendJson(res, 404, { ok: false, error: '暂无可下载的版本' });
        return;
      }
      const origin = requestOrigin(req);
      const sharecode = manifestSharecode(req);
      const all = buildDownloadFiles(release.version, { origin, sharecode });
      const available = await installerAvailability(release.version, all);
      sendJson(res, 200, {
        ok: true,
        version: release.version,
        pubDate: release.pubDate || '',
        files: all.filter((file) => available[file.fileName] !== false),
      });
    }).catch((err) => {
      sendJson(res, 502, { ok: false, error: err?.message || 'release probe failed' });
    });
    return;
  }
  if (url === '/notes') {
    // 管理员给成员 id 的备注。GET /notes 读全部；带 id 的 GET（或 POST JSON {id, note}）
    // 写一条 —— 写操作也走 GET 查询参数，和 /push-update 一样避开托管网关对 POST 的限制。
    const reply = (result) => {
      if (!result.ok) {
        sendJson(res, 400, result);
        return;
      }
      if (result.changed) pushSnapshot();
      sendJson(res, 200, { ok: true, id: result.id, note: result.note, changed: result.changed, notes: notes.all(), maxLength: MAX_NOTE });
    };
    if (req.method === 'GET' || req.method === 'HEAD') {
      const query = new URL(req.url || '/', 'http://relay.local').searchParams;
      if (req.method === 'GET' && query.has('id')) {
        reply(notes.set(query.get('id'), query.get('note') ?? ''));
        return;
      }
      sendJson(res, 200, { ok: true, notes: notes.all(), maxLength: MAX_NOTE });
      return;
    }
    if (req.method === 'POST') {
      let raw = '';
      let tooLarge = false;
      req.setEncoding('utf8');
      req.on('data', (chunk) => {
        if (tooLarge) return;
        raw += chunk;
        if (raw.length > 4096) { tooLarge = true; raw = ''; }
      });
      req.on('end', () => {
        if (tooLarge) {
          sendJson(res, 413, { ok: false, error: '请求体过大' });
          return;
        }
        let body;
        try {
          body = JSON.parse(raw || '{}');
        } catch {
          sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' });
          return;
        }
        reply(notes.set(typeof body?.id === 'string' ? body.id : '', typeof body?.note === 'string' ? body.note : ''));
      });
      req.on('error', () => { /* 客户端断开，不用回 */ });
      return;
    }
    res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('method not allowed');
    return;
  }
  if (url === '/rankings') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: '仅支持 GET' });
      return;
    }
    const query = new URL(req.url, 'http://relay.local').searchParams;
    const board = rankings.board(query.get('metric') ?? undefined, query.get('date') ?? undefined);
    if (!board) {
      sendJson(res, 400, { ok: false, error: '请检查日期和排名项目' });
      return;
    }
    const labels = notes.all();
    for (const row of board.rows) row.note = Object.hasOwn(labels, row.id) ? labels[row.id].note : '';
    sendJson(res, 200, { ok: true, ...board });
    return;
  }
  if (url === '/status') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(snapshot(startedAt, version, notes.all())));
    return;
  }
  if (url === '/push-update') {
    // 工作台「推送更新」按钮：向所有在线客户端广播当前最新版本。
    // 和 /status、/release 一样走 GET，避免托管网关对 POST 的限制。
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('method not allowed');
      return;
    }
    releaseProbe.get({ fresh: true }).then(({ release }) => {
      if (!release) {
        sendJson(res, 404, { ok: false, error: '暂无已发布的客户端版本' });
        return;
      }
      const frame = JSON.stringify({
        t: 'update',
        version: release.version,
        minSupportedVersion: release.minSupportedVersion || '',
        notes: release.notes || '',
        pubDate: release.pubDate || '',
      });
      const pushed = broadcastOnline(frame);
      sendJson(res, 200, { ok: true, version: release.version, pushed, online: onlineCount() });
    }).catch((err) => {
      sendJson(res, 502, { ok: false, error: err?.message || 'release probe failed' });
    });
    return;
  }
  if (url === '/release') {
    // 最新客户端发布：给工作台右上角「客户端版本」和脚本确认发版结果用。
    releaseProbe.get().then(({ release, checkedAt, stale, error }) => {
      sendJson(res, 200, {
        ok: true,
        version: release?.version ?? null,
        pubDate: release?.pubDate || null,
        minSupportedVersion: release?.minSupportedVersion || null,
        notes: release?.notes || '',
        platforms: release?.platforms ?? [],
        checkedAt,
        stale,
        ...(error ? { error } : {}),
      });
    }).catch((err) => {
      sendJson(res, 502, { ok: false, error: err?.message || 'release probe failed' });
    });
    return;
  }
  if (url.startsWith('/updater/')) {
    let name;
    try {
      name = decodeURIComponent(url.slice('/updater/'.length));
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('bad request');
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      const upstreamName = updaterUpstreamName(name);
      const target = updaterFilePath(upstreamName);
      if (!target) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      let local = false;
      try {
        local = fs.statSync(target).isFile();
      } catch {
        // 本地没有时回源 GitHub Release
      }
      if (local) {
        serveUpdaterFile(req, res, target);
      } else if (upstreamName === 'latest.json') {
        proxyUpdaterManifest(req, res);
      } else {
        proxyUpdaterFile(req, res, upstreamName);
      }
      return;
    }
    res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('method not allowed');
    return;
  }
  // 静态资源：根路径是管理员工作台，/download 是给朋友看的公开下载页（只有静态壳，
  // 数据走 /download-info，不涉及任何成员信息）。路径先归一化再判断，
  // 必须按归一化后的文件判断入口与边界（/./index.html、/download/../index.html 都要拦住）。
  const { file, inside, isWorkbenchEntry } = resolvePublicFile(PUBLIC_DIR, url);
  // 未登录时不下发工作台内容。未启用密码的旧部署仍保留空白健康检查页。
  if (isWorkbenchEntry) {
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const admin = authorized(req);
    if (sessions || !admin) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store' });
      res.end(admin ? passwordWorkbench : loginPage || EMPTY_PAGE);
      return;
    }
  }
  if (!inside || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ server, maxPayload: MAX_FRAME });

wss.on('connection', (socket, req) => {
  socket.isAlive = true;
  // 平台的反代在前面，真实 IP 要从头部取；直连时退回 socket 地址。
  socket.clientIp = clientIp(req);
  // 管理员令牌：浏览器工作台靠 Cookie（WebSocket 握手带不上自定义头），脚本可以用请求头。
  const adminToken = cookieValue(req.headers.cookie, ADMIN_COOKIE)
    || String(req.headers[ADMIN_HEADER] || '').trim();
  const admin = sessions ? sessions.bindSocket(req, socket) : isAdminToken(adminToken, ADMIN_DIGEST);
  socket.on('pong', () => {
    socket.isAlive = true;
  });
  socket.on('close', () => {
    watchers.delete(socket);
    frameWatchers.delete(socket);
  });
  socket.clientRegion = regionOf(socket.clientIp);
  attach(socket, {
    onChange: pushSnapshot,
    onInputStats: rankings.record,
    readNotes: notes.all,
    onWatch: (s) => watchers.add(s),
    onFrames: (s) => frameWatchers.add(s),
    frameWatchers,
    startedAt,
    version,
    clientIp: socket.clientIp,
    clientRegion: socket.clientRegion,
    admin,
  });
});

setInterval(() => {
  for (const socket of wss.clients) {
    if (socket.isAlive === false) {
      socket.terminate();
      continue;
    }
    socket.isAlive = false;
    socket.ping();
  }
}, HEARTBEAT_MS);

server.listen(port, process.env.RELAY_HOST || '0.0.0.0', () => {
  console.log(`relay listening on ${server.address().port}`);
});
