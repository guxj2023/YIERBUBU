'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { attach } = require('../src/hub');
const { broadcastOnline, snapshot } = require('../src/rooms');

/** 假 socket：只需要 hub / rooms 用到的几个成员。 */
function fakeSocket() {
  const handlers = {};
  return {
    OPEN: 1,
    readyState: 1,
    sent: [],
    on(event, callback) { handlers[event] = callback; },
    send(raw) { this.sent.push(JSON.parse(raw)); },
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      handlers.close?.();
    },
    emit(frame) {
      handlers.message?.(Buffer.from(JSON.stringify(frame)));
    },
    frames() { return this.sent.splice(0); },
  };
}

function connect(socket) {
  attach(socket, { onChange() {}, startedAt: Date.now() });
  return socket;
}

let seq = 0;
function freshRoom() {
  seq += 1;
  return `t-${process.pid}-${Date.now()}-${seq}`;
}

const baseState = {
  t: 'state',
  character: '一二',
  keyboardLayout: '87',
  hat: 'none',
  selection: { packId: 'builtin', memberId: 'yier' },
  idle: null,
};

test('动作进行中存下的 state 快照，在动作结束后不再把旧动作带给新进房间的人', () => {
  const room = freshRoom();
  const alice = connect(fakeSocket());
  alice.emit({ t: 'hello', room, id: 'alice', nickname: 'A', character: '一二', keyboardLayout: '87' });
  // 动作进行中广播了一次 state（例如改了帽子），快照里带着 anim:on。
  alice.emit({ ...baseState, anim: { kind: 'fishing', on: true, ms: 5000 } });
  // 动作结束：旧客户端只发 anim off，不补 state。
  alice.emit({ t: 'anim', kind: 'fishing', on: false });

  const bob = connect(fakeSocket());
  bob.emit({ t: 'hello', room, id: 'bob', nickname: 'B', character: '一二', keyboardLayout: '87' });
  const frames = bob.frames();
  const peerState = frames.find((f) => f.t === 'peerState' && f.id === 'alice');
  assert.ok(peerState, '新人应该收到 alice 的 peerState');
  assert.equal(peerState.anim, undefined, '旧动作不应留在 state 快照里');
  assert.ok(!frames.some((f) => f.t === 'peerAnim' && f.kind === 'fishing' && f.on), '动作已结束，不应补发 on 帧');
});

test('动作进行中新进房间的人通过 lastAnim 拿到带剩余时长的当前动作', () => {
  const room = freshRoom();
  const alice = connect(fakeSocket());
  alice.emit({ t: 'hello', room, id: 'alice', nickname: 'A', character: '一二', keyboardLayout: '87' });
  alice.emit({ ...baseState, anim: { kind: 'fishing', on: true, ms: 5000 } });
  alice.emit({ t: 'anim', kind: 'fishing', on: true, ms: 5000 });

  const bob = connect(fakeSocket());
  bob.emit({ t: 'hello', room, id: 'bob', nickname: 'B', character: '一二', keyboardLayout: '87' });
  const frames = bob.frames();
  const peerState = frames.find((f) => f.t === 'peerState' && f.id === 'alice');
  assert.ok(peerState);
  assert.equal(peerState.anim, undefined);
  const anim = frames.find((f) => f.t === 'peerAnim' && f.id === 'alice' && f.kind === 'fishing');
  assert.ok(anim, '新人应收到当前动作');
  assert.equal(anim.on, true);
  assert.ok(anim.ms > 0 && anim.ms <= 5000, 'ms 应为剩余时长');
  assert.ok(anim.elapsed >= 0 && anim.elapsed <= 5000, 'elapsed 应为已演时长，供接端对齐进度');
});

test('叠叠乐动作：中继认识 headStack，转发给同房间的人并写进快照和事件流水', () => {
  const room = freshRoom();
  const alice = connect(fakeSocket());
  const bob = connect(fakeSocket());
  alice.emit({ t: 'hello', room, id: 'alice', nickname: 'A', character: '一二', keyboardLayout: '87' });
  bob.emit({ t: 'hello', room, id: 'bob', nickname: 'B', character: '一二', keyboardLayout: '87' });
  alice.frames();
  bob.frames();

  alice.emit({ t: 'anim', kind: 'headStack', on: true });
  const got = bob.frames();
  const anim = got.find((f) => f.t === 'peerAnim' && f.kind === 'headStack');
  assert.ok(anim, '应转发 headStack 动作帧');
  assert.equal(anim.on, true);

  const snap = snapshot(Date.now(), '0.0.0');
  assert.equal(snap.idleText.headStack, '在玩叠叠乐');
  const member = snap.detail.find((item) => item.room === room)?.members.find((m) => m.id === 'alice');
  assert.equal(member?.idle?.kind, 'headStack');
  assert.ok(member?.events.some((e) => e.text === '在玩叠叠乐'), '事件流水应使用中文名而不是「未知动作」');
});

test('喝可乐 / 吃饼干：中继认识新动作并写进快照和事件流水', () => {
  const room = freshRoom();
  const alice = connect(fakeSocket());
  const bob = connect(fakeSocket());
  alice.emit({ t: 'hello', room, id: 'alice', nickname: 'A', character: '一二', keyboardLayout: '87' });
  bob.emit({ t: 'hello', room, id: 'bob', nickname: 'B', character: '一二', keyboardLayout: '87' });
  alice.frames();
  bob.frames();

  for (const [kind, label] of [['cola', '在喝可乐'], ['cookie', '在吃饼干']]) {
    alice.emit({ t: 'anim', kind, on: true });
    const anim = bob.frames().find((f) => f.t === 'peerAnim' && f.kind === kind);
    assert.ok(anim, `应转发 ${kind} 动作帧`);
    const snap = snapshot(Date.now(), '0.0.0');
    assert.equal(snap.idleText[kind], label);
    const member = snap.detail.find((item) => item.room === room)?.members.find((m) => m.id === 'alice');
    assert.ok(member?.events.some((e) => e.text === label), `${kind} 事件流水应使用中文名`);
  }
});

test('对对方触发的动作只定向投给目标，不广播，也不把发起方记成在演', () => {
  const room = freshRoom();
  const alice = connect(fakeSocket());
  const bob = connect(fakeSocket());
  const charlie = connect(fakeSocket());
  for (const [socket, id] of [[alice, 'alice'], [bob, 'bob'], [charlie, 'charlie']]) {
    socket.emit({ t: 'hello', room, id, nickname: id, character: '一二', keyboardLayout: '87' });
  }
  alice.frames(); bob.frames(); charlie.frames();

  alice.emit({ t: 'anim', kind: 'headStack', on: true, ms: null, to: 'bob', target: 'peer' });
  const got = bob.frames().find((f) => f.t === 'peerAnim' && f.kind === 'headStack');
  assert.ok(got, '目标应收到定向动作');
  assert.equal(got.target, 'peer', '帧里要带 target=peer，接收端据此投给主窗');
  assert.equal(got.on, true);
  assert.equal(got.ms, null);
  assert.ok(!charlie.frames().some((f) => f.t === 'peerAnim'), '其他成员不应收到');
  const snap = snapshot(Date.now(), '0.0.0');
  const member = snap.detail.find((item) => item.room === room)?.members.find((m) => m.id === 'alice');
  assert.equal(member?.idle ?? null, null, '发起方自己不算在演');
});

test('外部角色包动作 id 透传，不合法标识符丢帧并记事件', () => {
  const room = freshRoom();
  const alice = connect(fakeSocket());
  const bob = connect(fakeSocket());
  alice.emit({ t: 'hello', room, id: 'alice', nickname: 'A', character: '一二', keyboardLayout: '87' });
  bob.emit({ t: 'hello', room, id: 'bob', nickname: 'B', character: '一二', keyboardLayout: '87' });
  alice.frames();
  bob.frames();

  alice.emit({ t: 'anim', kind: 'hold_pose', on: true, ms: 900 });
  alice.emit({ t: 'anim', kind: 'bad id!', on: true });
  const got = bob.frames();
  assert.ok(got.some((f) => f.t === 'peerAnim' && f.kind === 'hold_pose' && f.on === true));
  assert.ok(!got.some((f) => f.kind === 'bad id!'));
});

test('推送更新帧：广播给所有在线客户端（含未加入房间），返回发送数', () => {
  const room = freshRoom();
  const inRoom = connect(fakeSocket());
  const lobby = connect(fakeSocket());
  inRoom.emit({ t: 'hello', room, id: 'alice', nickname: 'A', character: '一二', keyboardLayout: '87' });
  lobby.emit({ t: 'hello', room: '', id: 'bob', nickname: 'B', character: '一二', keyboardLayout: '87' });
  inRoom.frames();
  lobby.frames();

  const sent = broadcastOnline(JSON.stringify({ t: 'update', version: '0.4.2', minSupportedVersion: '' }));
  assert.ok(sent >= 2, '房间内和只在线的人都应收到');
  for (const socket of [inRoom, lobby]) {
    const update = socket.frames().find((f) => f.t === 'update');
    assert.equal(update?.version, '0.4.2');
  }
});
