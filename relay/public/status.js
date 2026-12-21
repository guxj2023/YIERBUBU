// 中继快照的数据源：顶栏计数 + 每 200ms 推一次的房间/成员快照。
// 渲染归 tester.js —— 房间是容器，里面既有真实成员（只读卡片）也有虚拟用户
// （带按钮的控制卡），两份 DOM 必须长在同一棵树上，所以只有它能画。

import { human, sharecode, socketUrl } from './shared.js';

const els = {
  rooms: document.getElementById('s-rooms'),
  online: document.getElementById('s-online'),
  uptime: document.getElementById('s-uptime'),
  sub: document.getElementById('sub'),
};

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
export function onSnapshot(callback) {
  onSnapshotCb = callback;
  // 注册晚于第一次 render：补一发，否则房间树要等下一个快照才出现。
  if (lastSnapshot) callback(lastSnapshot);
}

export function render(data) {
  lastSnapshot = data;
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
  els.sub.textContent = live ? '实时' : '轮询';
  onSnapshotCb?.(data);
}

async function tick() {
  try {
    const res = await fetch('/status?sharecode=' + encodeURIComponent(sharecode()), { cache: 'no-store' });
    render(await res.json());
  } catch {
    els.sub.textContent = '读取失败';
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
    } catch { /* 忽略坏帧 */ }
  };
  socket.onclose = () => {
    live = false;
    els.sub.textContent = '重连中';
    setTimeout(watch, 3000);
  };
  socket.onerror = () => socket.close();
}

tick();
watch();
setInterval(() => { if (!live) tick(); }, 3000);
