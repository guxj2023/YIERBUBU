// 测试入口：模拟虚拟用户向中继发帧，桌宠端会把它当成真人。
// 每个虚拟用户一条独立 WebSocket，走和真实客户端完全一样的帧：
// hello → state → op / anim。

import { CHARACTERS, LAYOUTS, LAYOUT_KEYS, escapeHtml, sharecode, socketUrl } from './shared.js';
import { createMirrorBot } from './mirror.js';
import { createPeer, testerPanels } from './peerCard.js';
import { onIdleTextChange, onRoomSelectChange, setSelectedRoom } from './status.js';

// 文案和实际发出的 op 分开写：真实客户端发的是「左键点击」，
// 工作台以前发裸的「左键」，接收端只能两样都认。现在统一成前一种。
const MOUSE_OPS = [
  ['左键', '左键点击'], ['右键', '右键点击'], ['中键', '中键点击'],
  ['滚轮', '滚轮'], ['移动', '移动鼠标 +6,-2'],
];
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
// 分组只是为了让面板好读；两行分开是因为角色专属动作要标出来是谁的。
// 角色专属的动作。客户端按对端角色再筛一次，这里只是给按钮加个标注。
const CHARACTER_ONLY = { makeup: '一二', nosePick: '布布' };
const BUTTON_LABEL = {
  noodle: '吃泡面', drumstick: '吃鸡腿', tea: '喝茶', boba: '奶茶', fishing: '摸鱼',
  stretch: '伸懒腰', sleep: '睡觉', phone: '玩手机', whistle: '吹口哨',
};
// 中继认识的动作 = 状态页快照里的 idleText。不手写列表 —— 上游加动作时
// 这里会漏（cheekRub 漏过一次）。第一次拿到快照前先空着。
let ANIMS = [];
const ANIM_ORDER = ['noodle', 'drumstick', 'cheekRub', 'tea', 'boba', 'fishing', 'stretch', 'sleep', 'phone', 'whistle', 'makeup', 'nosePick'];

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
}

const EXIT_ANIM_MS = 2700; // 客户端 exitMs。断得太快动画演到一半就没了。
const WALK_INTERVAL_MS = 260;
const GESTURE_INTERVAL_MS = 90; // 真实揉头是连续的 pointermove，90ms 一帧才像在摸。 // 按下 → 客户端 140ms 后自动松开，留 260ms 让爪子落到位再抬。
// 每个动作演完要多久。数字来自桌宠端 idleActions.ts 各动作的 enter + 主体 + exit。
// 摸鱼没有固定时长（是持续状态），给 6 秒观察窗口。
const ANIM_DURATIONS = {
  // noodle: 入场 1650 + 嗦面 300×15 + 退场 950
  noodle: 7100,
  // drumstick: 入场 1350 + 咀嚼 320×13 + 退场 780
  drumstick: 6290,
  tea: 7450, boba: 7350, fishing: 6000, stretch: 4700,
  sleep: 3250, phone: 2300, whistle: 3980, makeup: 3560, nosePick: 5170,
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
/** roomName -> { name, el, listEl, countEl, bots: Map<id, peer> } */
const rooms = new Map();

/**
 * 加过的房间名记在 localStorage 里。
 * 虚拟用户是临时的（刷新就断），但「我这次在测哪几个房间」是有价值的上下文 ——
 * 不记的话刷新之后区块全没了，中继上没人的房间也再选不回来。
 */
const ROOM_STORE = 'yierbubu.relay.rooms';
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
  const cards = room.listEl.querySelectorAll('.bot').length;
  const live = room.listEl.querySelectorAll('.bot.live').length;
  room.countEl.textContent = cards ? `${cards} 个虚拟 · ${live} 在线` : '空房间';
}

/** 一个房间都没有时，放回引导。 */
function restoreEmpty() {
  if (rooms.size === 0) {
    T.rooms.innerHTML = document.getElementById('tpl-empty')?.innerHTML ?? '';
    document.getElementById('t-empty-add')?.addEventListener('click', (event) => {
      // 不 stopPropagation 的话，document 上的关闭逻辑会立刻把它关掉。
      event.stopPropagation();
      openRoomPop();
    });
  }
}

/** 建一个房间区块。同名房间只建一次。 */
function createRoom(name) {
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
    listEl: el.querySelector('.room-block-bots'),
    countEl: el.querySelector('.room-block-count'),
    bots: new Map(),
  };
  rooms.set(name, room);
  el.querySelector('.room-remove').addEventListener('click', () => removeRoom(name));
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

function removeRoom(name) {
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
  setSelectedRoom(null);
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
    b.addEventListener('click', () => { runner.interrupt(); botSend({ t: 'op', op: b.dataset.op }); });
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
  setSelectedRoom(name);
  const existing = rooms.get(name);
  if (existing) {
    existing.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    existing.el.classList.remove('room-block-flash');
    void existing.el.offsetWidth; // 重启动画
    existing.el.classList.add('room-block-flash');
    return;
  }
  createRoom(name);
}

function openRoomPop() {
  T.roomList.innerHTML = '<span class="pop-hint">读取中…</span>';
  T.pop.hidden = false;
  T.newName.value = '';
  void (async () => {
    // 候选 = 中继上存在的房间 ∪ 这次已经加过的房间。
    // 之前只列「中继上有人、且没加过」的，于是加过就消失、空房间选不到。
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

  // 左侧「房间里的人」点房间名 = 选中该房间，和右上角「＋ 房间」里选一个是一回事。
  // 再点一次取消选中：只清高亮，右侧区块留着（里面可能还有虚拟用户）。
  onRoomSelectChange((name, selected) => { if (selected) focusRoom(name); });

  onIdleTextChange((idleText) => {
    setAnimsFromIdleText(idleText);
    repaintAnimGroups();
  });

  // 房间里的人会变（谁来谁走），隔几秒对一次；不然点「揉他的头」时还没有 id。
  void refreshHumans();
  setInterval(() => void refreshHumans(), 4000);
}

start();

/**
 * 一张卡片里的三组测试共用这个跑步器。
 *   idle → running ⇄ paused → idle
 * 同一时间只有一组在跑；开始另一组会先结束当前组。
 */
function createRunner(card, { send, connected, layout }) {
  const groups = [...card.querySelectorAll('.bot-group')];
  let active = null; // { kind, frames, interval, i, timer, section }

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
      // 跑完最后一项时 i 已经等于长度，取不到帧；显示最后一项、计数封顶。
      const index = Math.min(active.i, active.frames.length - 1);
      const done = Math.min(active.i + 1, active.frames.length);
      progress.querySelector('.run-label').textContent = describe(active.frames[index]);
      progress.querySelector('.run-count').textContent =
        done + ' / ' + active.frames.length + (paused ? ' · 已暂停' : '');
    }
  }

  function tick() {
    if (!active) return;
    if (active.i >= active.frames.length || !connected()) return stopAll();
    const frame = active.frames[active.i];
    const hold = intervalOf(frame, active.kind);
    send(frame);
    // 动作演到最后一刻才收，收掉后立刻起下一个。
    if (active.kind === 'anims') {
      pendingOff = setTimeout(() => send({ t: 'animOff' }), hold - 120);
    }
    active.i += 1;
    active.timer = setTimeout(tick, hold);
    paint();
  }

  function start(section) {
    stopAll();
    if (!connected()) return;
    const kind = section.dataset.kind;
    active = { kind, section, frames: WALKS[kind](layout()), i: 0, timer: null };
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

  let pendingOff = null; // animOff 的定时器，stopAll / 手动点击时都要清

  function stopAll() {
    if (!active) return;
    clearTimeout(active.timer);
    clearTimeout(pendingOff);
    // 动作被打断时收掉，不然熊会一直保持着上一个动作的姿势。
    if (active.kind === 'anims') send({ t: 'animOff' });
    active = null;
    paint();
  }

  /** 手动点了一个按钮：跑步器要是在跑，先停掉，不然帧会叠加。 */
  function interrupt() {
    if (active) stopAll();
    else clearTimeout(pendingOff);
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

/** 动作种类 → 中文名，从 ANIMS 表生成，不另维护一份。 */
const ANIM_LABELS = Object.fromEntries(ANIMS.map(([label, kind]) => [kind, label]));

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
  return ANIM_LABELS[frame.kind] || frame.kind;
}
