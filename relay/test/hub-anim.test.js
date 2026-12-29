'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect, freshRoom } = require('./socket');
const { broadcastOnline, snapshot } = require('../src/rooms');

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
  const alice = connect();
  alice.emit({ t: 'hello', room, id: 'alice', nickname: 'A', character: '一二', keyboardLayout: '87' });
  // 动作进行中广播了一次 state（例如改了帽子），快照里带着 anim:on。
  alice.emit({ ...baseState, anim: { kind: 'fishing', on: true, ms: 5000 } });
  // 动作结束：旧客户端只发 anim off，不补 state。
  alice.emit({ t: 'anim', kind: 'fishing', on: false });

  const bob = connect();
  bob.emit({ t: 'hello', room, id: 'bob', nickname: 'B', character: '一二', keyboardLayout: '87' });
  const frames = bob.frames();
  const peerState = frames.find((f) => f.t === 'peerState' && f.id === 'alice');
  assert.ok(peerState, '新人应该收到 alice 的 peerState');
  assert.equal(peerState.anim, undefined, '旧动作不应留在 state 快照里');
  assert.ok(!frames.some((f) => f.t === 'peerAnim' && f.kind === 'fishing' && f.on), '动作已结束，不应补发 on 帧');
});

test('动作进行中新进房间的人通过 lastAnim 拿到带剩余时长的当前动作', () => {
  const room = freshRoom();
  const alice = connect();
  alice.emit({ t: 'hello', room, id: 'alice', nickname: 'A', character: '一二', keyboardLayout: '87' });
  alice.emit({ ...baseState, anim: { kind: 'fishing', on: true, ms: 5000 } });
  alice.emit({ t: 'anim', kind: 'fishing', on: true, ms: 5000 });

  const bob = connect();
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

test('同房间的客户端提供动作名称，测试员动作使用该名称且目录不广播', () => {
  const room = freshRoom();
  const alice = connect();
  const bob = connect();
  alice.emit({ t: 'hello', room, id: 'alice', nickname: 'A', character: '一二', keyboardLayout: '87' });
  bob.emit({ t: 'hello', room, id: 'bob', nickname: 'B', character: '一二', keyboardLayout: '87' });
  alice.frames();
  bob.frames();

  bob.emit({ t: 'actionCatalog', actions: [{ kind: 'headStack', label: '玩叠叠乐', ms: 5555 }] });
  assert.deepEqual(alice.frames(), []);
  alice.emit({ t: 'anim', kind: 'headStack', on: true });
  const got = bob.frames();
  const anim = got.find((f) => f.t === 'peerAnim' && f.kind === 'headStack');
  assert.ok(anim, '应转发 headStack 动作帧');
  assert.equal(anim.on, true);

  const snap = snapshot(Date.now(), '0.0.0');
  const member = snap.detail.find((item) => item.room === room)?.members.find((m) => m.id === 'alice');
  assert.equal(member?.idle?.kind, 'headStack');
  assert.equal(member.idle.text, '在玩叠叠乐');
  assert.ok(member?.events.some((e) => e.text === '在玩叠叠乐'), '事件流水应使用中文名而不是「未知动作」');
});

test('目录按房间隔离，优先使用本人名称，未登记的动作仍可转发并显示 ID', () => {
  const room = freshRoom();
  const alice = connect();
  const bob = connect();
  alice.emit({ t: 'hello', room, id: 'alice', nickname: 'A', character: '一二', keyboardLayout: '87' });
  bob.emit({ t: 'hello', room, id: 'bob', nickname: 'B', character: '一二', keyboardLayout: '87' });
  alice.frames();
  bob.frames();

  const other = connect();
  other.emit({ t: 'hello', room: freshRoom(), id: 'other', nickname: 'C' });
  other.emit({ t: 'actionCatalog', actions: [{ kind: 'cookie', label: '其他房间', ms: 500 }] });
  bob.emit({ t: 'actionCatalog', actions: [{ kind: 'cola', label: '另一名称', ms: 200 }] });
  alice.emit({ t: 'actionCatalog', actions: [{ kind: 'cola', label: '喝可乐', ms: 600 }] });
  for (const [kind, label] of [['cola', '在喝可乐'], ['cookie', '动作 cookie']]) {
    alice.emit({ t: 'anim', kind, on: true });
    const anim = bob.frames().find((f) => f.t === 'peerAnim' && f.kind === kind);
    assert.ok(anim, `应转发 ${kind} 动作帧`);
    const snap = snapshot(Date.now(), '0.0.0');
    assert.deepEqual(snap.detail.find(item => item.room === room).actions, [{ kind: 'cola', label: '喝可乐', ms: 600 }]);
    const member = snap.detail.find((item) => item.room === room)?.members.find((m) => m.id === 'alice');
    assert.equal(member.idle.text, label);
    assert.ok(member.events.some(e => e.text === label));
  }
});

test('旧版先入房时从新版补齐专属角色，离房后只保留旧版自己的目录', () => {
  const room = freshRoom();
  const legacy = { kind: 'nosePick', label: '抠鼻子', ms: 4000 };
  const first = connect();
  const second = connect();
  first.emit({ t: 'hello', room, id: 'legacy' });
  second.emit({ t: 'hello', room, id: 'modern' });
  first.emit({ t: 'actionCatalog', actions: [legacy] });
  second.emit({ t: 'actionCatalog', actions: [{ kind: 'nosePick', label: '新名称', ms: 3800, character: '布布' }] });
  const actions = () => snapshot(Date.now(), 'test').detail.find(item => item.room === room).actions;
  assert.deepEqual(actions(), [{ ...legacy, character: '布布' }]);
  second.close();
  assert.deepEqual(actions(), [legacy]);
});

test('对对方触发的动作只定向投给目标，不广播，也不把发起方记成在演', () => {
  const room = freshRoom();
  const alice = connect();
  const bob = connect();
  const charlie = connect();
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
  const alice = connect();
  const bob = connect();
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
  const inRoom = connect();
  const lobby = connect();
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

for (const kind of ['cellExperiment', 'sleep', 'futureLoop']) {
  test(`${kind} 中重连后，晚进房的好友收到当前进度，结束后不再补发`, t => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const room = freshRoom();
    function join(id) {
      const socket = connect();
      socket.emit({ t: 'hello', room, id, nickname: id, character: '一二', keyboardLayout: '87' });
      return socket;
    }
    const alice = join('alice');
    alice.emit({ ...baseState, anim: { kind, on: true, ms: null, elapsed: 500000 } });
    now += 30000;
    const frames = join('bob').frames();
    assert.equal(frames.find(f => f.t === 'peerState' && f.id === 'alice').anim.elapsed, 530000);
    assert.ok(!frames.some(f => f.t === 'peerAnim' && f.id === 'alice'));
    alice.emit({ t: 'anim', kind, on: false });
    assert.ok(!join('carol').frames().some(f => f.anim || f.t === 'peerAnim'));
  });
}
