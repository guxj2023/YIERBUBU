'use strict';

/**
 * 帧分发：一条连接从 hello 到断开的全部生命周期。
 * 协议字段见 protocol.js，房间操作见 rooms.js，这里只做路由。
 *
 * 每种帧一个 handler，收到什么查什么。新加帧只动 HANDLERS，
 * 不碰连接生命周期。
 */

const { IDLE_TEXT, applyState, clampCoordinate, clip, parseHello } = require('./protocol');
const {
  broadcast, join, leave, noteEvent, rooms, send, sendTo, snapshot: roomSnapshot,
} = require('./rooms');

/** 成员在 peer 帧里的样子。 */
function viewOf(member) {
  return {
    id: member.id,
    nickname: member.nickname,
    character: member.character,
    keyboardLayout: member.keyboardLayout,
  };
}

/** 握手后的帧处理器。参数是 (member, frame)，member 已在房间里。 */
const HANDLERS = {
  // 配列必须转过去 —— 对方窗口要按**我的**配列画键盘，否则我按下的键
  // 在对方画面上会落在错误的位置（104 的第 1 个数字键 vs 87 的）。
  state(member, frame) {
    const { character, keyboardLayout, forward } = applyState(frame, member);
    // 只记变化：握手那条不算「切换」。
    if (member.character !== character) noteEvent(member, 'state', `换成了${character}`);
    if (member.keyboardLayout !== keyboardLayout) noteEvent(member, 'state', `配列换成${keyboardLayout}`);
    member.character = character;
    member.keyboardLayout = keyboardLayout;
    member.state = forward;
    broadcast(member.room, member.connId, forward);
  },

  // 不含字符内容，对方桌宠只拿它做动画反馈，不会模拟真实按键。
  op(member, frame) {
    const op = clip(frame.op, '', 40);
    broadcast(member.room, member.connId, JSON.stringify({ t: 'peerOp', id: member.id, op }));
    noteEvent(member, 'op', op);
  },

  // 只传「种类 + 起/止」，接收端按本机时钟起算。
  anim(member, frame) {
    const kind = clip(frame.kind, '', 16);
    const on = Boolean(frame.on);
    const special = kind === 'entrance' || kind === 'exit';
    // 不认识的 kind 丢帧并落一条可见的事件 —— 上游加了动作、中继没跟上时，
    // 状态页会直接显示「未知动作 xxx」，而不是静默吞掉。
    if (!special && !IDLE_TEXT[kind]) {
      noteEvent(member, 'anim', `未知动作 ${kind}`);
      return;
    }
    // ms 只在手动触发的长动作上出现。原样透传 —— 由两端自己决定怎么用，
    // 中继不该替它们判断时长。
    const ms = Number.isFinite(Number(frame.ms)) && Number(frame.ms) > 0
      ? Math.min(Math.round(Number(frame.ms)), 60_000)
      : null;
    broadcast(member.room, member.connId, JSON.stringify({ t: 'peerAnim', id: member.id, kind, on, ms }));
    member.idle = on && !special ? { kind, at: Date.now() } : null;
    // 动作只持续几秒，光靠 idle 一闪就没了。开始时往流水里落一条。
    if (on && IDLE_TEXT[kind]) noteEvent(member, 'anim', IDLE_TEXT[kind]);
  },

  animOff(member) {
    if (!member.idle) return;
    broadcast(member.room, member.connId, JSON.stringify({
      t: 'peerAnim', id: member.id, kind: member.idle.kind, on: false,
    }));
    member.idle = null;
  },

  touch(member, frame) {
    const target = frame.target === 'peer' ? 'peer' : 'self';
    const kind = frame.kind === 'pinch' ? 'pinch' : 'rub';
    const to = typeof frame.to === 'string' ? frame.to.slice(0, 40) : null;
    const out = JSON.stringify({
      t: 'peerTouch',
      id: member.id,
      target,
      kind,
      x: clampCoordinate(Number(frame.x)),
      y: clampCoordinate(Number(frame.y)),
      on: Boolean(frame.on),
      to,
    });
    // 一次手势会连着发好几帧（按下 + 移动），只在这一下刚开始时落一条。
    member.touching ||= {};
    const touchKey = `${kind}:${target}`;
    if (frame.on) {
      if (!member.touching[touchKey]) {
        noteEvent(member, 'touch', `${kind === 'pinch' ? '捏脸' : '揉头'}（${target === 'peer' ? '对方' : '自己'}）`);
        member.touching[touchKey] = true;
      }
    } else {
      delete member.touching[touchKey];
    }
    // 带 to 就只投给这一个人（多对端下摸谁是谁），不带才广播。
    if (to) sendTo(member.room, to, out);
    else broadcast(member.room, member.connId, out);
  },
};

/** 这些帧会改成员状态，处理后要给状态页推快照。 */
const MUTATING = new Set(['op', 'anim', 'animOff', 'touch', 'state']);

/** 镜像订阅者要的是原始帧：把客户端发来的帧原样再转一份（补上发送者 id）。 */
function mirror(frameWatchers, member, frame) {
  if (!frameWatchers?.size) return;
  const out = JSON.stringify({ ...frame, id: member.id });
  for (const socket of frameWatchers) {
    if (socket.readyState === socket.OPEN) socket.send(out);
  }
}

/**
 * 给一条 WebSocket 挂上帧处理。
 *   onChange  —— 房间成员或操作流水变了，调用方据此推快照给状态页
 *   startedAt —— 服务启动时间，算 uptime 用
 */
function attach(socket, { onChange, onWatch, onFrames, frameWatchers, startedAt, clientIp, clientRegion }) {
  let member = null;

  function drop() {
    if (!member) return;
    const { room, connId } = member;
    member = null;
    const bye = leave(room, connId);
    if (bye) broadcast(room, connId, bye);
    onChange();
  }

  function handshake(frame) {
    const hello = parseHello(frame);
    if (!hello) return socket.close();
    const created = join(hello, socket, clientIp, clientRegion);
    member = created.member;
    // 新来的先拿到房间里已在的人，以及他们最后一次状态。
    for (const other of created.existing) {
      send(member, JSON.stringify({ t: 'peer', ...viewOf(other) }));
      if (other.state) send(member, other.state);
    }
    broadcast(member.room, member.connId, JSON.stringify({ t: 'peer', ...viewOf(member) }));
    onChange();
  }

  socket.on('message', (data) => {
    let frame;
    try {
      frame = JSON.parse(data.toString());
    } catch {
      return;
    }

    // 状态页连上来只订阅快照，不握手进房间，不会被当成桌宠成员。
    // frames:true 的话再把房间里的原始帧也转一份（镜像测试用）。
    if (frame.t === 'watch') {
      if (frame.frames) onFrames?.(socket);
      else onWatch?.(socket);
      socket.send(JSON.stringify({ t: 'snapshot', data: roomSnapshot(startedAt) }));
      return;
    }

    if (!member) {
      handshake(frame);
      return;
    }

    const handler = HANDLERS[frame.t];
    if (!handler) return;
    mirror(frameWatchers, member, frame);
    handler(member, frame);
    if (MUTATING.has(frame.t)) onChange();
  });

  socket.on('close', drop);
  socket.on('error', drop);
}

module.exports = { attach };
