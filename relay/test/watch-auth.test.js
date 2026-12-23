'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { attach } = require('../src/hub');
const { fakeSocket } = require('./socket');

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

test('调用方遗漏权限标记时也拒绝工作台订阅', () => {
  const socket = fakeSocket();
  attach(socket, { onChange() {}, startedAt: Date.now(), version: 'test' });
  socket.emit({ t: 'watch' });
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
