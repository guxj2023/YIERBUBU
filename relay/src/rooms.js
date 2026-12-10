'use strict';

const { IDLE_TEXT } = require('./protocol');

/**
 * 房间与成员。纯内存，不落盘：中继重启等于所有房间清空，
 * 客户端有重连逻辑，会自己回来。
 */

const MAX_EVENTS = 40; // 每个成员在状态页保留的最近事件条数（同类会合并计数，不会刷屏）

let nextConnId = 1;

/** room -> Map(connId -> member) */
const rooms = new Map();

function memberCount() {
  let total = 0;
  for (const members of rooms.values()) total += members.size;
  return total;
}

/**
 * 加入房间。返回 { member, existing }：
 *   member   —— 新成员的记录（含 socket）
 *   existing —— 房间里已在的人，调用方负责给他们补 peer 帧
 */
function join(hello, socket, ip = '', region = '') {
  const connId = nextConnId++;
  if (!rooms.has(hello.room)) rooms.set(hello.room, new Map());
  const members = rooms.get(hello.room);
  // 同 id 重复加入：踢掉旧的。旧连接多半是僵尸（浏览器关了 socket 没 close、
  // 或者重建的镜像沿用了同一个 id），不踢的话房间里有两个人，后加入的收到
  // 两条 peer 帧，后一条覆盖前一条 —— 看到的角色取决于顺序。
  for (const [otherConnId, other] of members) {
    if (other.id === hello.id) {
      members.delete(otherConnId);
      try { other.socket.close(); } catch { /* 已经断了 */ }
    }
  }
  const member = {
    connId,
    room: hello.room,
    connectedAt: Date.now(),
    id: hello.id,
    nickname: hello.nickname,
    character: hello.character,
    keyboardLayout: hello.keyboardLayout,
    ip,
    region,
    /** 最近一次 state 帧（序列化好的 JSON），给后加入的人回放用。 */
    state: null,
    /** 最近的事件流水：键鼠 / 动作 / 手势 / 状态都往这里落。 */
    events: [],
    idle: null,
    socket,
  };
  members.set(connId, member);
  return { member, existing: [...members.values()].filter((m) => m !== member) };
}

/** 离开房间。返回要广播的 peerBye 帧（JSON 文本），房间不存在则返回 null。 */
function leave(room, connId) {
  const members = rooms.get(room);
  if (!members) return null;
  const member = members.get(connId);
  members.delete(connId);
  if (members.size === 0) rooms.delete(room);
  if (!member) return null;
  return JSON.stringify({ t: 'peerBye', id: member.id });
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
  if (last && last.kind === kind && last.text === text) {
    last.count = (last.count || 1) + 1;
    last.at = Date.now();
  } else {
    member.events.push({ kind, text, at: Date.now(), count: 1 });
    if (member.events.length > MAX_EVENTS) member.events.shift();
  }
}

/** 只描述"谁连着"，不含任何聊天或按键内容。 */
function snapshot(startedAt) {
  const list = [];
  for (const [name, members] of rooms) {
    list.push({
      room: name,
      members: [...members.values()].map((m) => ({
        id: m.id,
        nickname: m.nickname,
        character: m.character,
        keyboardLayout: m.keyboardLayout,
        ip: m.ip,
        region: m.region,
        connectedMs: Date.now() - m.connectedAt,
        events: m.events.map((e) => ({ kind: e.kind, text: e.text, at: e.at, count: e.count || 1 })),
        idle: m.idle,
      })),
    });
  }
  return {
    ok: true,
    /** 待机动作的中文名。页面不自带这份表，跟着服务端走就不会漂移。 */
    idleText: IDLE_TEXT,
    uptimeMs: Date.now() - startedAt,
    rooms: list.length,
    members: memberCount(),
    detail: list,
  };
}

module.exports = {
  broadcast,
  join,
  leave,
  memberCount,
  noteEvent,
  rooms,
  send,
  sendTo,
  snapshot,
};
