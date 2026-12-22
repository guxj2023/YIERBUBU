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
const { manifestSharecode, requestOrigin, rewriteUpdaterManifest, updaterUpstreamName } = require('./updater');
const { createReleaseProbe } = require('./release');
const { version: packageVersion } = require('../package.json');

const port = Number(process.env.PORT || 3000);
const version = process.env.RELAY_VERSION || packageVersion;
const startedAt = Date.now();
const MAX_FRAME = 8 * 1024;
const HEARTBEAT_MS = 35 * 1000; // 代理链路会悄悄断，靠心跳把死连接清掉

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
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

async function fetchGithubUpdater(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { redirect: 'follow', signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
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
  const frame = JSON.stringify({ t: 'snapshot', data: snapshot(startedAt, version) });
  for (const socket of watchers) {
    if (socket.readyState === socket.OPEN) socket.send(frame);
  }
}

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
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
  if (url === '/status') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(snapshot(startedAt, version)));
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
  const file = path.join(PUBLIC_DIR, url === '/' ? 'index.html' : url);
  if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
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
    onWatch: (s) => watchers.add(s),
    onFrames: (s) => frameWatchers.add(s),
    frameWatchers,
    startedAt,
    version,
    clientIp: socket.clientIp,
    clientRegion: socket.clientRegion,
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

server.listen(port, '0.0.0.0', () => {
  console.log(`relay listening on ${port}`);
});
