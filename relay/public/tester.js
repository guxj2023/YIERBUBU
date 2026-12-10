// 测试入口：模拟虚拟用户向中继发帧，桌宠端会把它当成真人。
// 每个虚拟用户一条独立 WebSocket，走和真实客户端完全一样的帧：
// hello → state → op / anim。

import { CHARACTERS, LAYOUTS, LAYOUT_KEYS, escapeHtml, sharecode, socketUrl } from './shared.js';
import { createMirrorBot } from './mirror.js';
import { createPeer, testerPanels } from './peerCard.js';
import { onIdleTextChange } from './status.js';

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

// 房间里那个真人（不是虚拟用户）。摸对方要指名投给他，否则会广播给所有人。
let peerTarget = null;

async function refreshPeerTarget() {
  try {
    const res = await fetch('/status?sharecode=' + encodeURIComponent(sharecode()), { cache: 'no-store' });
    const data = await res.json();
    const room = (data.detail || []).find((item) => item.room === (T.room.value.trim() || 'yierbubu'));
    const human = (room?.members || []).find((member) => member.id && !member.id.startsWith('bot-'));
    peerTarget = human?.id ?? null;
  } catch {
    peerTarget = null;
  }
}

/** 一段手势。摸对方时带上 to，没找到人就退回广播。 */
function gestureFrames(kind, target) {
  const to = target === 'peer' ? peerTarget ?? undefined : undefined;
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

const T = {
  room: document.getElementById('t-room'),
  add: document.getElementById('t-add'),
  mirror: document.getElementById('t-mirror'),
  bots: document.getElementById('s-bots'),
  list: document.getElementById('t-bots'),
};

function refreshGlobal() {
  T.bots.textContent = bots.size;
}

/** 最后一个虚拟用户退出后，把空状态引导放回来。 */
function restoreEmpty() {
  if (bots.size === 0) {
    T.list.innerHTML = document.getElementById('tpl-empty')?.innerHTML ?? '';
  }
}


/** 一个测试员：公共骨架 + 四组测试按钮。 */
function createBot() {
  const seq = ++botSeq;
  const id = 'bot-' + seq;
  const peer = createPeer({
    id,
    list: T.list,
    extraHtml: testerPanels(KEY_OPS, MOUSE_OPS, GESTURES, ANIMS),
    prefix: '测试员',
    seq,
  });
  bots.set(id, peer);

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
  };
  peer.onConnected = () => void refreshPeerTarget();
  peer.onRemove = () => {
    runner.stopAll();
    bots.delete(id);
    runners.delete(id);
    refreshGlobal();
    restoreEmpty();
  };
  peer.onReconnect = () => runner.stopAll();

  peer.el.querySelectorAll('[data-op]').forEach((b) => {
    b.addEventListener('click', () => { runner.interrupt(); botSend({ t: 'op', op: b.dataset.op }); });
  });
  bindAnimButtons(peer, runner);
  peer.el.querySelectorAll('[data-gesture]').forEach((b) => {
    b.addEventListener('click', () => {
      runner.interrupt();
      void refreshPeerTarget().then(() => {
        const frames = gestureFrames(b.dataset.gesture, b.dataset.gestureTarget);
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

function start() {
  // 默认房间码和桌宠客户端的 DEFAULT_ROOM 保持一致。
  // 以前默认取 sharecode，结果虚拟用户和真桌宠进了两个房间，互相看不见。
  T.room.value = 'yierbubu';
  restoreEmpty();

  // 新建是一个入口，两种类型。空状态的两个按钮和标题栏的 ＋ 弹层走同一套。
  const addBot = () => { closeAddPop(); createBot(); };
  const addMirror = () => {
    closeAddPop();
    createMirrorBot({
      list: T.list,
      roomInput: T.room,
      bots,
      seq: ++botSeq,
      onEmpty: restoreEmpty,
      refreshGlobal,
    });
  };
  const closeAddPop = () => { document.getElementById('add-pop').hidden = true; };
  T.add.addEventListener('click', (event) => {
    event.stopPropagation();
    const pop = document.getElementById('add-pop');
    pop.hidden = !pop.hidden;
  });
  document.addEventListener('click', closeAddPop);
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeAddPop(); });
  document.getElementById('add-pop').addEventListener('click', (event) => {
    event.stopPropagation();
    const kind = event.target.closest('[data-add]')?.dataset.add;
    if (kind === 'bot') addBot();
    if (kind === 'mirror') addMirror();
  });
  // 空状态里的两个按钮
  T.list.addEventListener('click', (event) => {
    const kind = event.target.closest('[data-add]')?.dataset.add;
    if (kind === 'bot') addBot();
    if (kind === 'mirror') addMirror();
  });
  onIdleTextChange((idleText) => {
    setAnimsFromIdleText(idleText);
    repaintAnimGroups();
  });

  // 目标成员会变（谁来谁走），隔几秒对一次；不然点"揉他的头"时还没有 id。
  void refreshPeerTarget();
  setInterval(() => void refreshPeerTarget(), 4000);

  // 房间码是"这一栏虚拟用户"的，改了就把在线的整体搬过去。
  // 用 change 不用 input：敲到一半的字符不能触发重连。
  T.room.addEventListener('change', () => {
    const next = T.room.value.trim() || 'yierbubu';
    for (const bot of bots.values()) {
      if (bot.socket?.readyState === 1) bot.reconnect(next);
    }
  });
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
