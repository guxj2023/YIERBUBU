'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { attach } = require('../src/hub');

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

test('没有管理员令牌的连接订阅 watch：拿不到快照，直接断开', () => {
  const socket = fakeSocket();
  let watched = 0;
  let frames = 0;
  attach(socket, {
    onChange() {},
    startedAt: Date.now(),
    version: 'test',
    admin: false,
    onWatch() { watched += 1; },
    onFrames() { frames += 1; },
  });
  socket.emit({ t: 'watch', frames: true });
  assert.equal(watched, 0);
  assert.equal(frames, 0);
  assert.equal(socket.readyState, 3);
  assert.deepEqual(socket.frames(), [{ t: 'error', error: 'admin required' }]);
});

test('带管理员令牌的连接可以正常订阅快照', () => {
  const socket = fakeSocket();
  let watched = 0;
  attach(socket, {
    onChange() {},
    startedAt: Date.now(),
    version: 'test',
    admin: true,
    onWatch() { watched += 1; },
  });
  socket.emit({ t: 'watch' });
  assert.equal(watched, 1);
  assert.equal(socket.readyState, 1);
  const frames = socket.frames();
  assert.equal(frames.length, 1);
  assert.equal(frames[0].t, 'snapshot');
  assert.equal(frames[0].data.version, 'test');
});
