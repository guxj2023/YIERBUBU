// 中继快照的数据源：顶栏计数 + 实时房间/成员快照。
// 渲染归 tester.js —— 房间是容器，里面既有真实成员（只读卡片）也有虚拟用户
// （带按钮的控制卡），两份 DOM 必须长在同一棵树上，所以只有它能画。

import { human, initAdminToken, sharecode, socketUrl } from './shared.js';

const logout = document.getElementById('s-logout');
let signingOut = false;
if (document.documentElement.dataset.auth === 'password') {
  logout.hidden = false;
  logout.addEventListener('click', async () => {
    signingOut = logout.disabled = true;
    try {
      const res = await fetch('/admin/logout?sharecode=' + encodeURIComponent(sharecode()), {
        headers: { 'x-relay-action': 'logout' }, cache: 'no-store', redirect: 'error',
      });
      if (res.status !== 204) throw new Error();
      location.reload();
    } catch {
      signingOut = logout.disabled = false;
      logout.textContent = '退出失败，重试';
    }
  });
} else {
  initAdminToken();
}

const els = {
  rooms: document.getElementById('s-rooms'),
  online: document.getElementById('s-online'),
  uptime: document.getElementById('s-uptime'),
  version: document.getElementById('s-version'),
  release: document.getElementById('s-release'),
  releaseLabel: document.getElementById('s-release-label'),
  pushUpdate: document.getElementById('s-push-update'),
  sub: document.getElementById('sub'),
};

if (sharecode()) els.release.href = '/download?sharecode=' + encodeURIComponent(sharecode());

function pad2(n) {
  return String(n).padStart(2, '0');
}

function localStamp(value, withTime) {
  const d = value ? new Date(value) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  const day = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  return withTime ? `${day} ${pad2(d.getHours())}:${pad2(d.getMinutes())}` : day;
}

function showVersion(data) {
  if (!data.version) return;
  // startedAt 是 ISO 串；显示本地月日时分，完整值挂在 title 上。
  const stamp = localStamp(data.startedAt, true);
  els.version.textContent = '中继 v' + data.version + (stamp ? ' · ' + stamp : '');
  els.version.title = `中继 v${data.version} · 本次启动 ${data.startedAt || '未知'}`;
}

function showRelease(data) {
  const version = data.version;
  if (version) {
    const stamp = localStamp(data.pubDate, false);
    els.releaseLabel.textContent = '客户端 v' + version + (stamp ? ' · ' + stamp : '');
    const details = ['在新标签页打开下载页', `最新客户端 v${version}`];
    if (data.pubDate) details.push(`发布于 ${data.pubDate}`);
    if (data.minSupportedVersion) details.push(`最低支持 v${data.minSupportedVersion}`);
    if (Array.isArray(data.platforms) && data.platforms.length) details.push(`平台 ${data.platforms.join(' / ')}`);
    details.push(`检查于 ${data.checkedAt || '未知'}`);
    if (data.stale) details.push(`本次检查失败，显示缓存：${data.error || '未知错误'}`);
    els.release.title = details.join(' · ');
    els.release.dataset.state = data.stale ? 'stale' : 'ok';
    return;
  }
  els.releaseLabel.textContent = '客户端 未发布';
  els.release.title = `打开下载页 · GitHub 上还没有 Release · 检查于 ${data.checkedAt || '未知'}`;
  els.release.dataset.state = 'empty';
}

function showReleaseError(error) {
  els.releaseLabel.textContent = '客户端 读取失败';
  els.release.title = `打开下载页 · 读取最新客户端版本失败：${error?.message || error || '未知错误'}`;
  els.release.dataset.state = 'error';
}

async function fetchRelease() {
  try {
    const res = await fetch('/release?sharecode=' + encodeURIComponent(sharecode()), { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
    showRelease(data);
  } catch (error) {
    showReleaseError(error);
  }
}

function bindPushUpdate() {
  const button = els.pushUpdate;
  if (!button) return;
  let resetTimer;
  const originalTitle = button.title;
  const restore = (label, title) => {
    window.clearTimeout(resetTimer);
    button.textContent = label;
    button.title = title;
    resetTimer = window.setTimeout(() => {
      button.disabled = false;
      button.textContent = '推送更新';
      button.title = originalTitle;
    }, 3000);
  };
  button.addEventListener('click', async () => {
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = '推送中…';
    try {
      const res = await fetch('/push-update?sharecode=' + encodeURIComponent(sharecode()), {
        cache: 'no-store', headers: { 'x-relay-action': 'write' },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
      restore(`已推送 v${data.version} · ${data.pushed} 台`, `已向 ${data.pushed} 个在线客户端推送 v${data.version}`);
    } catch (error) {
      const message = String(error?.message || error || '推送失败');
      restore('推送失败', message);
      button.title = message;
    }
  });
}

bindPushUpdate();

function setHint(state, text) {
  els.sub.dataset.state = state;
  els.sub.textContent = text;
}

let live = false;
/** 快照里的动作文案表变了（第一次收到、或中继升级）时通知测试台。 */
let onIdleText = null;
let lastIdleText = '';
export function onIdleTextChange(callback) {
  onIdleText = callback;
  // 注册晚于首次 render 的话，lastIdleText 已被填上，回调就永远不再触发。
  lastIdleText = '';
}

/** 每次收到快照就回调一次，交给 tester.js 画房间树。 */
let onSnapshotCb = null;
let lastSnapshot = null;
let lastUpdate = 0;
export function onSnapshot(callback) {
  onSnapshotCb = callback;
  // 注册晚于第一次 render：补一发，否则房间树要等下一个快照才出现。
  if (lastSnapshot) callback(lastSnapshot);
}

export function render(data) {
  lastSnapshot = data;
  lastUpdate = Date.now();
  // 只有文案表真的变了才通知：测试台收到通知会 innerHTML 重建动作按钮，
  // 无条件通知的话跨在重建上的点击不会触发 click。
  const idleTextKey = JSON.stringify(data.idleText ?? null);
  if (idleTextKey !== lastIdleText) {
    lastIdleText = idleTextKey;
    onIdleText?.(data.idleText);
  }
  els.rooms.textContent = data.rooms;
  // 在线 = 所有连着的 app（含没加入房间的）；房间内人数在房间块头上。
  els.online.textContent = data.online ?? data.members;
  els.uptime.textContent = human(data.uptimeMs);
  showVersion(data);
  setHint(live ? 'live' : 'poll', live ? '实时' : '轮询');
  onSnapshotCb?.(data);
}

async function tick() {
  // 尚未返回的旧请求不能把 WebSocket 刚移走的成员重新放回原房间。
  const before = lastSnapshot;
  try {
    const res = await fetch('/status?sharecode=' + encodeURIComponent(sharecode()), { cache: 'no-store' });
    if (res.status === 401) {
      location.reload();
      return;
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (lastSnapshot === before) render(data);
  } catch {
    if (lastSnapshot === before) setHint('error', '读取失败');
  }
}

function watch() {
  const socket = new WebSocket(socketUrl());
  socket.onopen = () => {
    live = true;
    socket.send(JSON.stringify({ t: 'watch' }));
  };
  socket.onmessage = (event) => {
    try {
      const frame = JSON.parse(event.data);
      if (frame.t === 'snapshot') render(frame.data);
      if (frame.t === 'error') {
        live = false;
        socket.close();
        location.reload();
      }
    } catch { /* 忽略坏帧 */ }
  };
  socket.onclose = event => {
    live = false;
    if (signingOut) return;
    if (event.code === 4401) return location.reload();
    setHint('warn', '重连中');
    setTimeout(watch, 3000);
  };
  socket.onerror = () => socket.close();
}

tick();
watch();
void fetchRelease();
// 统一在这里补拉快照，实时消息足够新时跳过轮询。
setInterval(() => { if (!live || Date.now() - lastUpdate >= 3000) tick(); }, 3000);
setInterval(() => void fetchRelease(), 60000);
