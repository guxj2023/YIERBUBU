'use strict';

const { LIFECYCLE, LIMITS } = require('./protocol');

/**
 * 房间与成员。纯内存，不落盘：中继重启等于所有房间清空，
 * 客户端有重连逻辑，会自己回来。
 */

const MAX_EVENTS = 40; // 每个成员在状态页保留的最近事件条数（同类会合并计数，不会刷屏）

let nextConnId = 1;

/** room -> Map(connId -> member)。只有在房间里的人在这里。 */
const rooms = new Map();
/**
 * connId -> member。**所有连着的客户端**，包括没加入房间的（`room` 为空）。
 * 房间只决定「协不协同」；只要 app 开着就会连上来，中继靠这张表统计谁在用。
 */
const online = new Map();

/** 在房间里的人数。 */
function memberCount() {
  let total = 0;
  for (const members of rooms.values()) total += members.size;
  return total;
}

/** 在线总数（含没加入房间的）。 */
function onlineCount() {
  return online.size;
}

/**
 * 断开一条连接（可能本来就在房间里，也可能只是在线）：从两张表里摘掉。
 * 返回它原本的 member（没有就 null）；调用方按 `member.room` 决定要不要广播 peerBye。
 */
function leave(connId) {
  const member = online.get(connId);
  if (!member) return null;
  online.delete(connId);
  if (member.room) {
    const members = rooms.get(member.room);
    if (members) {
      members.delete(connId);
      if (members.size === 0) rooms.delete(member.room);
    }
  }
  return member;
}

/**
 * 一条连接握手完成。返回 { member, existing, evicted }：
 *   member   —— 新成员的记录（含 socket）
 *   existing —— 同房间里已在的人，调用方负责给他们补 peer 帧
 *   evicted  —— 被同 id 新连接顶掉的旧成员，调用方按它们的 room 广播 peerBye
 *
 * `hello.room` 为空 = 只是在线，不加入任何房间：不进 rooms，也不收发房间帧。
 */
function join(hello, socket, ip = '', region = '') {
  const connId = nextConnId++;
  const member = {
    connId,
    room: '',
    connectedAt: Date.now(),
    id: hello.id,
    nickname: hello.nickname,
    character: hello.character,
    keyboardLayout: hello.keyboardLayout,
    hat: hello.hat || '',
    selection: hello.selection || null,
    headphones: hello.headphones || null,
    version: hello.version || '',
    preferences: hello.preferences || null,
    music: false,
    ip,
    region,
    /** 最近一次 state 帧（序列化好的 JSON），给后加入的人回放用。 */
    state: null,
    /** 最近的事件流水：键鼠 / 动作 / 手势 / 状态都往这里落。 */
    events: [],
    idle: null,
    socket,
  };
  // 同 id 重复上线：踢掉旧的。旧连接多半是僵尸（浏览器关了 socket 没 close，
  // 或者 app 重连时上一轮还没断）。不去的话在线人数会翻倍，房间里也会出现
  // 两个同 id 的人，后加入的收到两条 peer 帧、看到的角色取决于顺序。
  const evicted = [];
  if (member.id) {
    for (const [otherConnId, other] of online) {
      if (other.id !== member.id) continue;
      leave(otherConnId);
      evicted.push(other);
      try { other.socket.close(); } catch { /* 已经断了 */ }
    }
  }
  online.set(connId, member);
  if (!hello.room) return { member, existing: [], evicted };

  member.room = hello.room;
  if (!rooms.has(hello.room)) rooms.set(hello.room, new Map());
  const members = rooms.get(hello.room);
  members.set(connId, member);
  return { member, existing: [...members.values()].filter((m) => m !== member), evicted };
}

function send(member, frame) {
  if (member.socket.readyState === member.socket.OPEN) member.socket.send(frame);
}

function broadcast(room, exceptConnId, frame) {
  const members = rooms.get(room);
  if (!members) return;
  for (const [connId, member] of members) {
    if (connId !== exceptConnId) send(member, frame);
  }
}

/** 给所有在线客户端（含未加入房间）发同一帧，返回实际发送数。 */
function broadcastOnline(frame) {
  let sent = 0;
  for (const member of online.values()) {
    if (member.socket.readyState === member.socket.OPEN) {
      member.socket.send(frame);
      sent += 1;
    }
  }
  return sent;
}

/** 只投给房间里的某一个人。多对端下的触摸手势用：摸谁就只发给谁。 */
function sendTo(room, memberId, frame) {
  const members = rooms.get(room);
  if (!members) return;
  for (const member of members.values()) {
    if (member.id === memberId) {
      send(member, frame);
      return;
    }
  }
}

/**
 * 记一条事件。中继转发的每一类帧都要落流水，否则状态页只能看到键鼠。
 * 连续同类合并成计数，否则滚轮/移动一刷就把别的顶出窗口。
 */
function noteEvent(member, kind, text) {
  const last = member.events[member.events.length - 1];
  // 鼠标移动的文案带位移（"移动鼠标 +4,-2"），逐条不同 —— 按原文合并等于不合并，
  // 40 条窗口很快被它刷满，点击/动作全被挤掉，状态页上「保留几条」就忽多忽少。
  // 按前缀合并：只留一条「移动鼠标」，计数累加，文案更新成最近一次。
  const key = (e) => (e.kind === 'op' && e.text.startsWith('移动鼠标') ? '移动鼠标' : e.text);
  if (last && last.kind === kind && key(last) === key({ kind, text })) {
    last.count = (last.count || 1) + 1;
    last.at = Date.now();
    last.text = text;
    // 位置也挪到最后：这样数组顺序 == 「最近活动」顺序（旧 → 新），前端直接正序渲染，
    // 不用再按 at 排序（同一毫秒内的事件按 at 排不准）。
    member.events.pop();
    member.events.push(last);
  } else {
    member.events.push({ kind, text, at: Date.now(), count: 1 });
    if (member.events.length > MAX_EVENTS) member.events.shift();
  }
}

// 优先使用发起者的名称。测试员和镜像不登记目录，借用同房间客户端的文案。
function actionText(member, kind, roomActions) {
  if (LIFECYCLE.has(kind)) return LIFECYCLE.get(kind);
  let action = member.actions?.get(kind) ?? roomActions?.get(kind);
  if (!action && !roomActions) {
    for (const peer of rooms.get(member.room)?.values() ?? []) {
      action = peer.actions?.get(kind);
      if (action) break;
    }
  }
  return action ? '在' + action.label : '动作 ' + kind;
}

/**
 * 给管理员工作台的快照：谁连着、在演什么、最近事件流水（含 ip / region）。
 * `notes` 是管理员给 id 写的备注表（id -> {note, updatedAt}），随快照下发，
 * 工作台不用再单独拉一次。
 */
function snapshot(startedAt, version, notes = {}) {
  const list = [];
  for (const [name, members] of rooms) {
    const actions = new Map();
    for (const member of members.values()) {
      for (const [kind, action] of member.actions || []) {
        const first = actions.get(kind);
        if (!first) {
          if (actions.size < LIMITS.actions) actions.set(kind, action);
        } else if (!first.character && action.character) {
          // 旧版先入房时可以补齐角色标记，保留首份名称和时长，不修改连接原始目录。
          actions.set(kind, { ...first, character: action.character });
        }
      }
    }
    list.push({
      room: name,
      actions: [...actions.values()],
      members: [...members.values()].map((m) => ({
        id: m.id,
        nickname: m.nickname,
        character: m.character,
        keyboardLayout: m.keyboardLayout,
        hat: m.hat || '',
        selection: m.selection || null,
        headphones: m.headphones || null,
        version: m.version || '',
        preferences: m.preferences || null,
        music: m.music === true,
        ip: m.ip,
        region: m.region,
        connectedMs: Date.now() - m.connectedAt,
        events: m.events.map((e) => ({ kind: e.kind, text: e.text, at: e.at, count: e.count || 1 })),
        idle: m.idle && { ...m.idle, text: actionText(m, m.idle.kind, actions) },
      })),
    });
  }
  // 只在线、没加入房间的人：没有事件流水，也不参与任何转发。
  const lobby = [...online.values()]
    .filter((m) => !m.room)
    .map((m) => ({
      id: m.id,
      nickname: m.nickname,
      character: m.character,
      keyboardLayout: m.keyboardLayout,
      hat: m.hat || '',
      selection: m.selection || null,
      headphones: m.headphones || null,
      version: m.version || '',
      preferences: m.preferences || null,
      music: m.music === true,
      ip: m.ip,
      region: m.region,
      connectedMs: Date.now() - m.connectedAt,
      idle: m.idle,
    }));
  return {
    ok: true,
    /** 版本号和启动时间跟着快照下发，工作台右上角直接显示，不用再单独问 /health。 */
    version,
    startedAt: new Date(startedAt).toISOString(),
    uptimeMs: Date.now() - startedAt,
    rooms: list.length,
    /** 在线总数（含未加入房间的）。 */
    online: onlineCount(),
    /** 在房间里的人数。 */
    members: memberCount(),
    detail: list,
    lobby,
    notes,
  };
}

module.exports = {
  actionText,
  broadcast,
  broadcastOnline,
  join,
  leave,
  memberCount,
  noteEvent,
  onlineCount,
  rooms,
  send,
  sendTo,
  snapshot,
};
