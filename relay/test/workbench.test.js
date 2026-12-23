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
  await send('Page.enable');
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
  await evaluate(`
    const field = document.getElementById('password');
    field.value = 'pinyin';
    field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    document.getElementById('login').requestSubmit();
    field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  `);
  assert(await evaluate('rejectFirst && field.value === "pinyin"'));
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

async function joinClient(t, base, room, id = 'client') {
  const socket = new WebSocket(base.replace('http:', 'ws:'));
  t.after(() => socket.terminate());
  await once(socket, 'open');
  socket.send(JSON.stringify({ t: 'hello', room, id, nickname: '小一' }));
  const pong = once(socket, 'pong');
  socket.ping();
  await pong;
  return socket;
}

test('事件刷新不打断备注点击或输入，输入法确认不提交', { timeout: 30000 }, async t => {
  const browser = await openBrowser(t);
  if (!browser) return;
  const { send, evaluate, waitFor } = browser;
  const token = 'only-for-test';
  const { base } = await startRelay(t, token);
  const neighbor = await joinClient(t, base, '备注测试', 'neighbor');
  const client = await joinClient(t, base, '备注测试');
  await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 960, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: base + '/?admin=' + token });
  await waitFor('!!document.querySelector(".member-note-btn[data-note-id=client]")');
  const pressAcrossUpdate = async (selector, op) => {
    const point = await evaluate(`(() => {
      const r = document.querySelector("${selector}").getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    const click = { ...point, button: 'left', clickCount: 1 };
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...click });
    // 窄屏时上方成员的流水增长也不能挤走正在点击的下方按钮。
    for (let n = 0; n < 8; n++) {
      neighbor.send(JSON.stringify({ t: 'op', op: n % 2 ? '按 KeyS' : '按 KeyA' }));
      client.send(JSON.stringify({ t: 'op', op }));
    }
    await waitFor('document.querySelectorAll(".member-ops")[0].children.length >= 8');
    await waitFor(`document.querySelectorAll(".member-ops")[1].textContent.includes("${op} ×8")`);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...click });
    assert(await evaluate('!document.getElementById("note-modal").hidden && document.activeElement.id === "note-input"'));
  };
  await pressAcrossUpdate('.member-note-btn[data-note-id=client]', '按下左键');
  await send('Input.imeSetComposition', { text: 'caogao', selectionStart: 6, selectionEnd: 6 });
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await send('Input.insertText', { text: '草稿' });
  await evaluate(`
    const input = document.getElementById('note-input');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true }));
  `);
  client.send(JSON.stringify({ t: 'op', op: '滚轮' }));
  await waitFor('document.querySelectorAll(".member-ops")[1].textContent.includes("滚轮")');
  assert(await evaluate('!input.disabled && document.activeElement === input && input.value === "草稿"'));
  const notes = async () => (await (await fetch(base + '/notes', { headers: { 'x-relay-admin': token } })).json()).notes;
  assert.deepEqual(await notes(), {});
  await send('Input.insertText', { text: '布布' });
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await waitFor('document.getElementById("note-modal").hidden && document.querySelector(".member-note[data-note-id=client]")?.textContent === "草稿布布"');
  assert.equal((await notes()).client.note, '草稿布布');
  await pressAcrossUpdate('.member-note[data-note-id=client]', '按下右键');
  assert.equal(await evaluate('input.value'), '草稿布布');
  await evaluate('document.getElementById("note-clear").click()');
  await waitFor('document.getElementById("note-modal").hidden');
  assert.deepEqual(await notes(), {});
  await joinClient(t, base, '');
  await waitFor('!!document.querySelector(".room-block-lobby .member-note-btn")');
  await evaluate(`
    document.querySelector(".room-block-lobby .member-note-btn").click();
    input.value = '取消';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  `);
  assert(await evaluate('document.getElementById("note-modal").hidden'));
  assert.deepEqual(await notes(), {});
  await evaluate(`
    document.querySelector(".room-block-lobby .member-note-btn").click();
    input.value = '大厅备注';
    document.getElementById('note-save').click();
  `);
  await waitFor('document.querySelector(".room-block-lobby .member-note").textContent === "大厅备注"');
  assert.equal((await notes()).client.note, '大厅备注');
  // 上一条请求迟到时，不能把新打开的编辑框关掉。
  await waitFor('document.getElementById("note-modal").hidden');
  await evaluate(`
    const fetchNote = window.fetch;
    let finishSave;
    window.fetch = (url, options) => String(url).startsWith('/notes?')
      ? new Promise(resolve => { finishSave = resolve; }) : fetchNote(url, options);
    document.querySelector(".room-block-lobby .member-note-btn").click();
    document.getElementById('note-save').click();
    document.getElementById('note-cancel').click();
    document.querySelector(".member-note-btn[data-note-id=neighbor]").click();
    input.value = '还在编辑';
    finishSave(Response.json({ ok: true, notes: {} }));
  `);
  assert(await evaluate('!document.getElementById("note-modal").hidden && input.value === "还在编辑"'));
});

test('两个工作台的首个测试员能同时在线，不会相互顶掉', { timeout: 30000 }, async t => {
  const first = await openBrowser(t);
  if (!first) return;
  const second = await openBrowser(t);
  const token = 'only-for-test';
  const { base } = await startRelay(t, token);
  await joinClient(t, base, '双工作台');
  for (const page of [first, second]) {
    await page.send('Page.navigate', { url: base + '/?admin=' + token });
    await page.waitFor('!!document.querySelector("[data-add=bot]")');
    await page.evaluate('document.querySelector("[data-add=bot]").click(); document.querySelector(".bot .join").click()');
    await page.waitFor('!!document.querySelector(".bot.live")');
  }
  for (const page of [first, second]) {
    await page.waitFor('document.getElementById("s-online").textContent === "3"');
    assert(await page.evaluate('!!document.querySelector(".bot.live") && document.querySelectorAll(".room-block-bots .member").length === 1'));
  }
});

test('工作台按实时成员收起空房，保留本页正在配置的测试员和镜像', { timeout: 30000 }, async t => {
  const browser = await openBrowser(t);
  if (!browser) return;
  const { send, evaluate, waitFor } = browser;
  const token = 'only-for-test';
  const { base } = await startRelay(t, token);
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `localStorage.setItem('yierbubu.relay.rooms', '["历史空房"]')`,
  });
  await send('Page.navigate', { url: base + '/?admin=' + token });
  const join = room => joinClient(t, base, room);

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
  await evaluate('document.querySelector(".bot .remove").click()');
  await expectRooms([[lobby, 1]]);
  await evaluate(`
    document.getElementById("t-add").click();
    const field = document.getElementById("room-new-name");
    field.focus();
    field.value = "shoudong";
    field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 229, bubbles: true }));
    field.value = "手动";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  `);
  assert(await evaluate('!document.getElementById("add-pop").hidden && document.activeElement === field'));
  await expectRooms([[lobby, 1]]);
  await evaluate('document.getElementById("room-new-ok").click()');
  await expectRooms([[lobby, 1], ['手动', 0]]);
  await join('手动');
  await expectRooms([['手动', 1]]);
  const last = await join('');
  await expectRooms([[lobby, 1]]);
  last.close();
  await expectRooms([]);
  await join('手动');
  await expectRooms([['手动', 1]]);
  await evaluate('document.querySelector("[data-add=mirror]").click()');
  await join('');
  await expectRooms([[lobby, 1], ['手动', 0]]);
  await evaluate('document.querySelector(".mirror .remove").click()');
  await expectRooms([[lobby, 1]]);
  const remote = await joinClient(t, base, '远端测试', 'bot-remote');
  await waitFor('!!document.querySelector(".room-block-bots .member-nick")');
  assert.equal(await evaluate('document.getElementById("s-bots").textContent'), '1');
  assert(!await evaluate('document.getElementById("t-rooms").textContent.includes("空房间")'));
  remote.close();
  await expectRooms([[lobby, 1]]);
  assert.equal(await evaluate('document.getElementById("s-bots").textContent'), '0');
  await join('重进');
  const other = await joinClient(t, base, '重进', 'second');
  await expectRooms([['重进', 2]]);
  await join('');
  await expectRooms([[lobby, 1], ['重进', 1]]);
  await evaluate('document.querySelector(".room-remove").click()');
  await expectRooms([[lobby, 1]]);
  await evaluate('document.getElementById("t-add").click(); field.value = "新房间"');
  assert(await evaluate('!!document.querySelector("#room-list [data-room]")'));
  other.close();
  await waitFor('document.getElementById("s-rooms").textContent === "0"');
  assert(await evaluate('!document.querySelector("#room-list [data-room]") && field.value === "新房间"'));
  await evaluate('document.getElementById("t-add").click()');
  await join('重进');
  await expectRooms([['重进', 1]]);
});
