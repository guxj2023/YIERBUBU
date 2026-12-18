'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { attach } = require('../src/hub');
const { parseHeadphones, applyState, parseHello } = require('../src/protocol');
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

test('parseHeadphones 只接受 {on: boolean, color?: string} 并裁剪颜色长度', () => {
  assert.deepEqual(parseHeadphones({ on: true, color: 'blue' }), { on: true, color: 'blue' });
  assert.deepEqual(parseHeadphones({ on: false }), { on: false, color: '' });
  assert.deepEqual(parseHeadphones({ on: true, color: 123 }), { on: true, color: '' });
  assert.equal(parseHeadphones(null), null);
  assert.equal(parseHeadphones('blue'), null);
  assert.equal(parseHeadphones({ color: 'blue' }), null);
  assert.equal(parseHeadphones({ on: 'yes' }), null);
  const long = parseHeadphones({ on: true, color: 'x'.repeat(40) });
  assert.equal(long.color.length, 16);
});

test('hello 和 state 里的耳机字段会存进成员、转发给同房间的人并进快照', () => {
  const room = freshRoom();
  const alice = connect(fakeSocket());
  alice.emit({
    t: 'hello', room, id: 'alice', nickname: 'A', character: '一二', keyboardLayout: '87',
    headphones: { on: true, color: 'blue' },
  });
  alice.emit({ ...baseState, headphones: { on: true, color: 'blue' } });

  const bob = connect(fakeSocket());
  bob.emit({ t: 'hello', room, id: 'bob', nickname: 'B', character: '一二', keyboardLayout: '87' });
  const joined = bob.frames();
  const peer = joined.find((f) => f.t === 'peer' && f.id === 'alice');
  assert.deepEqual(peer?.headphones, { on: true, color: 'blue' }, 'peer 帧应带对端耳机');
  const stored = joined.find((f) => f.t === 'peerState' && f.id === 'alice');
  assert.deepEqual(stored?.headphones, { on: true, color: 'blue' }, '后加入的人应从 state 快照补到耳机');

  // 摘下耳机：peerState 广播、快照更新、事件流水记一条。
  alice.emit({ ...baseState, headphones: { on: false, color: 'blue' } });
  const changed = bob.frames().find((f) => f.t === 'peerState' && f.id === 'alice');
  assert.deepEqual(changed?.headphones, { on: false, color: 'blue' });

  const snap = snapshot(Date.now(), '0.0.0');
  const member = snap.detail.find((item) => item.room === room)?.members.find((m) => m.id === 'alice');
  assert.deepEqual(member?.headphones, { on: false, color: 'blue' });
  assert.ok(member?.events.some((e) => e.text === '摘下耳机'), '应记录摘下耳机事件');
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
  assert.deepEqual(member?.headphones, { on: true, color: 'purple' }, '中继应保留原耳机状态');
});

test('parseHello 解析耳机字段，非法值当没有', () => {
  const hello = parseHello({
    t: 'hello', room: 'r', id: 'a', character: '一二', keyboardLayout: '87',
    headphones: { on: true, color: 'orange' },
  });
  assert.deepEqual(hello.headphones, { on: true, color: 'orange' });
  const bad = parseHello({
    t: 'hello', room: 'r', id: 'a', character: '一二', keyboardLayout: '87',
    headphones: { color: 'orange' },
  });
  assert.equal(bad.headphones, null);
});
