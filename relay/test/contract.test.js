'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isActionId } = require('../src/protocol');
const { connect, freshRoom } = require('./socket');
const { hello, peer, states, validIds, invalidIds } = require('./contract.json');

function roomWith(...ids) {
  const room = freshRoom();
  const sockets = ids.map(id => {
    const socket = connect();
    socket.emit({ ...hello, room, id });
    return socket;
  });
  for (const socket of sockets) socket.frames();
  return sockets;
}

test('桌面端共享样例：旧版握手、切换、部分更新与显式关闭', () => {
  const room = freshRoom();
  const a = connect();
  const b = connect();
  a.emit({ ...hello, room });
  b.emit({ ...hello, room, id: 'listener' });
  assert.deepEqual(b.frames(), [peer]);
  for (const { input, wire } of states) {
    a.emit(input);
    assert.deepEqual(b.frames(), [wire]);
  }
});

test('独立帧和状态帧使用相同的标识符规则，不截断超长输入', () => {
  const [a, b] = roomWith('sender', 'watcher');
  for (const kind of [...validIds, ...invalidIds]) {
    const valid = validIds.includes(kind);
    assert.equal(isActionId(kind), valid);
    const anim = { kind, on: true, ms: null };
    a.emit({ t: 'anim', ...anim });
    assert.deepEqual(b.frames().map(f => f.kind), valid ? [kind] : []);
    a.emit({ t: 'state', anim });
    assert.deepEqual(b.frames()[0].anim, valid ? anim : undefined);
  }
});

test('定向帧按完整 ID 投递，失效或非法 ID 不能退化成广播', () => {
  const prefix = 'x'.repeat(40);
  const full = prefix + 'y'.repeat(24);
  const [sender, short, recipient] = roomWith('sender', prefix, full);
  for (const t of ['touch', 'anim']) {
    const frame = { t, target: 'peer', on: true, kind: 'test' };
    sender.emit({ ...frame, to: full });
    assert.deepEqual(short.frames(), []);
    assert.equal(recipient.frames().length, 1);
    for (const to of ['', false, full + 'z', 'gone']) {
      sender.emit({ ...frame, to });
    }
    assert.deepEqual(short.frames(), []);
    assert.deepEqual(recipient.frames(), []);
  }
  sender.emit({ t: 'touch', target: 'self', on: true, to: null });
  assert.equal(short.frames().length, 1);
  assert.equal(recipient.frames().length, 1);
});
