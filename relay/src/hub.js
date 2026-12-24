'use strict';

/**
 * 帧分发：一条连接从 hello 到断开的全部生命周期。
 * 协议字段见 protocol.js，房间操作见 rooms.js，这里只做路由。
 *
 * 每种帧一个 handler，收到什么查什么。新加帧只动 HANDLERS，
 * 不碰连接生命周期。
 */

const { IDLE_TEXT, LIMITS, applyState, clampCoordinate, clip, isActionId, parseActionCatalog, parseHello } = require('./protocol');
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
    // 帽子、耳机跟身份一起发：新成员第一帧 peer 就带全，别等对方下一次 state 才补上。
    ...(member.hat ? { hat: member.hat } : {}),
    ...(member.selection ? { selection: member.selection } : {}),
    ...(member.headphones ? { headphones: member.headphones } : {}),
    // 听歌状态也随身份帧带上：新成员第一帧 peer 就能看到对方在听歌。
    ...(member.music ? { music: true } : {}),
  };
}

/**
 * 动作帧是独立于 state 的。客户端如果在动作进行中广播过 state（改帽子/配列等），
 * 中继里存的「最后一帧 state」会带着旧的 anim:on；动作结束后必须把它摘掉，
 * 否则之后新进房间的人会收到一份带旧动作的快照，看到对端永远停在那个动作上。
 * 新人的动作回放统一走 lastAnim（带剩余时长），所以这里直接删掉 anim 字段。
 */
function dropStoredAnim(member) {
  if (!member.state || !member.state.includes('"anim"')) return;
  try {
    const state = JSON.parse(member.state);
    if (state && typeof state === 'object' && 'anim' in state) {
      delete state.anim;
      member.state = JSON.stringify(state);
    }
  } catch { /* 坏帧当没有 */ }
}

const isAway = kind => kind === 'cellExperiment' || kind === 'sleep';

/** 握手后的帧处理器。参数是 (member, frame)，member 已在房间里。 */
const HANDLERS = {
  // 配列必须转过去 —— 对方窗口要按**我的**配列画键盘，否则我按下的键
  // 在对方画面上会落在错误的位置（104 的第 1 个数字键 vs 87 的）。
  state(member, frame) {
    const { character, keyboardLayout, hat, selection, headphones, music, preferences, anim, forward } = applyState(frame, member);
    // 只记变化：握手那条不算「切换」。
    if (member.character !== character) noteEvent(member, 'state', `换成了${character}`);
    if (member.keyboardLayout !== keyboardLayout) noteEvent(member, 'state', `配列换成${keyboardLayout}`);
    const wasWearing = member.headphones?.on === true;
    const isWearing = headphones?.on === true;
    if (wasWearing !== isWearing) noteEvent(member, 'state', isWearing ? '戴上了耳机' : '摘下耳机');
    if ((member.music === true) !== music) noteEvent(member, 'state', music ? '开始听歌' : '停止听歌');
    member.character = character;
    member.keyboardLayout = keyboardLayout;
    member.hat = hat;
    member.selection = selection;
    member.headphones = headphones;
    member.music = music;
    member.preferences = preferences;
    member.state = forward;
    // 重连时只有状态快照，按已播放时间恢复长动作的起点。
    if (anim?.on && isAway(anim.kind) && anim.ms == null) {
      member.idle = { kind: anim.kind, at: Date.now() - (anim.elapsed ?? 0) };
    }
    broadcast(member.room, member.connId, forward);
  },

  // 不含字符内容，对方桌宠只拿它做动画反馈，不会模拟真实按键。
  op(member, frame) {
    const op = clip(frame.op, '', 40);
    broadcast(member.room, member.connId, JSON.stringify({ t: 'peerOp', id: member.id, op }));
    // 松开帧只用来让对端抬手，不记进操作流水（流水只记按下的那一下）。
    if (!op.startsWith('松开')) noteEvent(member, 'op', op);
  },

  // 只传「种类 + 起/止」，接收端按本机时钟起算。
  // kind 可以是内置待机/进场离场，也可以是外部角色包的时间线动作 id。
  anim(member, frame) {
    const kind = frame.kind;
    const on = Boolean(frame.on);
    const special = kind === 'entrance' || kind === 'exit';
    // 不认识的 kind 丢帧并落一条可见的事件 —— 上游加了动作、中继没跟上时，
    // 状态页会直接显示「未知动作 xxx」，而不是静默吞掉。
    // 外部角色包的动作 id 走安全标识符校验后透传，和内置动作共用同一帧。
    if (!isActionId(kind)) {
      const name = typeof kind === 'string' ? kind.slice(0, LIMITS.animKind) : '';
      noteEvent(member, 'anim', `未知动作 ${name}`);
      return;
    }
    const label = Object.hasOwn(IDLE_TEXT, kind) ? IDLE_TEXT[kind] : '';
    // 有截止时间的动作可以带 ms。原样透传 —— 由两端自己决定怎么用，
    // 中继不该替它们判断时长。
    const ms = Number.isFinite(Number(frame.ms)) && Number(frame.ms) > 0
      ? Math.min(Math.round(Number(frame.ms)), 60_000)
      : null;
    // 对方窗口右键菜单「叠叠乐」：对对方角色触发的动作，只定向投给目标本人，
    // 让他的主窗像本机触发一样演（主窗会广播 anim 回来，发起方的对方窗口跟着出画面）。
    // 不记发起方的 idle / lastAnim —— 发起方自己的主窗并没有在演。
    const to = frame.to;
    if (to != null || frame.target === 'peer') {
      if (on && to) {
        sendTo(member.room, to, JSON.stringify({ t: 'peerAnim', id: member.id, kind, on: true, ms, target: 'peer' }));
        noteEvent(member, 'anim', `对对方：${label || kind}`);
      }
      return;
    }
    // 只有本人的有效状态变化才清除旧快照。定向请求不改变发送者。
    dropStoredAnim(member);
    broadcast(member.room, member.connId, JSON.stringify({ t: 'peerAnim', id: member.id, kind, on, ms }));
    member.idle = on && !special ? { kind, at: Date.now() } : null;
    // 记「他正在演什么」，中途进来的人靠它补一帧。
    // 只信 state 不够：虚拟用户根本不发 state。
    member.lastAnim = on ? { kind, ms, at: Date.now() } : null;
    // 动作只持续几秒，光靠 idle 一闪就没了。开始时往流水里落一条。
    if (on) noteEvent(member, 'anim', label || `动作 ${kind}`);
  },

  animOff(member) {
    dropStoredAnim(member);
    if (!member.idle) return;
    member.lastAnim = null;
    broadcast(member.room, member.connId, JSON.stringify({
      t: 'peerAnim', id: member.id, kind: member.idle.kind, on: false,
    }));
    member.idle = null;
  },

  touch(member, frame) {
    const target = frame.target === 'peer' ? 'peer' : 'self';
    const kind = frame.kind === 'pinch' ? 'pinch' : 'rub';
    const to = frame.to ?? null;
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
function attach(socket, { onChange, onWatch, onFrames, onInputStats, readNotes, frameWatchers, startedAt, version, clientIp, clientRegion, admin }) {
  let member = null;

  function drop() {
    if (!member) return;
    const { room, connId } = member;
    member = null;
    const gone = leave(connId);
    // 只有在房间里的人离开才需要告诉同房间的人；单纯在线的人走了没人关心。
    if (gone && gone.room) {
      broadcast(gone.room, connId, JSON.stringify({ t: 'peerBye', id: gone.id }));
    }
    onChange();
  }

  function handshake(frame) {
    const hello = parseHello(frame);
    if (!hello) return socket.close();
    const created = join(hello, socket, clientIp, clientRegion);
    member = created.member;
    // 被同 id 新连接顶掉的旧成员：如果它本来在房间里，得让房间里的人把它收掉。
    for (const other of created.evicted) {
      if (!other.room) continue;
      broadcast(other.room, other.connId, JSON.stringify({ t: 'peerBye', id: other.id }));
    }
    // 只是在线（没进房间）：什么都不用发，也收不到房间帧。
    if (!member.room) {
      onChange();
      return;
    }
    // 新来的先拿到房间里已在的人，以及他们最后一次状态。
    for (const other of created.existing) {
      send(member, JSON.stringify({ t: 'peer', ...viewOf(other) }));
      let stateCarriesAnim = false;
      if (other.state) {
        let wire = other.state;
        // 桌面客户端的 state 里已经带 anim 了，别补第二遍（会打断正在演的动作）。
        try {
          const saved = JSON.parse(wire);
          stateCarriesAnim = Boolean(saved.anim);
          if (saved.anim?.on && isAway(saved.anim.kind) && saved.anim.ms == null && other.idle?.kind === saved.anim.kind) {
            saved.anim.elapsed = Math.max(0, Date.now() - other.idle.at);
            wire = JSON.stringify(saved);
          }
        } catch { /* 坏帧就当没有 */ }
        send(member, wire);
      }
      if (other.lastAnim && !stateCarriesAnim) {
        // 手动动作带 ms：补的是**剩余时长**，不是原始时长，
        // 否则中途进来的人会看到一个已经演完却还在演的动作。
        // elapsed 一起带上：接收端照它对齐姿态进度（叠叠乐的转头不会从头重播）。
        const { kind, ms, at } = other.lastAnim;
        const elapsed = ms || isAway(kind) ? Math.max(0, Date.now() - at) : null;
        const remaining = ms ? Math.max(0, ms - elapsed) : null;
        send(member, JSON.stringify({ t: 'peerAnim', id: other.id, kind, on: true, ms: remaining, elapsed }));
      }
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

    if (!frame || typeof frame.t !== 'string') {
      if (!member) socket.close();
      return;
    }
    // 状态页连上来只订阅快照，不握手进房间，不会被当成桌宠成员。
    // frames:true 的话再把房间里的原始帧也转一份（镜像测试用）。
    if (frame.t === 'watch') {
      // 快照包括成员 IP、归属地、操作流水和镜像原始帧，仅限已通过鉴权的连接。
      if (admin !== true) {
        socket.send(JSON.stringify({ t: 'error', error: 'admin required' }));
        socket.close(4401, 'admin required');
        return;
      }
      if (frame.frames) onFrames?.(socket);
      else onWatch?.(socket);
      socket.send(JSON.stringify({ t: 'snapshot', data: roomSnapshot(startedAt, version, readNotes?.()) }));
      return;
    }

    if (!member) {
      handshake(frame);
      return;
    }

    // 大厅和房间共用同一个日榜。汇总不进入房间广播、操作流水或镜像。
    if (frame.t === 'inputStats') {
      if (socket.readyState === socket.OPEN) onInputStats?.(member, frame.stats);
      return;
    }

    // 没进房间 = 只是在线：操作/动作/手势一律不转发、也不落流水。
    // （房间只决定协不协同；在线状态本身由 rooms.js 的 online 表统计。）
    if (!member.room) return;

    // 目录只供本房间工作台使用，不广播给桌宠或镜像。
    if (frame.t === 'actionCatalog') {
      member.actions = parseActionCatalog(frame.actions);
      onChange();
      return;
    }
    if (!Object.hasOwn(HANDLERS, frame.t)) return;
    const handler = HANDLERS[frame.t];
    // 收件人 ID 必须完整匹配。截断会误投给同前缀成员，空串也不能当广播。
    if ((frame.t === 'touch' || frame.t === 'anim') && frame.to != null) {
      if (typeof frame.to !== 'string' || !frame.to.trim() || frame.to.length > LIMITS.id) return;
    }
    mirror(frameWatchers, member, frame);
    handler(member, frame);
    if (MUTATING.has(frame.t)) onChange();
  });

  socket.on('close', drop);
  socket.on('error', drop);
}

module.exports = { attach };
