'use strict';

/**
 * 陪伴模式的线上协议。桌面端 net.rs 按这份格式收发，改字段前两边一起改。
 *
 * 方向  类型          字段
 * c→s   hello         {room, id, nickname, character, keyboardLayout}
 * c→s   state         {character, keyboardLayout}
 * c→s   op            {op}                      协作事件，广播 + 记进状态页
 *                                                （op / anim / touch / state 四类都会落事件流水）
 * c→s   anim          {kind, on}
 * c→s   animOff       {}                        测试入口用：结束当前动作
 * c→s   touch         {target, kind, x, y, on, to?}
 * c→s   watch         {}                        状态页订阅快照，不进房间
 * s→c   peer          {id, nickname, character, keyboardLayout}
 * s→c   peerState     {id, character, keyboardLayout}
 * s→c   peerOp        {id, op}
 * s→c   peerAnim      {id, kind, on}
 * s→c   peerTouch     {id, target, kind, x, y, on, to}
 * s→c   peerBye       {id}
 * s→c   snapshot      {data}                    给 watch 的
 *
 * 不存任何内容：state 只暂存在内存里，给后加入的一方补一次画面；进程重启即清空。
 */

/** 各字段的长度上限。中继不解释内容，只防单个客户端把内存撑爆。 */
const LIMITS = {
  room: 32,
  id: 64,
  nickname: 32,
  character: 8,
  keyboardLayout: 3,
  kind: 16,
  op: 40,
};

/** 待机动画的中文名。页面渲染「当前：…」和服务端记操作流水共用这一份措辞。 */
const IDLE_TEXT = {
  fishing: '在摸鱼',
  phone: '在偷偷玩手机',
  tea: '在喝茶',
  boba: '在喝珍珠奶茶',
  noodle: '在吃泡面',
  drumstick: '在啃鸡腿',
  cheekRub: '在揉脸',
  whistle: '在吹口哨',
  nosePick: '在抠鼻子',
  sleep: '趴着睡',
  stretch: '在伸懒腰',
  makeup: '在补妆',
  entrance: '刚进场',
  exit: '下班离场',
};

function clip(value, fallback, max) {
  return String(value ?? fallback).slice(0, max);
}

/**
 * 解析客户端的 hello。返回 null 表示不合法，调用方直接断开。
 * hello 必须是连接后的第一帧，且 room 不能为空。
 */
function parseHello(frame) {
  if (!frame || frame.t !== 'hello') return null;
  const room = typeof frame.room === 'string' ? frame.room.slice(0, LIMITS.room) : '';
  if (!room) return null;
  return {
    room,
    id: clip(frame.id, '', LIMITS.id),
    nickname: clip(frame.nickname, '对方', LIMITS.nickname),
    character: clip(frame.character, '一二', LIMITS.character),
    keyboardLayout: clip(frame.keyboardLayout, '87', LIMITS.keyboardLayout),
  };
}

/**
 * 把客户端的 state 帧整理成两份：
 *   member  —— 要写回成员记录的字段（character / keyboardLayout）
 *   forward —— 转给同房间其他人的 peerState 帧（JSON 文本）
 * character 缺省沿用原值；keyboardLayout 只有带了才更新。
 */
function applyState(frame, member) {
  const character = clip(frame.character, member.character, LIMITS.character);
  const keyboardLayout = frame.keyboardLayout
    ? clip(frame.keyboardLayout, member.keyboardLayout, LIMITS.keyboardLayout)
    : member.keyboardLayout;
  return {
    character,
    keyboardLayout,
    forward: JSON.stringify({ t: 'peerState', id: member.id, character, keyboardLayout }),
  };
}

/** touch 的坐标限制在 ±200，超出或非数字一律记 0。 */
function clampCoordinate(value) {
  return Number.isFinite(value) ? Math.max(-200, Math.min(200, value)) : 0;
}

module.exports = { IDLE_TEXT, LIMITS, applyState, clampCoordinate, clip, parseHello };
