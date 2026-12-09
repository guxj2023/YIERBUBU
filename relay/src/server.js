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
const { WebSocketServer } = require('ws');
const { IP2Region } = require('ip2region/node');

const { attach } = require('./hub');
const { memberCount, rooms, snapshot } = require('./rooms');

const port = Number(process.env.PORT || 3000);
const startedAt = Date.now();
const MAX_FRAME = 8 * 1024;
const HEARTBEAT_MS = 35 * 1000; // 代理链路会悄悄断，靠心跳把死连接清掉

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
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

function pushSnapshot() {
  if (!watchers.size) return;
  const frame = JSON.stringify({ t: 'snapshot', data: snapshot(startedAt) });
  for (const socket of watchers) {
    if (socket.readyState === socket.OPEN) socket.send(frame);
  }
}

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/health') {
    // 平台健康检查要求根路径返回 HTML，所以 / 给页面，/health 给机器读。
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, members: memberCount() }));
    return;
  }
  if (url === '/status') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(snapshot(startedAt)));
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
