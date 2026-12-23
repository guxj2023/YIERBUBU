'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const test = require('node:test');
const WebSocket = require('ws');
const { startRelay } = require('./start-relay');

// 本机临时中继和独立浏览器配置，避免读取真实管理员凭据、备注及房间。
async function openBrowser(t) {
  const { findBrowserBinary, launchChrome } = await import('../../scripts/headless-chrome.mjs');
  let browser;
  try { browser = findBrowserBinary(); } catch { return t.skip('需要 Chrome 或 Chromium'); }
  const chrome = await launchChrome(browser);
  t.after(() => chrome.close());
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
  async function waitFor(condition) {
    for (let n = 0; n < 80; n++) {
      if (await evaluate(condition)) return;
      await wait(40);
    }
    assert.fail('等待页面状态超时：' + condition);
  }
  // 两种登录方式进入工作台后都不应请求外部发布信息。
  await send('Page.addScriptToEvaluateOnNewDocument', { source: [
    'const originalFetch = window.fetch;',
    'window.fetch = (url, args) => String(url).startsWith("/release")',
    '  ? Promise.resolve(Response.json({ok: true})) : originalFetch(url, args);',
  ].join('\n') });
  return { send, evaluate, waitFor };
}

test('登录页加载后追加空节点不影响居中，短窗口仍可滚动到登录按钮', { timeout: 30000 }, async t => {
  const browser = await openBrowser(t);
  if (!browser) return;
  const { send, evaluate, waitFor } = browser;
  const { base } = await startRelay(t, undefined, [], 'only-for-test');
  const resize = (width, height) => send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false,
  });
  await resize(1280, 800);
  await send('Page.navigate', { url: base + '/' });
  await waitFor('document.readyState === "complete" && !!document.querySelector("#submit:enabled")');
  const card = () => evaluate('document.querySelector(".login-card").getBoundingClientRect().toJSON()');
  const initial = await card();
  assert(Math.abs(initial.top + initial.height / 2 - 400) < 1);
  await evaluate('document.body.append(document.createElement("div"))');
  assert.deepEqual(await card(), initial);

  await resize(320, 300);
  await evaluate('window.scrollTo(0, document.documentElement.scrollHeight)');
  assert(await evaluate('document.getElementById("submit").getBoundingClientRect().bottom <= innerHeight'));
});

test('工作台区分网关拒绝与密码错误，登录成功后可以退出', { timeout: 30000 }, async t => {
  const browser = await openBrowser(t);
  if (!browser) return;
  const { send, evaluate, waitFor } = browser;
  const password = '临时密码🔑123';
  const { base } = await startRelay(t, undefined, [], password);
  await send('Page.navigate', { url: base + '/?sharecode=test' });
  const ready = '!!document.querySelector("#submit:enabled")';
  await waitFor(ready);
  const submit = value => evaluate(`document.getElementById("password").value = ${JSON.stringify(value)};
    document.getElementById("login").requestSubmit()`);
  // 模拟网关自己返回的 401，后续请求仅转发 JSON，不转发 Authorization。
  await evaluate(`
    const relayFetch = window.fetch;
    let rejectFirst = true;
    window.fetch = (url, options) => {
      if (!url.startsWith('/admin/session')) return relayFetch(url, options);
      if (rejectFirst) {
        rejectFirst = false;
        return Promise.resolve(new Response('Unauthorized', { status: 401 }));
      }
      const headers = new Headers(options.headers);
      headers.delete('Authorization');
      return relayFetch(url, { ...options, headers });
    };
  `);
  await submit(password);
  await waitFor('document.getElementById("feedback").textContent.includes("登录请求被拒绝")');
  await submit('填错的密码');
  await waitFor('document.getElementById("feedback").textContent.includes("密码与当前中继不匹配")');
  await submit(password);
  await waitFor('!!document.querySelector("#s-logout:not([hidden])")');
  assert.equal(await evaluate('location.search'), '?sharecode=test');
  await evaluate('document.getElementById("s-logout").click()');
  await waitFor(ready);
});

test('工作台同步退房、切房和重进，保留手动房间但清掉离开的成员', { timeout: 30000 }, async t => {
  const browser = await openBrowser(t);
  if (!browser) return;
  const { send, evaluate } = browser;
  const token = 'only-for-test';
  const { base } = await startRelay(t, token);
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
