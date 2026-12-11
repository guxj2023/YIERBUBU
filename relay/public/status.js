// 状态页：房间里的人、各自最近的操作、右侧事件流。
// 优先走 WebSocket 实时推送，断线时退回 3 秒一次的轮询。

import { clock, escapeHtml, human, sharecode, socketUrl } from './shared.js';

const els = {
  rooms: document.getElementById('s-rooms'),
  online: document.getElementById('s-online'),
  uptime: document.getElementById('s-uptime'),
  sub: document.getElementById('sub'),
  list: document.getElementById('rooms'),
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

/** 点左侧房间名 → 选中它（建区块或跳过去）。 */
let onRoomSelect = null;
export function onRoomSelectChange(callback) {
  onRoomSelect = callback;
}

/** 当前选中的房间。再点一次取消。 */
let selectedRoom = null;
export function setSelectedRoom(name) {
  selectedRoom = name ?? null;
  // 状态推送会整体重建 innerHTML，选中态得跟着走。
  els.list.querySelectorAll('.room-title').forEach((title) => {
    title.classList.toggle('selected', title.dataset.room === selectedRoom);
  });
}

/** 事件类别在流水里的标签。 */
const KIND_TEXT = { op: '键鼠', anim: '动作', touch: '手势', state: '状态' };

els.list.addEventListener('click', (event) => {
  const title = event.target.closest('.room-title');
  const name = title?.dataset.room;
  if (!name) return;
  // 再点同一个房间 = 取消选中；点别的房间 = 切换。
  const selected = selectedRoom !== name;
  setSelectedRoom(selected ? name : null);
  onRoomSelect?.(name, selected);
});

export function render(data) {
  // 只有文案表真的变了才通知：测试台收到通知会 innerHTML 重建动作按钮，
  // 无条件通知的话跨在重建上的点击不会触发 click。
  const idleTextKey = JSON.stringify(data.idleText ?? null);
  if (idleTextKey !== lastIdleText) {
    lastIdleText = idleTextKey;
    onIdleText?.(data.idleText);
  }
  els.rooms.textContent = data.rooms;
  els.online.textContent = data.members;
  els.uptime.textContent = human(data.uptimeMs);
  els.sub.textContent = live ? '实时' : '轮询';

  els.list.innerHTML = data.detail.length
    ? data.detail.map((room) => '<section class="room"><h2 class="room-title' + (room.room === selectedRoom ? ' selected' : '') + '" data-room="' + escapeHtml(room.room) + '">房间 <span class="name">' + escapeHtml(room.room) + '</span></h2>' + (room.members.length
        ? '<div class="members">' + room.members.map((m) => renderMember(m, data)).join('') + '</div>'
        : '<div class="empty">房间里暂时没有人</div>') + '</section>').join('')
    : '<div class="empty">还没有人连上来</div>';

}

function renderMember(m, data) {
  const who = m.character === '布布' ? '布' : '一';
  const avatarClass = m.character === '布布' ? 'bot-avatar bubu' : 'bot-avatar';
  // 鼠标移动是高频事件（20 条/秒），把流水刷成一片。折叠成一条汇总，
  // 只在最近一次移动里显示；真正想看轨迹就去虚拟用户的操作按钮那边。
  const all = m.events || [];
  const moveCount = all.filter((e) => e.kind === 'op' && e.text.startsWith('移动鼠标'))
    .reduce((n, e) => n + (e.count || 1), 0);
  const shown = all.filter((e) => !(e.kind === 'op' && e.text.startsWith('移动鼠标')));
  if (moveCount > 0) {
    const lastMove = [...all].reverse().find((e) => e.kind === 'op' && e.text.startsWith('移动鼠标'));
    if (lastMove) shown.push({ ...lastMove, count: moveCount });
  }
  const events = shown.length
    ? shown.map((e) => '<div><span class="at">' + clock(e.at) + '</span>' +
        '<span class="ev-kind ev-' + escapeHtml(e.kind) + '">' + (KIND_TEXT[e.kind] || e.kind) + '</span>' +
        escapeHtml(e.text) +
        (e.count > 1 ? ' <span class="count">×' + e.count + '</span>' : '') + '</div>').join('')
    : '<div class="empty">还没有事件</div>';
  const idle = m.idle
    ? '<div class="member-now">' + escapeHtml((data.idleText || {})[m.idle.kind] || m.idle.kind) + '</div>'
    : '';
  const layout = m.keyboardLayout ? m.keyboardLayout + '键 · ' : '';
  const ip = m.ip
    ? '<span class="ip">' + escapeHtml(m.region ? m.region + ' ' + m.ip : m.ip) + '</span>'
    : '';
  return '<div class="member">' +
    '<span class="' + avatarClass + '">' + who + '</span>' +
    '<div class="member-name"><span class="status-dot"></span>' + escapeHtml(m.nickname) + '</div>' +
    '<div class="member-meta">' + layout + human(m.connectedMs) + ip + '</div>' +
    idle +
    '<div class="member-ops">' + events + '</div>' +
    '</div>';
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
