// 测试入口：模拟虚拟用户向中继发帧，桌宠端会把它当成真人。
// 每个虚拟用户一条独立 WebSocket，走和真实客户端完全一样的帧：
// hello → state → op / anim。

import { LAYOUT_KEYS, escapeHtml, sharecode, trackComposition } from './shared.js';
import { createMirrorBot } from './mirror.js';
import { createPeer, testerPanels } from './peerCard.js';
import { onSnapshot } from './status.js';
import { syncMemberCards } from './memberCard.js';

// 文案和实际发出的 op 分开写：真实客户端发的是「按下左键」这类带「按下」的写法。
const MOUSE_OPS = [
  ['左键', '按下左键'], ['右键', '按下右键'], ['中键', '按下中键'],
  ['滚轮', '滚轮'], ['移动', '移动鼠标 +6,-2'],
];
// 按下类 op 配对的松开帧（滚轮 / 移动没有）；虚拟用户按住一小段后松开。
const PRESS_HOLD_MS = 140;
function releaseOpOf(op) {
  if (op.startsWith('按 ')) return '松开 ' + op.slice(2);
  if (op.startsWith('按下')) return '松开' + op.slice(2);
  return '';
}
// 揉头 / 捏脸：真实客户端按下时发一串 touch 帧，这里照抄一段。
// target=self 是"我摸我自己的宠物"（对方在他的对方窗口里看到），
// target=peer 是"我摸他的宠物"（他本人在自己的主窗里感觉到）。
const GESTURES = [
  ['揉头', 'rub', 'self'], ['捏脸', 'pinch', 'self'],
  ['揉他的头', 'rub', 'peer'], ['捏他的脸', 'pinch', 'peer'],
];

// 从当前快照中找本房间的真人。没有指定目标时沿用广播手势。
function gestureFrames(kind, target, room) {
  const to = target === 'peer' && room ? [...room.people.keys()].find(id => typeof id === 'string') : undefined;
  return [
    { t: 'touch', target, kind, x: 0, y: 0, on: true, to },
    { t: 'touch', target, kind, x: 16, y: 2, on: true, to },
    { t: 'touch', target, kind, x: -16, y: -2, on: true, to },
    { t: 'touch', target, kind, x: 8, y: 0, on: true, to },
    { t: 'touch', target, kind, x: 0, y: 0, on: false, to },
  ];
}
const KEY_OPS = [
  ['A', '按 KeyA'], ['S', '按 KeyS'], ['空格', '按 Space'],
  ['回车', '按 Enter'], ['F', '按 KeyF'], ['J', '按 KeyJ'],
];
const CHARACTER_ONLY = new Map([['makeup', '一二'], ['nosePick', '布布']]);
const WALK_INTERVAL_MS = 260;
const GESTURE_INTERVAL_MS = 90;
// 客户端只登记短动作。持续动作由测试员定时结束，演示时长不发给客户端。
const PERSISTENT_ACTIONS = [
  { kind: 'fishing', label: '摸鱼', holdMs: 6000 },
  { kind: 'phone', label: '玩手机', holdMs: 2300 },
  { kind: 'cellExperiment', label: '做实验', holdMs: 18000 },
  { kind: 'sleep', label: '睡觉', holdMs: 3250 },
];

const WALKS = {
  keys: (layout) => (LAYOUT_KEYS[layout] || []).map((code) => ({ t: 'op', op: '按 ' + code })),
  mouse: () => MOUSE_OPS.map(([, op]) => ({ t: 'op', op })),
  gestures: () => GESTURES.flatMap(([, kind, target]) => gestureFrames(kind, target)),
};

let botSeq = 0;
const rooms = new Map();
// 手动关闭只隐藏本页这一轮有人在线的房间，清空再加入时重新显示。
const hiddenRooms = new Set();

const T = {
  add: document.getElementById('t-add'),
  bots: document.getElementById('s-bots'),
  rooms: document.getElementById('t-rooms'),
  pop: document.getElementById('add-pop'),
  roomList: document.getElementById('room-list'),
  newName: document.getElementById('room-new-name'),
  newOk: document.getElementById('room-new-ok'),
};

function addBot(room, kind) {
  const peer = kind === 'bot'
    ? createBot(room)
    : createMirrorBot({ list: room.listEl, room: room.name, seq: ++botSeq });
  room.bots.set(peer.id, peer);
  const onToggle = peer.onToggle;
  peer.onToggle = (on) => {
    onToggle(on);
    updateRoom(room);
  };
  peer.onRemove = () => {
    room.bots.delete(peer.id);
    updateRoom(room);
    refreshGlobal();
  };
  updateRoom(room);
  refreshGlobal();
}

function refreshGlobal() {
  let count = 0;
  for (const room of rooms.values()) count += room.bots.size + room.remoteBots.size;
  T.bots.textContent = count;
}

function updateRoom(room) {
  if (rooms.get(room.name) !== room) return;
  const people = room.people.size;
  const cards = room.bots.size + room.remoteBots.size;
  if (people || cards) room.pending = false;
  else if (!room.pending) {
    removeRoom(room.name);
    return;
  }
  const live = room.remoteBots.size + [...room.bots.values()].filter(peer => peer.connected()).length;
  const parts = [];
  if (people) parts.push(`${people} 真实`);
  if (cards) parts.push(`${cards} 虚拟${live ? `（${live} 在线）` : ''}`);
  room.countEl.textContent = parts.length ? parts.join(' · ') : '待加入';
  if (room.peopleCountEl) room.peopleCountEl.textContent = people ? String(people) : '';
  if (room.botsCountEl) room.botsCountEl.textContent = cards ? String(cards) : '';
}

/** 房间和「在线 · 未加入」都没有时，放回引导。 */
function restoreEmpty() {
  // 大厅块也算内容：只有在线用户、还没人开房间时，不该显示「还没有房间」。
  const empty = T.rooms.querySelector(':scope > .empty');
  if (rooms.size || lobbyView) {
    empty?.remove();
  } else if (!empty) {
    T.rooms.innerHTML = document.getElementById('tpl-empty')?.innerHTML ?? '';
    document.getElementById('t-empty-add')?.addEventListener('click', (event) => {
      // 不 stopPropagation 的话，document 上的关闭逻辑会立刻把它关掉。
      event.stopPropagation();
      openRoomPop();
    });
  }
}

function createRoom(name) {
  const existing = rooms.get(name);
  if (existing) return existing;
  const tpl = document.getElementById('tpl-room');
  const el = tpl.content.firstElementChild.cloneNode(true);
  el.querySelector('.room-block-name').textContent = name;
  T.rooms.insertBefore(el, lobbyView?.el ?? null);
  const room = {
    name,
    el,
    peopleEl: el.querySelector('.room-block-people'),
    listEl: el.querySelector('.room-block-bots'),
    countEl: el.querySelector('.room-block-count'),
    peopleCountEl: el.querySelector('.zone-people .zone-count'),
    botsCountEl: el.querySelector('.zone-bots .zone-count'),
    bots: new Map(),
    actions: [],
    people: new Map(),
    remoteBots: new Map(),
    // 刚创建的房间先留给管理员添加测试员，使用过后再跟随成员自动收起。
    pending: true,
  };
  rooms.set(name, room);
  el.querySelector('.room-remove').addEventListener('click', () => removeRoom(name, { hide: true }));
  el.querySelectorAll('[data-add]').forEach((button) => {
    button.addEventListener('click', () => addBot(room, button.dataset.add));
  });
  updateRoom(room);
  restoreEmpty();
  return room;
}

function removeRoom(name, { hide = false } = {}) {
  const room = rooms.get(name);
  if (!room) return;
  rooms.delete(name); // dispose 会回调 updateRoom，先解除关联。
  if (hide && lastSnapshotData?.detail?.some(r => r.room === name && r.members.length)) {
    hiddenRooms.add(name);
  }
  // 拷成数组再遍历 —— dispose 会从 room.bots 里删自己。
  // 必须走 dispose，不能只关 socket：镜像还有一条 watch 订阅，只关主 socket 会漏。
  for (const peer of [...room.bots.values()]) {
    peer.runner?.stopAll();
    peer.dispose();
  }
  room.el.remove();
  refreshGlobal();
  restoreEmpty();
}


/** 一个测试员：公共骨架 + 各组测试按钮。 */
function createBot(room) {
  const peer = createPeer({
    kind: 'bot',
    list: room.listEl,
    room: room.name,
    extraHtml: testerPanels(KEY_OPS, MOUSE_OPS, GESTURES),
    prefix: '测试员',
    seq: ++botSeq,
  });
  const q = peer.q;
  const botSend = (frame) => peer.send(frame);
  // 各组共用一个跑步器：开始 / 暂停 / 结束，进度实时显示当前动作。
  const runner = createRunner(peer.el, {
    send: botSend,
    connected: peer.connected,
    layout: () => q('.layout').value,
  });
  peer.runner = runner;
  runner.setActions(room.actions);
  peer.onToggle = (on) => {
    if (!on) runner.stopAll();
    runner.paint();
  };
  peer.onReconnect = () => runner.stopAll();

  peer.el.querySelectorAll('[data-op]').forEach((b) => {
    b.addEventListener('click', () => {
      runner.stopAll();
      sendOp(botSend, b.dataset.op);
    });
  });
  peer.el.querySelectorAll('[data-gesture]').forEach((b) => {
    b.addEventListener('click', () => {
      runner.stopAll();
      const frames = gestureFrames(b.dataset.gesture, b.dataset.gestureTarget, room);
      frames.forEach((frame, index) => setTimeout(() => botSend(frame), index * GESTURE_INTERVAL_MS));
    });
  });
  return peer;
}

function sendOp(send, op) {
  send({ t: 'op', op });
  const up = releaseOpOf(op);
  if (up) setTimeout(() => send({ t: 'op', op: up }), PRESS_HOLD_MS);
}

/** 房间已经建过就滚过去闪一下，没建过就建一个。两种都算「选中」。 */
function focusRoom(name) {
  hiddenRooms.delete(name);
  const existing = rooms.get(name);
  if (existing) {
    existing.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    existing.el.classList.remove('room-block-flash');
    void existing.el.offsetWidth; // 重启动画
    existing.el.classList.add('room-block-flash');
    return;
  }
  createRoom(name);
  if (lastSnapshotData) syncRooms(lastSnapshotData);
}

let lastRoomList = '';
function renderRoomList() {
  const counts = new Map();
  for (const { room, members } of lastSnapshotData?.detail || []) {
    if (members.length) counts.set(room, members.length);
  }
  for (const name of rooms.keys()) if (!counts.has(name)) counts.set(name, 0);
  const names = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b));
  const html = names.length
    ? names.map(name => {
        const mine = rooms.has(name);
        const meta = mine ? '已添加' : counts.get(name) + ' 人在线';
        return '<button type="button" class="room-item' + (mine ? ' added' : '') + '" data-room="' +
          escapeHtml(name) + '"><span class="room-item-name">' + escapeHtml(name) +
          '</span><span class="room-item-meta">' + meta + '</span></button>';
      }).join('')
    : '<span class="pop-hint">中继上还没有房间，新建一个</span>';
  if (html === lastRoomList) return;
  lastRoomList = html;
  T.roomList.innerHTML = html;
}

function openRoomPop() {
  renderRoomList();
  T.pop.hidden = false;
  T.newName.value = '';
  T.newName.focus();
}

function closeRoomPop() {
  T.pop.hidden = true;
}

function isVirtualId(id) {
  return id.startsWith('bot-') || id.startsWith('mirror-');
}

/** 「在线 · 未加入房间」：不是房间，但得让人看见这些人在用 app。 */
let lobbyView = null;
function syncLobby(data) {
  const list = (data.lobby || []);
  if (!list.length) {
    lobbyView?.el.remove();
    lobbyView = null;
    return;
  }
  if (lobbyView?.el.isConnected !== true) {
    const tpl = document.getElementById('tpl-room');
    const el = tpl.content.firstElementChild.cloneNode(true);
    el.classList.add('room-block-lobby');
    el.querySelector('.room-block-name').textContent = '在线 · 未加入房间';
    el.querySelector('.room-block-actions').remove();
    T.rooms.appendChild(el);
    lobbyView = { el, listEl: el.querySelector('.room-block-people'), people: new Map() };
    const botsEl = el.querySelector('.room-block-bots');
    botsEl.remove();
  }
  syncMemberCards(lobbyView.people, lobbyView.listEl, list, data);
  lobbyView.el.querySelector('.room-block-count').textContent = `${list.length} 人`;
}

/** 最后一帧快照。新加的房间要靠它立刻补人，别等中继下一次变化。 */
let lastSnapshotData = null;

function syncRooms(data) {
  lastSnapshotData = data;
  const active = new Map();
  for (const { room, members, actions = [] } of data.detail || []) {
    if (!members.length) continue;
    active.set(room, { members, actions });
    if (!hiddenRooms.has(room)) createRoom(room);
  }
  for (const name of hiddenRooms) {
    if (!active.has(name)) hiddenRooms.delete(name);
  }
  syncLobby(data);
  for (const [name, view] of rooms) {
    const people = [], remoteBots = [];
    const { members = [], actions = [] } = active.get(name) || {};
    if (JSON.stringify(actions) !== JSON.stringify(view.actions)) {
      view.actions = actions;
      for (const peer of view.bots.values()) peer.runner?.setActions(actions);
    }
    for (const member of members) {
      if (!isVirtualId(member.id)) people.push(member);
      // 本页已有控制卡的虚拟用户不重复显示，其他工作台的连接仍要可见。
      else if (!view.bots.get(member.id)?.connected()) remoteBots.push(member);
    }
    syncMemberCards(view.people, view.peopleEl, people, data);
    syncMemberCards(view.remoteBots, view.listEl, remoteBots, data);
    updateRoom(view);
  }
  if (!T.pop.hidden) renderRoomList();
  refreshGlobal();
  restoreEmpty();
}

// ---------- 成员备注：弹窗编辑，保存到中继（按 id 持久化，快照里带 notes） ----------

const noteModal = document.getElementById('note-modal');
const noteInput = document.getElementById('note-input');
const noteWho = document.getElementById('note-who');
const noteHintEl = document.getElementById('note-hint');
const noteSaveBtn = document.getElementById('note-save');
const noteClearBtn = document.getElementById('note-clear');
const noteCancelBtn = document.getElementById('note-cancel');
const noteCloseBtn = document.getElementById('note-close');
let noteEditor = null;

function findMemberInSnapshot(id) {
  const data = lastSnapshotData;
  if (!data) return null;
  for (const room of data.detail || []) {
    const hit = (room.members || []).find((member) => member.id === id);
    if (hit) return hit;
  }
  return (data.lobby || []).find((member) => member.id === id) || null;
}

function noteHint(text, error = false) {
  noteHintEl.textContent = text;
  noteHintEl.dataset.state = error ? 'error' : '';
}

function openNoteEditor(id) {
  if (!noteModal || !id) return;
  noteEditor = { id };
  const member = findMemberInSnapshot(id);
  const note = lastSnapshotData?.notes?.[id]?.note || '';
  noteWho.innerHTML = '给 <b>' + escapeHtml(member?.nickname || id) + '</b> 写备注' +
    ' <code>' + escapeHtml(id) + '</code>';
  noteInput.value = note;
  noteInput.disabled = false;
  noteSaveBtn.disabled = false;
  noteClearBtn.disabled = !note;
  noteHint('');
  noteModal.hidden = false;
  noteInput.focus();
  noteInput.select();
}

function closeNoteEditor() {
  if (!noteModal || noteModal.hidden) return;
  noteModal.hidden = true;
  noteEditor = null;
}

async function saveNote(id, note) {
  const params = new URLSearchParams({ sharecode: sharecode(), id, note });
  const res = await fetch('/notes?' + params.toString(), {
    cache: 'no-store', headers: { 'x-relay-action': 'write' },
  });
  if (res.status === 401) {
    location.reload();
    throw new Error('请重新登录工作台');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data?.error || ('HTTP ' + res.status));
  return data.notes;
}

async function submitNote(note) {
  if (!noteEditor || noteSaveBtn.disabled) return;
  const editor = noteEditor;
  const before = lastSnapshotData;
  noteSaveBtn.disabled = true;
  noteClearBtn.disabled = true;
  noteInput.disabled = true;
  noteHint('保存中…');
  try {
    const notes = await saveNote(editor.id, note);
    // 旧请求不能覆盖更新的快照，也不能关掉后来打开的编辑框。
    if (editor !== noteEditor) return;
    if (notes && before === lastSnapshotData) syncRooms({ ...before, notes });
    closeNoteEditor();
  } catch (error) {
    if (editor !== noteEditor) return;
    noteInput.disabled = false;
    noteSaveBtn.disabled = false;
    noteClearBtn.disabled = false;
    noteHint(String(error?.message || error || '保存失败'), true);
  }
}

function bindNoteEditor() {
  if (!noteModal) return;
  // 备注按钮和已有的备注徽标共用入口。
  document.addEventListener('click', (event) => {
    const target = event.target.closest?.('[data-note-id]');
    if (!target || noteModal.contains(target)) return;
    event.preventDefault();
    event.stopPropagation();
    openNoteEditor(target.dataset.noteId);
  });
  noteSaveBtn?.addEventListener('click', () => void submitNote(noteInput.value));
  noteClearBtn?.addEventListener('click', () => void submitNote(''));
  noteCancelBtn?.addEventListener('click', closeNoteEditor);
  noteCloseBtn?.addEventListener('click', closeNoteEditor);
  noteModal.addEventListener('click', (event) => {
    if (event.target === noteModal) closeNoteEditor();
  });
}

function start() {
  restoreEmpty();

  const addRoom = (name) => {
    // 中继把房间名截到 32 字符。这里也截，否则区块名和中继里的房间名对不上，
    // 左侧「房间里的人」会看起来有两个房间。
    const trimmed = String(name || '').trim().slice(0, 32);
    if (!trimmed) return;
    focusRoom(trimmed);
    closeRoomPop();
  };

  T.add.addEventListener('click', (event) => {
    event.stopPropagation();
    if (T.pop.hidden) openRoomPop();
    else closeRoomPop();
  });
  document.addEventListener('click', closeRoomPop);
  const isComposing = trackComposition(document);
  document.addEventListener('keydown', (event) => {
    if (isComposing(event) || event.repeat) return;
    if (event.key === 'Escape') {
      if (!noteModal.hidden) closeNoteEditor();
      else closeRoomPop();
    } else if (event.key === 'Enter' && event.target === noteInput) {
      event.preventDefault();
      void submitNote(noteInput.value);
    }
  });
  T.pop.addEventListener('click', (event) => {
    event.stopPropagation();
    const name = event.target.closest('[data-room]')?.dataset.room;
    if (!name) return;
    // 已添加的房间点一下是「跳过去」，没添加的是「加进来」。
    focusRoom(name);
    closeRoomPop();
  });
  // 输入房间码时，回车只用于输入法确认。创建由按钮触发。
  T.newOk.addEventListener('click', () => addRoom(T.newName.value));

  // 房间树由快照驱动：中继上出现的房间自动认领，成员卡片就地更新。
  onSnapshot(syncRooms);
}

bindNoteEditor();
start();

/**
 * 一张卡片里的各组测试共用这个跑步器。
 *   idle → running ⇄ paused → idle
 * 同一时间只有一组在跑；开始另一组会先结束当前组。
 */
function createRunner(card, { send, connected, layout }) {
  const groups = [...card.querySelectorAll('.bot-group')];
  let active = null; // { kind, frames, index, timer, section }

  const anims = card.querySelector('[data-kind="anims"]');
  let animFrames = [];

  function setActions(actions) {
    // 目录变化时结束旧轮播，单独点播的持续动作不依赖房间目录。
    if (active?.section === anims && (active.frames === animFrames || !active.frames[0].holdMs)) stopAll();
    const short = actions.filter(action => !PERSISTENT_ACTIONS.some(p => p.kind === action.kind));
    animFrames = short.map(action => {
      const only = CHARACTER_ONLY.get(action.kind);
      return only ? { ...action, label: action.label + '(' + only + ')' } : action;
    }).concat(PERSISTENT_ACTIONS);
    anims.querySelector('.bot-pane').replaceChildren(...animFrames.map(frame => {
      const button = document.createElement('button');
      button.textContent = frame.label;
      button.dataset.anim = frame.kind;
      button.onclick = () => start(anims, [frame]);
      return button;
    }));
  }

  const intervalOf = (frame, kind) => {
    if (kind === 'anims') return frame.ms ?? frame.holdMs;
    if (kind === 'gestures') return GESTURE_INTERVAL_MS;
    return WALK_INTERVAL_MS;
  };

  function paint() {
    for (const section of groups) {
      const isActive = active?.section === section;
      const running = isActive && active.timer !== null;
      const paused = isActive && active.timer === null;
      section.classList.toggle('running', running);
      section.classList.toggle('paused', paused);
      // 没开始只有「开始」；跑起来后「开始」收起，换成「暂停 / 结束」。
      section.querySelector('.run-start').hidden = isActive;
      section.querySelector('.run-controls').hidden = !isActive;
      section.querySelector('.run-pause').textContent = paused ? '继续' : '暂停';
      const progress = section.querySelector('.run-progress');
      progress.hidden = !isActive;
      if (!isActive) continue;
      const done = active.index + 1;
      progress.querySelector('.run-label').textContent = describe(active.frames[active.index]);
      progress.querySelector('.run-count').textContent =
        done + ' / ' + active.frames.length + (paused ? ' · 已暂停' : '');
      // 底部进度条只读这个比例，CSS 用 scaleX 填。
      progress.style.setProperty('--run-progress', String(done / active.frames.length));
    }
  }

  function tick() {
    if (!active) return;
    if (active.index + 1 >= active.frames.length || !connected()) return stopAll();
    // 持续状态不会自己结束，切下一项前才收；短动作自然退场，不提前发 animOff。
    const previous = active.frames[active.index];
    if (previous?.holdMs) {
      send({ t: 'animOff' });
    }
    const frame = active.frames[++active.index];
    if (active.section === anims) {
      send({ t: 'anim', kind: frame.kind, on: true, ms: frame.ms });
    } else if (frame.t === 'op') {
      sendOp(send, frame.op);
    } else {
      send(frame);
    }
    active.timer = setTimeout(tick, intervalOf(frame, active.kind));
    paint();
  }

  function start(section, selected) {
    stopAll();
    if (!connected()) return;
    const kind = section.dataset.kind;
    const frames = selected ?? (section === anims ? animFrames : WALKS[kind](layout()));
    active = { kind, section, frames, index: -1, timer: null };
    tick();
  }

  function pause() {
    if (!active || active.timer === null) return;
    clearTimeout(active.timer);
    active.timer = null;
    paint();
  }

  function resume() {
    if (!active || active.timer !== null) return;
    active.timer = setTimeout(tick, 300);
    paint();
  }

  function stopAll() {
    if (!active) return;
    clearTimeout(active.timer);
    if (active.section === anims && active.index >= 0) send({ t: 'animOff' });
    active = null;
    paint();
  }

  for (const section of groups) {
    section.querySelector('.run-start').addEventListener('click', () => start(section));
    section.querySelector('.run-pause').addEventListener('click', () => {
      if (!active) return;
      if (active.section === section && active.timer === null) resume();
      else pause();
    });
    section.querySelector('.run-stop').addEventListener('click', () => {
      if (active?.section === section) stopAll();
    });
  }

  return { stopAll, paint, setActions };
}

/** 把一帧说成人话：op 帧去掉"按 "前缀，anim 帧用中文名。 */
function describe(frame) {
  if (!frame) return '';
  if (frame.t === 'touch') {
    const hit = GESTURES.find(([, kind, target]) => kind === frame.kind && target === frame.target);
    return hit ? hit[0] : frame.kind;
  }
  if (frame.t === 'op') {
    const text = frame.op.replace(/^按 /, '');
    return /^Key[A-Z]$/.test(text) ? '按键 ' + text.slice(3) : text;
  }
  return frame.label || frame.kind;
}
