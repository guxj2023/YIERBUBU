'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { attach } = require('../src/hub');
const { parseHeadphones, applyState, parseHello, parsePreferences } = require('../src/protocol');
const { snapshot } = require('../src/rooms');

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
  return `hp-${process.pid}-${Date.now()}-${seq}`;
}

const baseState = {
  t: 'state',
  character: '一二',
  keyboardLayout: '87',
  hat: 'none',
  selection: { packId: 'builtin', memberId: 'yier' },
  idle: null,
};

test('parseHeadphones 只接受 {on: boolean, color?: string, model?: string} 并裁剪长度', () => {
  assert.deepEqual(parseHeadphones({ on: true, color: 'blue' }), { on: true, color: 'blue', model: '' });
  assert.deepEqual(parseHeadphones({ on: false }), { on: false, color: '', model: '' });
  assert.deepEqual(
    parseHeadphones({ on: true, color: 'bear-pink', model: 'beihaiBear' }),
    { on: true, color: 'bear-pink', model: 'beihaiBear' },
  );
  assert.deepEqual(parseHeadphones({ on: true, color: 123, model: 456 }), { on: true, color: '', model: '' });
  assert.equal(parseHeadphones(null), null);
  assert.equal(parseHeadphones('blue'), null);
  assert.equal(parseHeadphones({ color: 'blue' }), null);
  assert.equal(parseHeadphones({ on: 'yes' }), null);
  const long = parseHeadphones({ on: true, color: 'x'.repeat(40), model: 'y'.repeat(40) });
  assert.equal(long.color.length, 16);
  assert.equal(long.model.length, 16);
});

test('hello 和 state 里的耳机字段会存进成员、转发给同房间的人并进快照', () => {
  const room = freshRoom();
  const alice = connect(fakeSocket());
  const beihai = { on: true, color: 'bear-pink', model: 'beihaiBear' };
  alice.emit({
    t: 'hello', room, id: 'alice', nickname: 'A', character: '一二', keyboardLayout: '87',
    headphones: beihai,
  });
  alice.emit({ ...baseState, headphones: beihai });

  const bob = connect(fakeSocket());
  bob.emit({ t: 'hello', room, id: 'bob', nickname: 'B', character: '一二', keyboardLayout: '87' });
  const joined = bob.frames();
  const peer = joined.find((f) => f.t === 'peer' && f.id === 'alice');
  assert.deepEqual(peer?.headphones, beihai, 'peer 帧应带对端耳机（含型号）');
  const stored = joined.find((f) => f.t === 'peerState' && f.id === 'alice');
  assert.deepEqual(stored?.headphones, beihai, '后加入的人应从 state 快照补到耳机');

  // 摘下耳机：peerState 广播、快照更新、事件流水记一条。
  alice.emit({ ...baseState, headphones: { ...beihai, on: false } });
  const changed = bob.frames().find((f) => f.t === 'peerState' && f.id === 'alice');
  assert.deepEqual(changed?.headphones, { ...beihai, on: false });

  const snap = snapshot(Date.now(), '0.0.0');
  const member = snap.detail.find((item) => item.room === room)?.members.find((m) => m.id === 'alice');
  assert.deepEqual(member?.headphones, { ...beihai, on: false });
  assert.ok(member?.events.some((e) => e.text === '摘下耳机'), '应记录摘下耳机事件');
});

test('hello 里的客户端版本会存进成员并进快照，缺省为空串', () => {
  const room = freshRoom();
  const alice = connect(fakeSocket());
  const bob = connect(fakeSocket());
  const carol = connect(fakeSocket());
  alice.emit({ t: 'hello', room, id: 'alice', nickname: 'A', character: '一二', keyboardLayout: '87', version: '0.4.1' });
  bob.emit({ t: 'hello', room, id: 'bob', nickname: 'B', character: '一二', keyboardLayout: '87' });
  carol.emit({ t: 'hello', room: '', id: 'carol', nickname: 'C', character: '一二', keyboardLayout: '87', version: '0.4.1' });

  const snap = snapshot(Date.now(), '0.0.0');
  const members = snap.detail.find((item) => item.room === room)?.members || [];
  assert.equal(members.find((m) => m.id === 'alice')?.version, '0.4.1');
  assert.equal(members.find((m) => m.id === 'bob')?.version, '', '旧客户端不带 version 时为空串');
  assert.equal(snap.lobby.find((m) => m.id === 'carol')?.version, '0.4.1', '只在线不加入房间也带版本');

  assert.equal(parseHello({ t: 'hello', room, id: 'x', version: '1'.repeat(40) }).version.length, 16);
  assert.equal(parseHello({ t: 'hello', room, id: 'x', version: 123 }).version, '');
});

test('偏好设置随 hello/state 进快照，只保留白名单字段并裁剪', () => {
  const room = freshRoom();
  const alice = connect(fakeSocket());
  alice.emit({
    t: 'hello', room, id: 'alice', nickname: 'A', character: '一二', keyboardLayout: '87',
    preferences: {
      scale: 42, opacity: 100, alwaysOnTop: true, updateMode: 'auto', keyboardLayout: '87',
      evil: 'ignored',
      accessories: { 'builtin:airpodsMax': { enabled: true, model: 'earPods', variant: 'purple', huge: 'x' } },
    },
  });
  let snap = snapshot(Date.now(), '0.0.0');
  let member = snap.detail.find((item) => item.room === room)?.members.find((m) => m.id === 'alice');
  assert.equal(member?.preferences?.scale, 42);
  assert.equal(member?.preferences?.updateMode, 'auto');
  assert.equal(member?.preferences?.evil, undefined);
  assert.deepEqual(member?.preferences?.accessories['builtin:airpodsMax'], { enabled: true, model: 'earPods', variant: 'purple' });

  // state 里再次上报（如改透明度）会更新快照；不带字段时沿用原值。
  alice.emit({ ...baseState, preferences: { scale: 42, opacity: 55 } });
  snap = snapshot(Date.now(), '0.0.0');
  member = snap.detail.find((item) => item.room === room)?.members.find((m) => m.id === 'alice');
  assert.equal(member?.preferences?.opacity, 55);

  // 旧客户端没带 preferences：快照为 null。
  const bob = connect(fakeSocket());
  bob.emit({ t: 'hello', room, id: 'bob', nickname: 'B', character: '一二', keyboardLayout: '87' });
  snap = snapshot(Date.now(), '0.0.0');
  const bobMember = snap.detail.find((item) => item.room === room)?.members.find((m) => m.id === 'bob');
  assert.equal(bobMember?.preferences ?? null, null);

  assert.equal(parsePreferences('bad'), null);
  assert.equal(parsePreferences({ scale: 99999 }).scale, 1000);
  assert.equal(parsePreferences({ opacity: -5 }).opacity, 0);
});

test('听歌状态随 state 转发、进快照并记事件，旧客户端不带时保持原值', () => {
  const room = freshRoom();
  const alice = connect(fakeSocket());
  const bob = connect(fakeSocket());
  alice.emit({ t: 'hello', room, id: 'alice', nickname: 'A', character: '一二', keyboardLayout: '87' });
  bob.emit({ t: 'hello', room, id: 'bob', nickname: 'B', character: '一二', keyboardLayout: '87' });
  alice.frames();
  bob.frames();

  alice.emit({ ...baseState, music: true });
  const started = bob.frames().find((f) => f.t === 'peerState' && f.id === 'alice');
  assert.equal(started?.music, true, 'peerState 应转发 music');

  const snap = snapshot(Date.now(), '0.0.0');
  const member = snap.detail.find((item) => item.room === room)?.members.find((m) => m.id === 'alice');
  assert.equal(member?.music, true);
  assert.ok(member?.events.some((e) => e.text === '开始听歌'));

  // 中途进房间的人从 state 快照拿到 music。
  const carol = connect(fakeSocket());
  carol.emit({ t: 'hello', room, id: 'carol', nickname: 'C', character: '一二', keyboardLayout: '87' });
  const carolFrames = carol.frames();
  const replay = carolFrames.find((f) => f.t === 'peerState' && f.id === 'alice');
  assert.equal(replay?.music, true, '后加入的人应从 state 快照补到听歌状态');
  const peerFrame = carolFrames.find((f) => f.t === 'peer' && f.id === 'alice');
  assert.equal(peerFrame?.music, true, 'peer 身份帧也应带听歌状态');

  // 旧客户端发来的 state 没有 music 字段：沿用原值，不凭空广播。
  alice.emit({ ...baseState, keyboardLayout: '104' });
  const changed = bob.frames().find((f) => f.t === 'peerState' && f.id === 'alice');
  assert.equal(changed?.music, undefined, '未带字段时 peerState 不带 music');

  alice.emit({ ...baseState, music: false });
  const stopped = bob.frames().find((f) => f.t === 'peerState' && f.id === 'alice');
  assert.equal(stopped?.music, false);
});

test('旧客户端不带 headphones 时保留原值，不影响其它字段', () => {
  const room = freshRoom();
  const alice = connect(fakeSocket());
  alice.emit({ t: 'hello', room, id: 'alice', nickname: 'A', character: '一二', keyboardLayout: '87' });
  alice.emit({ ...baseState, headphones: { on: true, color: 'purple' } });

  const bob = connect(fakeSocket());
  bob.emit({ t: 'hello', room, id: 'bob', nickname: 'B', character: '一二', keyboardLayout: '87' });
  bob.frames();

  // 旧版本发来的 state 没有 headphones 字段：沿用之前的耳机状态。
  const { forward } = applyState({ ...baseState, keyboardLayout: '104' }, {
    id: 'alice', character: '一二', keyboardLayout: '87', hat: 'none', selection: null,
    headphones: { on: true, color: 'purple' },
  });
  assert.equal(forward.includes('"headphones"'), false, '未带字段时不应凭空转发耳机');
  alice.emit({ ...baseState, keyboardLayout: '104' });
  const changed = bob.frames().find((f) => f.t === 'peerState' && f.id === 'alice');
  assert.equal(changed?.headphones, undefined, '未带字段时 peerState 不带耳机');
  const snap = snapshot(Date.now(), '0.0.0');
  const member = snap.detail.find((item) => item.room === room)?.members.find((m) => m.id === 'alice');
  assert.deepEqual(member?.headphones, { on: true, color: 'purple', model: '' }, '中继应保留原耳机状态');
});

test('parseHello 解析耳机字段，非法值当没有', () => {
  const hello = parseHello({
    t: 'hello', room: 'r', id: 'a', character: '一二', keyboardLayout: '87',
    headphones: { on: true, color: 'orange', model: 'airpodsMax' },
  });
  assert.deepEqual(hello.headphones, { on: true, color: 'orange', model: 'airpodsMax' });
  const legacy = parseHello({
    t: 'hello', room: 'r', id: 'a', character: '一二', keyboardLayout: '87',
    headphones: { on: true, color: 'orange' },
  });
  assert.deepEqual(legacy.headphones, { on: true, color: 'orange', model: '' });
  const bad = parseHello({
    t: 'hello', room: 'r', id: 'a', character: '一二', keyboardLayout: '87',
    headphones: { color: 'orange' },
  });
  assert.equal(bad.headphones, null);
});
