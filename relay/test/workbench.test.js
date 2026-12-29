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

test('测试员按房间发现新动作，点播、遍历和离开时同步更新', { timeout: 30000 }, async t => {
  const browser = await openBrowser(t);
  if (!browser) return;
  const { send, evaluate, waitFor } = browser;
  const token = 'only-for-test';
  const { base } = await startRelay(t, token);
  const client = await joinClient(t, base, '动作测试');
  const frames = [];
  client.on('message', raw => {
    const frame = JSON.parse(raw);
    if (frame.t === 'peerAnim' && frame.kind !== 'entrance') frames.push([frame.kind, frame.on, frame.ms]);
  });
  await send('Page.navigate', { url: base + '/?admin=' + token });
  await waitFor('!!document.querySelector("[data-add=bot]")');
  await evaluate('document.querySelector("[data-add=bot]").click(); document.querySelector(".bot .join").click()');
  await waitFor('!!document.querySelector(".bot.live")');
  await evaluate('const panel = document.querySelector("[data-kind=anims]"); const kinds = () => Array.from(panel.querySelectorAll("[data-anim]"), b => b.dataset.anim)');
  const continuous = [
    { kind: 'futureLoop', label: '看书', holdMs: 600 },
    { kind: 'phone', label: '玩手机', holdMs: 2300 },
    { kind: 'cellExperiment', label: '做实验', holdMs: 18000 },
    { kind: 'sleep', label: '睡觉', holdMs: 3250 },
  ];
  const persistent = continuous.map(action => action.kind);
  assert.equal(await evaluate('document.querySelectorAll("[data-kind=anims], [data-kind=catalog]").length'), 1);
  assert(await evaluate('panel.hidden'));
  assert.deepEqual(await evaluate('kinds()'), []);
  const other = await joinClient(t, base, '其他房间', 'other');
  other.send(JSON.stringify({ t: 'actionCatalog', actions: [{ kind: 'other', label: '其他动作', ms: 200 }] }));
  client.send(JSON.stringify({ t: 'actionCatalog', actions: [
    { kind: 'futureAction', label: '正在挥手', ms: 350 },
    { kind: 'nextAction', label: '<b>眨眼</b>', ms: 300 },
    { kind: 'tea', label: '品茶', ms: 200, character: '布布' },
    ...continuous,
    { kind: 'badTime', label: '重复', ms: 200, holdMs: 500 },
    { kind: 'invalidLoop', label: '无效', holdMs: 0 },
    { kind: 'longLoop', label: '超时', holdMs: 90000 },
    { kind: 'entrance', label: '进场', ms: 200 },
    { kind: 'exit', label: '退场', ms: 200 },
    { kind: 'bad id', label: '非法', ms: 300 },
    { kind: 'outOfRange', label: '超时', ms: 90000 },
  ] }));
  await waitFor('!!panel.querySelector("[data-anim=futureAction]")');
  assert(await evaluate('!panel.hidden'));
  assert.deepEqual(await evaluate('kinds()'), ['futureAction', 'nextAction', 'tea', ...persistent]);
  assert.deepEqual(await evaluate('Array.from(panel.querySelectorAll("[data-anim]"), b => b.textContent)'),
    ['挥手', '<b>眨眼</b>', '品茶(布布)', '看书', '玩手机', '做实验', '睡觉']);
  await evaluate('panel.querySelector("[data-anim=futureAction]").click()');
  await waitFor('!panel.classList.contains("running")');
  await evaluate('panel.querySelector("[data-anim=futureLoop]").click()');
  await waitFor('!panel.classList.contains("running")');
  await evaluate('panel.querySelector(".run-start").click(); panel.querySelector(".run-pause").click()');
  assert.equal(await evaluate('panel.querySelector(".run-count").textContent'), '1 / 7 · 已暂停');
  await evaluate('panel.querySelector(".run-pause").click()');
  // 持续动作暂停后继续，跳过演示等待时间。
  for (let i = 4; i <= 7; i++) {
    await waitFor(`panel.querySelector(".run-count").textContent === "${i} / 7"`);
    await evaluate('panel.querySelector(".run-pause").click(); panel.querySelector(".run-pause").click()');
  }
  await waitFor('!panel.classList.contains("running")');
  for (let n = 0; n < 50 && frames.length < 15; n++) await wait(40);
  assert.deepEqual(frames.filter(([, on]) => on), [
    ['futureAction', true, 350], ['futureLoop', true, null], ['futureAction', true, 350], ['nextAction', true, 300], ['tea', true, 200],
    ...persistent.map(kind => [kind, true, null]),
  ]);
  assert.deepEqual(frames.filter(([, on]) => !on).map(([kind]) => kind), ['futureAction', 'futureLoop', ...persistent]);
  // 离开动作没有客户端截止时间，单独点播也必须能停止。
  for (const kind of ['cellExperiment', 'sleep']) {
    await evaluate(`document.querySelector('[data-anim="${kind}"]').click()`);
    await waitFor('document.querySelector("[data-kind=anims]").classList.contains("running")');
    await evaluate('document.querySelector("[data-kind=anims] .run-stop").click()');
    for (let n = 0; n < 50 && frames.at(-1)?.[0] !== kind; n++) await wait(40);
    for (let n = 0; n < 50 && frames.at(-1)?.[1]; n++) await wait(40);
    assert.deepEqual(frames.slice(-2).map(([id, on]) => [id, on]), [[kind, true], [kind, false]]);
  }
  await evaluate('panel.querySelector("[data-anim=cellExperiment]").click()');
  client.close();
  await waitFor('!panel.querySelector("[data-anim=futureAction]")');
  assert.deepEqual(await evaluate('kinds()'), []);
  assert(await evaluate('!panel.hidden && panel.classList.contains("running")'));
  await evaluate('panel.querySelector(".run-stop").click()');
  assert(await evaluate('panel.hidden'));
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
  await expectRooms([['乙', 0], [lobby, 1]]);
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
  await expectRooms([['手动', 0], [lobby, 1]]);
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
  await expectRooms([['手动', 0], [lobby, 1]]);
  const botCount = () => evaluate('document.getElementById("s-bots").textContent');
  assert.equal(await botCount(), '1');
  const secondRoom = await joinClient(t, base, '第二间', 'second-room-client');
  await waitFor('document.querySelectorAll("[data-add=bot]").length === 2');
  await evaluate('document.querySelectorAll("[data-add=bot]")[1].click()');
  assert.equal(await botCount(), '2');
  await evaluate('document.querySelectorAll(".room-remove")[1].click()');
  assert.equal(await botCount(), '1');
  secondRoom.close();
  await evaluate('document.querySelector(".mirror .remove").click()');
  assert.equal(await botCount(), '0');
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
  await expectRooms([['重进', 1], [lobby, 1]]);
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

test('房间等宽换行，成员和虚拟用户纵排，未入房成员始终排在最后', { timeout: 30000 }, async t => {
  const browser = await openBrowser(t);
  if (!browser) return;
  const { send, evaluate, waitFor } = browser;
  const token = 'only-for-test';
  const { base } = await startRelay(t, token);
  const resize = width => send('Emulation.setDeviceMetricsOverride', {
    width, height: 900, deviceScaleFactor: 1, mobile: false,
  });
  const boxes = selector => evaluate(`Array.from(document.querySelectorAll('${selector}'), el => {
    const { x, y, width, bottom } = el.getBoundingClientRect();
    return { x, y, width, bottom };
  })`);
  await resize(1440);
  await joinClient(t, base, '甲', 'first');
  await send('Page.navigate', { url: base + '/?admin=' + token });
  await waitFor('!!document.querySelector(".room-block-people .member")');
  const [single] = await boxes('.room-block');
  assert.equal(single.width, 380);
  await joinClient(t, base, '', 'waiting');
  await waitFor('!!document.querySelector(".room-block-lobby")');
  await joinClient(t, base, 'long-room-name-0123456789', 'second');
  await joinClient(t, base, '丙', 'third');
  await waitFor('document.querySelectorAll(".room-block").length === 4');
  const before = await boxes('.room-block');
  assert.equal(new Set(before.slice(0, 3).map(r => r.x)).size, 3);
  assert(before.slice(0, 3).every(r => r.y === single.y && r.width === single.width));
  assert(before[3].y >= before[0].bottom && before[3].x === single.x);
  assert(await evaluate('document.querySelector("#t-rooms").lastElementChild.matches(".room-block-lobby")'));

  await joinClient(t, base, '甲', 'more');
  await waitFor('document.querySelectorAll(".room-block:first-child .member").length === 2');
  await evaluate('document.querySelector("[data-add=bot]").click(); document.querySelector("[data-add=mirror]").click()');
  await waitFor('document.querySelectorAll(".room-block:first-child .bot").length === 2');
  const after = await boxes('.room-block');
  assert.deepEqual(after.slice(1, 3), before.slice(1, 3));
  const cards = await boxes('.room-block:first-child :is(.member, .bot)');
  assert.equal(cards.length, 4);
  assert(cards.every((card, i) => card.x === cards[0].x && card.width === cards[0].width &&
    (!i || card.y >= cards[i - 1].bottom)));

  await resize(900);
  const medium = await boxes('.room-block');
  assert(medium[0].y === medium[1].y && medium[2].y >= medium[0].bottom);
  for (const width of [430, 320]) {
    await resize(width);
    const rooms = await boxes('.room-block');
    const available = await evaluate(`(() => {
      const grid = document.getElementById('t-rooms');
      const style = getComputedStyle(grid);
      return grid.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    })()`);
    assert(rooms.every((r, i) => r.width === available && (!i || r.y >= rooms[i - 1].bottom)));
    assert(await evaluate('Array.from(document.querySelectorAll("#t-rooms, .room-block, .room-block-head, .bot")).every(el => el.scrollWidth <= el.clientWidth)'));
  }
});

test('顶栏版本链接只带分享码，下载卡片标明各平台的实际版本', { timeout: 30000 }, async t => {
  const browser = await openBrowser(t);
  if (!browser) return;
  const { send, evaluate, waitFor } = browser;
  const { base } = await startRelay(t, 'only-for-test');
  const files = require('../src/download').buildDownloadFiles('0.7.0', {
    origin: base, versions: { windows: '0.7.0', macos: '0.5.0', linux: '0.6.0' },
  });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    const previousFetch = window.fetch;
    window.fetch = (url, args) => url.startsWith('/download-info')
      ? Promise.resolve(Response.json({ version: '0.7.0', files: ${JSON.stringify(files)} }))
      : url.startsWith('/release') ? Promise.resolve(Response.json({ version: '0.7.0' })) : previousFetch(url, args);
  ` });
  await send('Page.navigate', { url: base + '/?admin=only-for-test&sharecode=CODE%2B1&extra=1#private' });
  await waitFor('document.querySelector("#s-release")?.textContent.includes("v0.7.0")');
  const href = await evaluate('document.querySelector("#s-release").href');
  assert.equal(href, base + '/download?sharecode=CODE%2B1');
  assert(await evaluate('!!document.querySelector("#s-release[target=_blank][rel~=noreferrer] svg")'));
  await send('Page.navigate', { url: href });
  await waitFor('document.querySelectorAll(".platform").length === 3');
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".platform a"), a => [a.textContent,a.href])'),
    files.map(f => ['下载 ' + f.label + ' v' + f.version, f.url]));
  for (const width of [320, 721, 1280]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'), String(width));
  }
});
