// 测试入口：模拟虚拟用户向中继发帧，桌宠端会把它当成真人。
// 每个虚拟用户一条独立 WebSocket，走和真实客户端完全一样的帧：
// hello → state → op / anim。

import { CHARACTERS, LAYOUTS, LAYOUT_KEYS, escapeHtml, sharecode, socketUrl } from './shared.js';
import { createMirrorBot } from './mirror.js';
import { createPeer, testerPanels } from './peerCard.js';
import { onIdleTextChange, onSnapshot } from './status.js';
import { memberSignature, renderMember, stickToEnd, updateMember } from './memberCard.js';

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

// 每个房间里那个真人（不是虚拟用户）。摸对方要指名投给他，否则会广播给所有人。
// 多个房间各查各的 —— 房间 A 的虚拟用户不该去摸房间 B 的人。
const humans = new Map(); // roomName -> memberId | null

async function refreshHumans() {
  const names = [...rooms.keys()];
  if (!names.length) return;
  try {
    const res = await fetch('/status?sharecode=' + encodeURIComponent(sharecode()), { cache: 'no-store' });
    const data = await res.json();
    syncRooms(data);
    for (const name of names) {
      const room = (data.detail || []).find((item) => item.room === name);
      const human = (room?.members || []).find((member) => member.id && !member.id.startsWith('bot-') && !member.id.startsWith('mirror-'));
      humans.set(name, human?.id ?? null);
    }
  } catch {
    // 拉不到就先当没人
  }
}

/** 一段手势。摸对方时带上 to，没找到人就退回广播。 */
function gestureFrames(kind, target, room) {
  const to = target === 'peer' ? humans.get(room) ?? undefined : undefined;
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
// 分组只是为了让面板好读。角色专属动作要标出来是谁的：客户端按对端角色再筛一次，这里只是给按钮加个标注。
const CHARACTER_ONLY = { makeup: '一二', nosePick: '布布' };
const BUTTON_LABEL = {
  noodle: '吃泡面', drumstick: '吃鸡腿', cookie: '吃饼干', tea: '喝茶', boba: '奶茶', cola: '喝可乐', fishing: '摸鱼',
  stretch: '伸懒腰', headStack: '叠叠乐', sleep: '睡觉', phone: '玩手机', whistle: '吹口哨',
};
// 中继认识的动作 = 状态页快照里的 idleText。不手写列表 —— 上游加动作时
// 这里会漏（cheekRub 漏过一次）。第一次拿到快照前先空着。
let ANIMS = [];
const ANIM_ORDER = ['noodle', 'drumstick', 'cookie', 'cheekRub', 'tea', 'boba', 'cola', 'fishing', 'stretch', 'headStack', 'sleep', 'phone', 'whistle', 'makeup', 'nosePick'];
/** 动作种类 → 中文名，随 ANIMS 一起重建。 */
const ANIM_LABELS = new Map();

function setAnimsFromIdleText(idleText) {
  const entries = Object.keys(idleText).filter((k) => k !== 'entrance' && k !== 'exit');
  // 已知的按固定顺序排，新加的排在后面
  entries.sort((a, b) => {
    const ia = ANIM_ORDER.indexOf(a), ib = ANIM_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  // 按钮上的短文案。没列的从中继文案去「在」——新动作至少有个能点的名字。
  ANIMS = entries.map((kind) => {
    const label = BUTTON_LABEL[kind] ?? idleText[kind].replace(/^在/, '');
    const only = CHARACTER_ONLY[kind];
    return [only ? `${label}(${only})` : label, kind];
  });
  ANIM_LABELS.clear();
  for (const [label, kind] of ANIMS) ANIM_LABELS.set(kind, label);
}

const EXIT_ANIM_MS = 2700; // 客户端 exitMs。断得太快动画演到一半就没了。
const WALK_INTERVAL_MS = 260;
const GESTURE_INTERVAL_MS = 90; // 真实揉头是连续的 pointermove，90ms 一帧才像在摸。
// 持续状态：桌宠端不会自己结束，tester 必须在切下一项前显式发 animOff。
// 这里的数字是演示时长（holdMs），同时并入 ANIM_DURATIONS —— 两处只维护这一张表。
// 摸鱼（fishing）没有固定时长，给 6 秒观察窗口。
const PERSISTENT_ANIM_HOLD_MS = {
  fishing: 6000,
  phone: 2300,
  sleep: 3250,
};
const PERSISTENT_ANIMS = new Set(Object.keys(PERSISTENT_ANIM_HOLD_MS));

// 每个动作演完要多久。数字来自桌宠端 idleActions.ts 各动作的 enter + 主体 + exit。
// 短动作由桌宠端按自身时长自然退场；提前发 animOff 会把动作末帧和退场截断。
const ANIM_DURATIONS = {
  // noodle: 入场 1650 + 嗦面 300×15 + 退场 950
  noodle: 7100,
  // drumstick: 入场 1350 + 咀嚼 320×13 + 退场 780
  drumstick: 6290,
  // cookie: 入场 1450 + 咬 320×14 + 退场 720
  cookie: 6650,
  // cheekRub: 入场 740 + 揉脸 760×6 + 退场 640
  cheekRub: 5940,
  // cola: 入场 1100 + 喝 1440×4 + 退场 780
  cola: 7640,
  tea: 7450, boba: 7350, stretch: 4700,
  // headStack: 主体 4400 + 回跳 530 + 松爪 625（headStackMotion.ts 的 exit 时间线）
  headStack: 5555,
  whistle: 3980, makeup: 3560, nosePick: 5170,
  ...PERSISTENT_ANIM_HOLD_MS,
};

// 遍历：键盘按当前配列依次按一遍；鼠标和动作各走一遍固定序列。
const WALKS = {
  keys: (layout) => (LAYOUT_KEYS[layout] || []).map((code) => ({ t: 'op', op: '按 ' + code })),
  mouse: () => MOUSE_OPS.map(([, op]) => ({ t: 'op', op })),
  gestures: () => GESTURES.flatMap(([, kind, target]) => gestureFrames(kind, target)),
  anims: () => ANIMS.map(([, kind]) => ({ t: 'anim', kind, on: true, holdMs: ANIM_DURATIONS[kind] })),
};

const bots = new Map(); // botId -> peer
let botSeq = 0;
const runners = new Map(); // botId -> runner
/** roomName -> { name, el, peopleEl, listEl, countEl, bots: Map<id, peer>, people: Map<id, el>, auto } */
const rooms = new Map();

/**
 * 加过的房间名记在 localStorage 里。
 * 虚拟用户是临时的（刷新就断），但「我这次在测哪几个房间」是有价值的上下文 ——
 * 不记的话刷新之后区块全没了，中继上没人的房间也再选不回来。
 */
const ROOM_STORE = 'yierbubu.relay.rooms';
/** 手动关掉的中继房间：快照再推过来也别又建回来。 */
const HIDDEN_STORE = 'yierbubu.relay.hidden';
function loadHidden() {
  try {
    const raw = JSON.parse(localStorage.getItem(HIDDEN_STORE) || '[]');
    return new Set(Array.isArray(raw) ? raw.filter((n) => typeof n === 'string' && n) : []);
  } catch {
    return new Set();
  }
}
const hiddenRooms = loadHidden();
function saveHidden() {
  try { localStorage.setItem(HIDDEN_STORE, JSON.stringify([...hiddenRooms])); } catch { /* 算了 */ }
}
function loadRoomNames() {
  try {
    const raw = JSON.parse(localStorage.getItem(ROOM_STORE) || '[]');
    return Array.isArray(raw) ? raw.filter((n) => typeof n === 'string' && n) : [];
  } catch {
    return [];
  }
}
function saveRoomNames() {
  try {
    localStorage.setItem(ROOM_STORE, JSON.stringify([...rooms.keys()]));
  } catch {
    // 存不了就算了，只是刷新后要重选
  }
}

const T = {
  add: document.getElementById('t-add'),
  bots: document.getElementById('s-bots'),
  rooms: document.getElementById('t-rooms'),
  pop: document.getElementById('add-pop'),
  roomList: document.getElementById('room-list'),
  newName: document.getElementById('room-new-name'),
  newOk: document.getElementById('room-new-ok'),
};

function addMirror(room) {
  const peer = createMirrorBot({
    list: room.listEl,
    room: room.name,
    bots,
    seq: ++botSeq,
    onCreate: (created) => room.bots.set(created.id, created),
    onCount: () => paintRoomCount(room),
    refreshGlobal,
  });
  // 镜像自己删卡片时也要从房间的 bot 表里退掉，否则删房间会对着
  // 已经销毁的 peer 再 dispose 一次（幂等但状态不一致）。
  const inner = peer?.onRemove;
  if (peer) peer.onRemove = () => { room.bots.delete(peer.id); inner?.(); };
}

function refreshGlobal() {
  T.bots.textContent = bots.size;
}

function paintRoomCount(room) {
  // 按 DOM 数，不按 room.bots —— 镜像由 mirror.js 自己建卡片，
  // 漏登记就会显示「空房间」。
  const people = room.people.size;
  const cards = room.listEl.querySelectorAll('.bot').length;
  const live = room.listEl.querySelectorAll('.bot.live').length;
  const parts = [];
  if (people) parts.push(`${people} 真实`);
  if (cards) parts.push(`${cards} 虚拟${live ? `（${live} 在线）` : ''}`);
  room.countEl.textContent = parts.length ? parts.join(' · ') : '空房间';
  if (room.peopleCountEl) room.peopleCountEl.textContent = people ? String(people) : '';
  if (room.botsCountEl) room.botsCountEl.textContent = cards ? String(cards) : '';
}

/** 房间和「在线 · 未加入」都没有时，放回引导。 */
function restoreEmpty() {
  // 大厅块也算内容：只有在线用户、还没人开房间时，不该显示「还没有房间」。
  if (rooms.size === 0 && !lobbyView) {
    T.rooms.innerHTML = document.getElementById('tpl-empty')?.innerHTML ?? '';
    document.getElementById('t-empty-add')?.addEventListener('click', (event) => {
      // 不 stopPropagation 的话，document 上的关闭逻辑会立刻把它关掉。
      event.stopPropagation();
      openRoomPop();
    });
  }
}

/**
 * 建一个房间区块。同名房间只建一次。
 * `auto` = 中继上出现、自动认领的房间（用户没手动加过）。
 */
function createRoom(name, { auto = false } = {}) {
  const existing = rooms.get(name);
  if (existing) return existing;
  // 建第一个房间时把引导拿走，否则它会一直挂在那儿，房间排在它后面。
  T.rooms.querySelector('.empty')?.remove();
  const tpl = document.getElementById('tpl-room');
  const el = tpl.content.firstElementChild.cloneNode(true);
  el.querySelector('.room-block-name').textContent = name;
  T.rooms.appendChild(el);
  const room = {
    name,
    el,
    peopleEl: el.querySelector('.room-block-people'),
    listEl: el.querySelector('.room-block-bots'),
    countEl: el.querySelector('.room-block-count'),
    peopleCountEl: el.querySelector('.zone-people .zone-count'),
    botsCountEl: el.querySelector('.zone-bots .zone-count'),
    bots: new Map(),
    people: new Map(),
    auto,
  };
  rooms.set(name, room);
  el.querySelector('.room-remove').addEventListener('click', () => removeRoom(name, { hide: true }));
  el.querySelectorAll('[data-add]').forEach((button) => {
    button.addEventListener('click', () => {
      if (button.dataset.add === 'bot') createBot(room);
      else addMirror(room);
    });
  });
  paintRoomCount(room);
  restoreEmpty();
  saveRoomNames();
  void refreshHumans();
  return room;
}

function removeRoom(name, { hide = false } = {}) {
  const room = rooms.get(name);
  if (!room) return;
  // 拷成数组再遍历 —— dispose 会从 room.bots 里删自己。
  // 必须走 dispose，不能只关 socket：镜像还有一条 watch 订阅，只关主 socket 会漏。
  for (const peer of [...room.bots.values()]) {
    runners.get(peer.id)?.stopAll();
    peer.dispose?.();
    bots.delete(peer.id);
    runners.delete(peer.id);
  }
  room.el.remove();
  rooms.delete(name);
  humans.delete(name);
  room.people.clear();
  // 中继上还开着的房间：别让下一次快照又把它建回来
  if (hide || room.auto) {
    hiddenRooms.add(name);
    saveHidden();
  }
  saveRoomNames();
  refreshGlobal();
  restoreEmpty();
}


/** 一个测试员：公共骨架 + 四组测试按钮。 */
function createBot(room) {
  const seq = ++botSeq;
  const id = 'bot-' + seq;
  const peer = createPeer({
    id,
    list: room.listEl,
    room: room.name,
    extraHtml: testerPanels(KEY_OPS, MOUSE_OPS, GESTURES, ANIMS),
    prefix: '测试员',
    seq,
  });
  bots.set(id, peer);
  room.bots.set(id, peer);

  const q = peer.q;
  const botSend = (frame) => peer.send(frame);
  // 四组共用一个跑步器：开始 / 暂停 / 结束，进度实时显示当前动作。
  const runner = createRunner(peer.el, {
    send: botSend,
    connected: peer.connected,
    layout: () => q('.layout').value,
  });
  runners.set(id, runner);
  peer.onToggle = (on) => {
    if (!on) runner.stopAll();
    runner.paint();
    refreshGlobal();
    paintRoomCount(room);
  };
  peer.onConnected = () => void refreshHumans();
  peer.onRemove = () => {
    runner.stopAll();
    bots.delete(id);
    runners.delete(id);
    room.bots.delete(id);
    refreshGlobal();
    paintRoomCount(room);
  };
  peer.onReconnect = () => runner.stopAll();

  peer.el.querySelectorAll('[data-op]').forEach((b) => {
    b.addEventListener('click', () => {
      runner.interrupt();
      const op = b.dataset.op;
      botSend({ t: 'op', op });
      const up = releaseOpOf(op);
      if (up) setTimeout(() => botSend({ t: 'op', op: up }), PRESS_HOLD_MS);
    });
  });
  bindAnimButtons(peer, runner);
  peer.el.querySelectorAll('[data-gesture]').forEach((b) => {
    b.addEventListener('click', () => {
      runner.interrupt();
      void refreshHumans().then(() => {
        const frames = gestureFrames(b.dataset.gesture, b.dataset.gestureTarget, room.name);
        frames.forEach((frame, index) => setTimeout(() => botSend(frame), index * GESTURE_INTERVAL_MS));
      });
    });
  });
}

function bindAnimButtons(peer, runner) {
  peer.el.querySelectorAll('[data-anim]').forEach((b) => {
    b.addEventListener('click', () => { runner?.interrupt(); peer.send({ t: 'anim', kind: b.dataset.anim, on: true }); });
  });
}

function repaintAnimGroups() {
  for (const peer of bots.values()) {
    const pane = peer.el.querySelector('.bot-group[data-kind="anims"] .bot-pane');
    if (!pane) continue;
    pane.innerHTML = ANIMS.map(([label, kind]) =>
      '<button data-anim="' + kind + '">' + label + '</button>').join('');
    bindAnimButtons(peer, runners.get(peer.id));
  }
}

/** 房间已经建过就滚过去闪一下，没建过就建一个。两种都算「选中」。 */
function focusRoom(name) {
  hiddenRooms.delete(name);
  saveHidden();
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

function openRoomPop() {
  T.roomList.innerHTML = '<span class="pop-hint">读取中…</span>';
  T.pop.hidden = false;
  T.newName.value = '';
  void (async () => {
    // 候选 = 中继上存在的房间 ∪ 这次已经加过的房间（只列「有人且没加过」的话，
    // 加过就消失、空房间选不到）。
    const counts = new Map();
    try {
      const res = await fetch('/status?sharecode=' + encodeURIComponent(sharecode()), { cache: 'no-store' });
      const data = await res.json();
      for (const item of data.detail || []) {
        counts.set(item.room, (item.members || []).length);
      }
    } catch {
      // 读不到就当没有中继侧的信息，已有的房间名照样能列
    }
    const names = [...counts.keys()];
    for (const name of rooms.keys()) if (!counts.has(name)) names.push(name);
    names.sort((a, b) => (counts.get(b) || 0) - (counts.get(a) || 0) || a.localeCompare(b));

    T.roomList.innerHTML = names.length
      ? names.map((name) => {
          const mine = rooms.has(name);
          const live = counts.get(name) || 0;
          const meta = mine ? '已添加' : live ? `${live} 人在线` : '空房间';
          return '<button type="button" class="room-item' + (mine ? ' added' : '') + '" data-room="' +
            escapeHtml(name) + '"><span class="room-item-name">' + escapeHtml(name) +
            '</span><span class="room-item-meta">' + meta + '</span></button>';
        }).join('')
      : '<span class="pop-hint">中继上还没有房间，新建一个</span>';
  })();
}

function closeRoomPop() {
  T.pop.hidden = true;
}

// ---- 房间树：中继快照 → 房间里的真实成员 ----

/** 中继上的房间，没建过就自动认领（用户手动关掉的不算）。 */
function ensureRoom(name) {
  const existing = rooms.get(name);
  if (existing) return existing;
  if (hiddenRooms.has(name)) return null;
  return createRoom(name, { auto: true });
}

/** 虚拟用户的 id 前缀。它们有自己的控制卡，不再画一张只读卡。 */
function isVirtualId(id) {
  return id.startsWith('bot-') || id.startsWith('mirror-');
}

function syncPeople(view, room, data) {
  const seen = new Set();
  for (const member of room.members || []) {
    if (!member.id || isVirtualId(member.id)) continue;
    seen.add(member.id);
    let card = view.people.get(member.id);
    if (!card) {
      card = document.createElement('div');
      view.people.set(member.id, card);
      card.innerHTML = renderMember(member, data);
      card.dataset.signature = memberSignature(member, data);
      view.peopleEl.appendChild(card);
      // 必须在插进 DOM 之后：否则 clientHeight 是 0，滚不到底。
      stickToEnd(card);
    } else {
      // 原地更新：整张重画会把流水区换掉，正在拖的滚动条当场失效。
      updateMember(card, member, data);
    }
  }
  for (const [id, card] of [...view.people]) {
    if (seen.has(id)) continue;
    card.remove();
    view.people.delete(id);
  }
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
    T.rooms.insertBefore(el, T.rooms.firstChild);
    lobbyView = { el, listEl: el.querySelector('.room-block-people'), people: new Map() };
    const botsEl = el.querySelector('.room-block-bots');
    botsEl.remove();
  }
  const seen = new Set();
  for (const member of list) {
    seen.add(member.id);
    let card = lobbyView.people.get(member.id);
    if (!card) {
      card = document.createElement('div');
      card.innerHTML = renderMember(member, data);
      card.dataset.signature = memberSignature(member, data);
      lobbyView.people.set(member.id, card);
      lobbyView.listEl.appendChild(card);
      stickToEnd(card);
    } else {
      updateMember(card, member, data);
    }
  }
  for (const [id, card] of [...lobbyView.people]) {
    if (seen.has(id)) continue;
    card.remove();
    lobbyView.people.delete(id);
  }
  lobbyView.el.querySelector('.room-block-count').textContent = `${list.length} 人`;
}

/** 最后一帧快照。新加的房间要靠它立刻补人，别等中继下一次变化。 */
let lastSnapshotData = null;

function syncRooms(data) {
  lastSnapshotData = data;
  const alive = new Set();
  for (const room of data.detail || []) {
    alive.add(room.room);
    const view = ensureRoom(room.room);
    if (!view) continue;
    syncPeople(view, room, data);
    paintRoomCount(view);
  }
  syncLobby(data);
  // 中继上已经没有、也没留虚拟用户的自动房间：收起来
  for (const [name, view] of [...rooms]) {
    if (alive.has(name) || !view.auto) continue;
    if (view.bots.size || view.people.size) continue;
    removeRoom(name);
  }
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
let noteEditingId = '';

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
  noteEditingId = id;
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
  noteEditingId = '';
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
  if (lastSnapshotData) {
    lastSnapshotData = { ...lastSnapshotData, notes: data.notes || {} };
    syncRooms(lastSnapshotData);
  }
}

async function submitNote(note) {
  if (!noteEditingId || !noteSaveBtn) return;
  const id = noteEditingId;
  noteSaveBtn.disabled = true;
  noteClearBtn.disabled = true;
  noteInput.disabled = true;
  noteHint('保存中…');
  try {
    await saveNote(id, note);
    closeNoteEditor();
  } catch (error) {
    noteInput.disabled = false;
    noteSaveBtn.disabled = false;
    noteClearBtn.disabled = false;
    noteHint(String(error?.message || error || '保存失败'), true);
  }
}

function bindNoteEditor() {
  if (!noteModal) return;
  // 成员卡会被快照就地重建，按钮用事件委托挂，不能在卡片上单独绑。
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
  noteInput?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void submitNote(noteInput.value);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeNoteEditor();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !noteModal.hidden) closeNoteEditor();
  });
}

function start() {
  // 先按上次记下的房间名把区块搭回来（虚拟用户不恢复，它们本来就是临时的）
  for (const name of loadRoomNames()) createRoom(name);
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
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeRoomPop(); });
  T.pop.addEventListener('click', (event) => {
    event.stopPropagation();
    const name = event.target.closest('[data-room]')?.dataset.room;
    if (!name) return;
    // 已添加的房间点一下是「跳过去」，没添加的是「加进来」。
    focusRoom(name);
    closeRoomPop();
  });
  T.newOk.addEventListener('click', () => addRoom(T.newName.value));
  T.newName.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addRoom(T.newName.value);
    }
  });

  // 房间树由快照驱动：中继上出现的房间自动认领，成员卡片就地更新。
  onSnapshot((data) => syncRooms(data));

  onIdleTextChange((idleText) => {
    setAnimsFromIdleText(idleText);
    repaintAnimGroups();
  });

  // 房间里的人会变（谁来谁走），隔几秒对一次；不然点「揉他的头」时还没有 id。
  void refreshHumans();
  setInterval(() => void refreshHumans(), 4000);
}

bindNoteEditor();
start();

/**
 * 一张卡片里的四组测试共用这个跑步器。
 *   idle → running ⇄ paused → idle
 * 同一时间只有一组在跑；开始另一组会先结束当前组。
 */
function createRunner(card, { send, connected, layout }) {
  const groups = [...card.querySelectorAll('.bot-group')];
  let active = null; // { kind, frames, i, current, timer, section }

  const intervalOf = (frame, kind) => {
    if (kind === 'anims') return frame?.holdMs ?? 3000;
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
      // 显示正在演的这一项：i 指向下一项，current 才是刚发出去的那一项。
      const index = Math.min(active.current, active.frames.length - 1);
      const done = Math.min(active.current + 1, active.frames.length);
      progress.querySelector('.run-label').textContent = describe(active.frames[index]);
      progress.querySelector('.run-count').textContent =
        done + ' / ' + active.frames.length + (paused ? ' · 已暂停' : '');
      // 底部进度条只读这个比例，CSS 用 scaleX 填。
      progress.style.setProperty('--run-progress', String(active.frames.length ? done / active.frames.length : 0));
    }
  }

  function tick() {
    if (!active) return;
    if (active.i >= active.frames.length || !connected()) return stopAll();
    // 持续状态不会自己结束，切下一项前才收；短动作自然退场，不提前发 animOff。
    const previous = active.frames[active.current];
    if (active.kind === 'anims' && previous && PERSISTENT_ANIMS.has(previous.kind)) {
      send({ t: 'animOff' });
    }
    const frame = active.frames[active.i];
    const hold = intervalOf(frame, active.kind);
    send(frame);
    if (frame.t === 'op') {
      const up = releaseOpOf(frame.op);
      if (up) setTimeout(() => send({ t: 'op', op: up }), PRESS_HOLD_MS);
    }
    active.current = active.i;
    active.i += 1;
    active.timer = setTimeout(tick, hold);
    paint();
  }

  function start(section) {
    stopAll();
    if (!connected()) return;
    const kind = section.dataset.kind;
    active = { kind, section, frames: WALKS[kind](layout()), i: 0, current: -1, timer: null };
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
    // 动作被打断时收掉持续状态，不然熊会一直保持着上一个姿势。
    const current = active.frames[active.current];
    if (active.kind === 'anims' && current && PERSISTENT_ANIMS.has(current.kind)) {
      send({ t: 'animOff' });
    }
    active = null;
    paint();
  }

  /** 手动点了一个按钮：跑步器要是在跑，先停掉，不然帧会叠加。 */
  function interrupt() {
    if (active) stopAll();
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

  return { stopAll, paint, interrupt };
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
  return ANIM_LABELS.get(frame.kind) || frame.kind;
}
