'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const test = require('node:test');
const WebSocket = require('ws');
const { startRelay } = require('./start-relay');

// 本机临时中继和独立浏览器配置，避免读取真实管理员凭据、备注及房间。
test('工作台同步退房、切房和重进，保留手动房间但清掉离开的成员', { timeout: 30000 }, async t => {
  const { findBrowserBinary, launchChrome } = await import('../../scripts/headless-chrome.mjs');
  let browser;
  try { browser = findBrowserBinary(); } catch { return t.skip('需要 Chrome 或 Chromium'); }
  const chrome = await launchChrome(browser);
  t.after(() => chrome.close());
  const token = 'only-for-test';
  const { base } = await startRelay(t, token);
  const pages = await (await fetch('http://127.0.0.1:' + chrome.port + '/json/list')).json();
  const cdp = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  t.after(() => cdp.terminate());
  await once(cdp, 'open');
  let id = 0;
  async function send(method, params) {
    cdp.send(JSON.stringify({ id: ++id, method, params }));
    for (;;) {
      const [raw] = await once(cdp, 'message', { signal: AbortSignal.timeout(5000) });
      const reply = JSON.parse(raw);
      if (reply.id !== id) continue;
      assert(!reply.error, JSON.stringify(reply.error));
      return reply.result;
    }
  }
  async function evaluate(expression) {
    const reply = await send('Runtime.evaluate', { expression, returnByValue: true });
    assert(!reply.exceptionDetails, reply.exceptionDetails?.exception?.description);
    return reply.result.value;
  }
  await send('Page.addScriptToEvaluateOnNewDocument', { source: [
    'const originalFetch = window.fetch;',
    'window.fetch = (url, args) => String(url).startsWith("/release")',
    '  ? Promise.resolve(Response.json({ok: true})) : originalFetch(url, args);',
  ].join('\n') });
  await send('Page.navigate', { url: base + '/?admin=' + token });

  async function join(room) {
    const socket = new WebSocket(base.replace('http:', 'ws:'));
    t.after(() => socket.terminate());
    await once(socket, 'open');
    socket.send(JSON.stringify({ t: 'hello', room, id: 'client', nickname: '小一' }));
    const pong = once(socket, 'pong');
    socket.ping();
    await pong;
    return socket;
  }

  async function expectRooms(expected) {
    let actual;
    for (let n = 0; n < 60; n++) {
      actual = await evaluate('Array.from(document.querySelectorAll("#t-rooms .room-block"), el => [' +
        'el.querySelector(".room-block-name").textContent, el.querySelectorAll(".member-nick").length])');
      if (JSON.stringify(actual) === JSON.stringify(expected)) return;
      await wait(40);
    }
    assert.deepEqual(actual, expected);
  }

  const lobby = '在线 · 未加入房间';
  await join('甲');
  await expectRooms([['甲', 1]]);
  assert.deepEqual(await evaluate(`JSON.parse(localStorage.getItem('yierbubu.relay.rooms') || '[]')`), []);
  await join('');
  const status = await (await fetch(base + '/status', { headers: { 'x-relay-admin': token } })).json();
  assert.deepEqual(status.detail, []);
  assert.deepEqual(status.lobby.map(m => m.id), ['client']);
  await expectRooms([[lobby, 1]]);
  assert.equal(await evaluate('document.querySelector("#t-rooms > .empty") === null'), true);
  await join('甲');
  await expectRooms([['甲', 1]]);
  await join('乙');
  await expectRooms([['乙', 1]]);
  await evaluate('document.querySelector("[data-add=bot]").click()');
  await join('');
  await expectRooms([[lobby, 1], ['乙', 0]]);
  assert.equal(await evaluate('document.querySelectorAll(".room-block-bots .bot").length'), 1);
  await evaluate('document.querySelector(".room-block:not(.room-block-lobby) .room-remove").click()');
  await expectRooms([[lobby, 1]]);
  await evaluate('document.getElementById("room-new-name").value = "手动"; document.getElementById("room-new-ok").click()');
  await join('手动');
  await expectRooms([['手动', 1]]);
  const last = await join('');
  await expectRooms([[lobby, 1], ['手动', 0]]);
  last.close();
  await expectRooms([['手动', 0]]);
});
