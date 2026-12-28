'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const WebSocket = require('ws');
const { startRelay } = require('./start-relay');

async function open(t, base, headers = {}) {
  const socket = new WebSocket(base.replace(/^http:/, 'ws:'), { headers });
  t.after(() => socket.terminate());
  await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
  return socket;
}

async function nextFrame(socket) {
  const [message] = await once(socket, 'message', { signal: AbortSignal.timeout(5000) });
  return JSON.parse(message.toString());
}

for (const [name, token] of [['未配置', undefined], ['配置后令牌不匹配', 'only-for-test']]) {
  test(name + '时拒绝管理操作，公开页面仍可用', { timeout: 15000 }, async (t) => {
    const { base } = await startRelay(t, token);
    const headers = { 'x-relay-admin': 'wrong' };
    for (const page of ['/', '/index.html']) {
      const res = await fetch(base + page, { headers });
      assert.equal(res.status, 200);
      assert.match(await res.text(), /<body><\/body>/);
    }
    for (const route of ['/status', '/rankings', '/notes', '/push-update', '/release']) {
      assert.equal((await fetch(base + route, { headers })).status, 401, route);
    }
    const socket = await open(t, base, headers);
    const closed = once(socket, 'close');
    socket.send(JSON.stringify({ t: 'watch', frames: true }));
    assert.deepEqual(await nextFrame(socket), { t: 'error', error: 'admin required' });
    assert.equal((await closed)[0], 4401);

    const health = await fetch(base + '/health');
    assert.equal((await health.json()).ok, true);
    const download = await fetch(base + '/download');
    assert.equal(download.status, 200);
    assert.match(await download.text(), /<title>下载/);
  });
}

test('已配置时，管理员可通过 Cookie 打开工作台、读取状态和订阅快照', async (t) => {
  const token = 'only-for-test';
  const { base } = await startRelay(t, token);
  const headers = { cookie: 'relay_admin=' + token };
  const home = await fetch(base + '/', { headers });
  assert.match(await home.text(), /<title>桌宠中继工作台<\/title>/);
  assert.equal((await fetch(base + '/notes?id=alice&note=test', { headers })).status, 200);
  const status = await fetch(base + '/status', { headers });
  assert.equal(status.status, 200);
  const socket = await open(t, base, headers);
  socket.send(JSON.stringify({ t: 'watch' }));
  const frame = await nextFrame(socket);
  assert.equal(frame.t, 'snapshot');
  const data = await status.json();
  assert.equal(frame.data.version, data.version);
  assert.deepEqual(frame.data.notes, data.notes);
});

test('关闭管理时，未带令牌的旧客户端仍可进房、离开和重新连接', async (t) => {
  const { base } = await startRelay(t);
  const join = async (id) => {
    const socket = await open(t, base);
    socket.send(JSON.stringify({ t: 'hello', id, room: 'test-room' }));
    return socket;
  };
  const first = await join('a');
  const second = await join('b');
  const [toFirst, toSecond] = await Promise.all([nextFrame(first), nextFrame(second)]);
  assert.equal(toFirst.t, 'peer');
  assert.equal(toFirst.id, 'b');
  assert.equal(toSecond.id, 'a');
  second.close();
  assert.deepEqual(await nextFrame(first), { t: 'peerBye', id: 'b' });

  const rejoined = await join('b');
  const peer = await nextFrame(rejoined);
  assert.equal(peer.t, 'peer');
  assert.equal(peer.id, 'a');
});
