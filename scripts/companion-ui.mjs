import { readFileSync } from 'node:fs';
import { checkCompanionMenu } from './companion-menu-ui.mjs';

// Peer window (?peer=1): remote state frames drive everything. Only the
// desktop IPC, clock and canvas are simulated; observe the real production
// canvas for music sway, headphone model switches and head stack.
function installPeerMock(restore = false) {
  const realDelay = window.setTimeout.bind(window);
  const calls = [];
  const touches = [];
  const peerId = restore ? 'a'.repeat(63) + 'b' : 'remote1';
  window.__TAURI__ = {
    window: {
      getCurrentWindow: () => ({
        label: 'peer-' + peerId,
        listen: async () => () => {},
      }),
    },
    core: { async invoke(command, args) {
      calls.push(command);
      if (command === 'send_companion_touch') touches.push(args);
      if (command === 'get_pet_settings') {
        return {
          preferences: {
            character: '一二', devicesFacePet: false, keyProjection: false, opacity: 100, powerSaving: false,
            accessories: { 'builtin:airpodsMax': { enabled: false } },
          },
          sceneTop: 50, musicAvailable: true, inputEnabled: true,
        };
      }
      if (command === 'get_companion') return { peers: restore ? [
        { id: 'a'.repeat(64), character: '一二' }, { id: peerId, character: '布布' },
      ] : [] };
      return undefined;
    } },
  };
  /** peer 测试共用的模拟环境：可控时钟、整屏清除时重置的绘制记录、状态入口。 */
  function createPeerHarness() {
    let now = 1000;
    let seq = 0;
    const tasks = new Map();
    performance.now = () => now;
    window.setTimeout = (fn, ms) => {
      tasks.set(++seq, { at: now + ms, fn });
      return seq;
    };
    window.requestAnimationFrame = fn => setTimeout(() => fn(now), 16);
    window.cancelAnimationFrame = window.clearTimeout = key => tasks.delete(key);
    const check = (value, message) => { if (!value) throw new Error(message + ' at ' + now); };
    function tick(ms) {
      const until = now + ms;
      let count = 0;
      while (tasks.size) {
        const [id, job] = [...tasks].sort((a, b) => a[1].at - b[1].at)[0];
        if (job.at > until) break;
        check(++count < 20000, 'Timer spin');
        tasks.delete(id);
        now = job.at;
        job.fn();
      }
      now = until;
    }
    const settle = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
    const canvas = document.querySelector('#bear-scene');
    const ctx = canvas.getContext('2d');
    const clear = ctx.clearRect.bind(ctx);
    const transform = ctx.transform.bind(ctx);
    const stroke = ctx.stroke.bind(ctx);
    const h = {
      check, tick, settle, notes: 0, sweatDrops: 0, matrices: [],
      label: () => canvas.getAttribute('aria-label'),
      state: patch => window.__peer.onState({
        id: 'remote1', character: '一二', keyboardLayout: '87', hat: 'none', idle: null, ...patch,
      }),
      swaying: () => h.matrices.some(([a, b]) => Math.abs(b) > .01 && a > .9),
    };
    h.wearing = () => check(h.label() === '一二戴着耳机坐在键盘和鼠标前', 'Expected wearing label, got ' + h.label());
    ctx.clearRect = (...args) => {
      if (args[2] === 600 && args[3] >= 500) h.matrices.length = 0;
      clear(...args);
    };
    ctx.transform = (...args) => { h.matrices.push(args); transform(...args); };
    ctx.stroke = function (...args) {
      if (this.strokeStyle === '#ee8698' || this.strokeStyle === '#a482ce') h.notes++;
      if (this.fillStyle === '#a9e0f4' && this.globalAlpha > 0) h.sweatDrops++;
      return stroke.apply(this, args);
    };
    return h;
  }

  window.runRestoredPeerChecks = () => {
    const { check, tick, label } = createPeerHarness();
    check(label().startsWith('布布') && document.querySelector('#bear-scene').style.visibility !== 'hidden',
      'Restored the wrong peer for a long window ID');
    check(touches.length === 0, 'Untouched window sent a release');
    // Dragging a peer must not wake the local pet or suppress its native mouse events.
    const canvas = document.querySelector('#bear-scene');
    const rect = canvas.closest('.scene-stage').getBoundingClientRect();
    function pointer(type, dx = 0) {
      canvas.dispatchEvent(new PointerEvent(type, {
        pointerId: 1, isPrimary: true, pointerType: 'mouse', bubbles: true,
        button: 0, buttons: type === 'pointercancel' ? 0 : 1,
        clientX: rect.left + (280 + dx) * rect.width / 600,
        clientY: rect.bottom - 330 * rect.width / 600,
      }));
      tick(100);
    }
    pointer('pointerdown');
    pointer('pointermove', 18);
    pointer('pointercancel');
    check(touches.some(t => t.kind === 'rub' && t.x > 0 && t.to === peerId), 'Missing peer drag');
    check(touches.at(-1)?.on === false && !calls.includes('set_gesture_active'), 'Peer drag did not release cleanly');
    touches.length = 0;
    window.__peer.playTouchFromMenu('rub');
    tick(2400);
    check(touches.length > 1 && touches.every(frame => frame.target === 'peer' && frame.to === peerId),
      'A gesture was not addressed to the restored peer');
    check(touches.at(-1).on === false && touches.filter(frame => !frame.on).length === 1,
      'A gesture must end with one release');

    // Stop rendering before the rate limit expires. The final move and heartbeat
    // must still arrive, and closing the window must cancel both.
    touches.length = 0;
    window.__peer.playTouchFromMenu('rub');
    tick(40);
    window.requestAnimationFrame = () => 0;
    tick(100);
    check(touches.length >= 2 && touches.at(-1).x !== touches[0].x, 'Lost the last movement between frames');
    const count = touches.length;
    tick(200);
    check(touches.length === count + 1 && touches.at(-1).x === touches[count - 1].x, 'Missing hold heartbeat');
    window.dispatchEvent(new Event('pagehide'));
    tick(500);
    check(touches.length === count + 2 && !touches.at(-1).on, 'Gesture outlived the window');
  };

  window.runPeerPackChecks = async pack => {
    const { state, label, settle, check } = createPeerHarness();
    const canvas = document.querySelector('#bear-scene');
    // Vector runtime imports need a real event-loop turn outside the simulated clock.
    const waitForMember = async name => {
      for (let i = 0; i < 200 && label() !== name; i++) {
        await new Promise(resolve => realDelay(resolve, 10));
      }
    };
    const loads = [];
    const invoke = window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke = (cmd, args) => cmd === 'load_character_pack'
      ? new Promise((resolve, reject) => loads.push({ resolve, reject }))
      : invoke(cmd, args);
    const [first, second] = pack.manifest.members;
    const select = member => ({ packId: pack.manifest.id, memberId: member.id });
    state({ selection: select(first) });
    state({
      selection: select(first), keyboardLayout: '104',
      headphones: { on: true, color: 'bear-pink', model: 'beihaiBear' },
    });
    check(label().includes('正在戴上耳机'), 'Second state skipped the headphone transition while loading a pack');
    check(canvas.style.visibility === 'hidden', 'Default character flashed before first pack');
    loads.at(-1).resolve(pack);
    await waitForMember(first.name);
    check(canvas.style.visibility !== 'hidden' && label() === first.name, 'Peer still hidden after overlapping states');
    state({ selection: select(first), music: true });
    check(loads.length === 1, 'Repeated peer state reloaded the same pack');

    state({ selection: select(second) });
    await settle();
    check(loads.length === 1 && label() === second.name, 'Switching members reloaded the pack');

    // A legacy state must also supersede a pending external selection.
    state({ selection: { packId: 'example.other', memberId: 'leaf' } });
    const late = loads.at(-1);
    state({ character: '布布' });
    late.resolve(pack);
    await settle();
    check(label().startsWith('布布'), 'Late pack displaced the current builtin');

    state({ selection: select(first) });
    state({ selection: select(second) });
    check(loads.length === 3, 'A pending load was not shared between members');
    loads.at(-1).reject(new Error('missing pack'));
    await settle();
    check(label().startsWith('一二'), 'Failed pack did not restore builtin');
    state({ selection: select(first) });
    state({ selection: select(second) });
    loads.at(-1).resolve(pack);
    await waitForMember(second.name);
    check(label() === second.name, 'Failed selection could not be retried');
  };

  window.runPeerChecks = async () => {
    const h = createPeerHarness();
    const { check, tick, settle, label, state, wearing } = h;

    // First frame: Beihai Bear + listening -> sway and floating notes.
    state({ headphones: { on: true, color: 'bear-pink', model: 'beihaiBear' }, music: true });
    await settle();
    check(label() === '一二正在听歌', 'Expected listening label, got ' + label());
    h.notes = 0;
    tick(1200);
    check(h.notes > 0, 'Peer window did not draw music notes');
    check(h.swaying(), 'Peer window did not sway to music');
    check(!calls.includes('ai_status'), 'Peer window must not read local AI sessions');
    check(!calls.includes('set_music_monitor'), 'Peer window must not toggle the main music monitor');
    check(!calls.includes('set_companion_headphones') && !calls.includes('set_companion_music'),
      'Peer window must not publish local state');

    // Music stops -> sway fades out and the label returns to wearing.
    state({ headphones: { on: true, color: 'bear-pink', model: 'beihaiBear' }, music: false });
    await settle();
    tick(1200);
    wearing();

    document.querySelector('#bear-scene').dispatchEvent(new CustomEvent('pet-ai-action', { detail: 'aiThink' }));
    tick(500);
    wearing();

    window.__peer.onOp({ op: '按 CapsLock' });
    tick(2000);
    check(document.querySelector('#press-status').textContent.includes('松开 Caps'),
      'Peer waited for a Caps Lock release');

    const type = () => {
      window.__peer.onOp({ op: '按 KeyA' });
      tick(80);
      window.__peer.onOp({ op: '松开 KeyA' });
      tick(120);
    };
    for (let i = 0; i < 15; i++) type();
    check(h.sweatDrops === 0, 'Peer started sweating too early');
    type();
    type();
    check(h.sweatDrops > 0, 'Peer did not sweat during rapid typing');
    tick(700);
    h.sweatDrops = 0;
    type();
    check(h.sweatDrops === 0, 'Peer kept sweating after a typing break');
    tick(500);

    // A peer ignores local AI sessions but plays actual remote animation frames.
    for (const [kind, text] of Object.entries({
      aiThink: '托腮思考', aiType: '专注敲键', aiRaise: '举爪提醒',
      aiCelebrate: '开心庆祝', aiCrazy: '懊恼抓狂',
    })) {
      window.__peer.onAnim({ kind, on: true });
      tick(450);
      check(label().includes(text), 'Missing peer animation ' + kind + ': ' + label());
      tick(4600);
      wearing();
    }

    // A displayed transparent peer can be reported hidden, with rAF suspended.
    const raf = window.requestAnimationFrame;
    window.requestAnimationFrame = () => { throw new Error('Hidden peer relied on rAF'); };
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    for (const [kind, text] of [['cellExperiment', '正在做实验'], ['sleep', '打瞌睡']]) {
      window.__peer.onAnim({ id: 'remote1', kind, on: true, ms: null, elapsed: 900000 });
      tick(6000);
      window.__peer.onOp({ op: '移动鼠标 +12,+3' });
      window.__peer.playTouchFromMenu('headStack');
      h.matrices.length = 0;
      tick(2000);
      check(label().includes(text) && h.matrices.length > 0, 'Lost peer animation: ' + label());
      window.__peer.onAnim({ id: 'remote1', kind, on: false });
      tick(6500);
      wearing();
    }
    delete document.hidden;
    window.requestAnimationFrame = raf;
    document.dispatchEvent(new Event('visibilitychange'));

    // Switching model while wearing: take off the old pair, then put on EarPods.
    state({ headphones: { on: true, color: '', model: 'earPods' }, music: false });
    await settle();
    check(label().includes('摘下耳机'), 'Expected take-off when the remote changes model, got ' + label());
    tick(3400);
    check(label().includes('戴上耳机'), 'Expected EarPods put-on after model change, got ' + label());
    tick(3500);
    wearing();

    // Head stack while wearing EarPods: the visitor knocks them off, then they come back.
    window.__peer.onAnim({ kind: 'headStack', on: true });
    await settle();
    check(label().includes('叠叠乐'), 'Expected headStack label, got ' + label());
    // Right after the anim frame comes the state frame for the same action, carrying
    // elapsed and the remaining ms. It must not interrupt the running action (the
    // opening turn/peek is only played from the start when the action is not restarted).
    tick(300);
    window.__peer.onAnim({ kind: 'headStack', on: true, ms: 4100, elapsed: 300 });
    await settle();
    check(label().includes('叠叠乐'), 'Repeated headStack state interrupted the action');
    tick(11700);
    wearing();

    // 右键对方窗口的「叠叠乐」走 playTouchFromMenu：在对方角色身上直接演，耳机被拍掉再戴回。
    window.__peer.playTouchFromMenu('headStack');
    await settle();
    check(label().includes('叠叠乐'), 'playTouchFromMenu headStack did not start');
    tick(12000);
    wearing();

    // Music arriving in a later state frame (not the first one) must still start swaying.
    // Keep the current EarPods model so this only changes music.
    state({ headphones: { on: true, color: '', model: 'earPods' }, music: true });
    await settle();
    // A repeated state with the same music value must not restart the 800ms fade-in delay.
    tick(400);
    state({ headphones: { on: true, color: '', model: 'earPods' }, music: true });
    await settle();
    tick(500);
    check(label() === '一二正在听歌', 'Expected listening after later state, got ' + label());
    h.notes = 0;
    tick(1200);
    check(h.notes > 0, 'Later music state did not draw notes');

    // 远端自动待机摸鱼：Rust 帧把缺省的 ms 序列化成 null。摘耳机途中收到时先排队，
    // 摘完再开始演；null 不能被当成 0ms 让动作一起步就收尾（否则只剩摘下耳机）。
    state({ headphones: { on: false, color: '', model: 'earPods' }, music: false });
    await settle();
    check(label().includes('摘下耳机'), 'Expected take-off before queued auto fishing, got ' + label());
    window.__peer.onAnim({ id: 'remote1', kind: 'fishing', on: true, ms: null });
    await settle();
    tick(3600);
    check(label() === '一二正在摸鱼', 'Queued auto fishing with null ms was dropped, label: ' + label());
    tick(800);
    check(label() === '一二正在摸鱼', 'Queued auto fishing ended immediately, label: ' + label());
    window.__peer.onAnim({ id: 'remote1', kind: 'fishing', on: false });
    await settle();
    state({ headphones: { on: true, color: '', model: 'earPods' }, music: false });
    await settle();
    tick(5200);
    wearing();
  };

  // Join sequence from the relay tester: hello has no music, the following state
  // carries music:true, and entrance arrives right after. The peer window must
  // still be swaying once the entrance and the headphone re-put-on finish.
  window.runJoinMusicChecks = async () => {
    const h = createPeerHarness();
    const { check, tick, settle, label, state } = h;
    const headphones = { on: true, color: 'bear-pink', model: 'beihaiBear' };

    state({ headphones, music: false });
    await settle();
    check(label() === '一二戴着耳机坐在键盘和鼠标前', 'Expected wearing label, got ' + label());
    state({ headphones, music: true });
    await settle();
    window.__peer.onAnim({ kind: 'entrance', on: true });
    await settle();
    tick(9000);
    check(label() === '一二正在听歌', 'Join music did not survive entrance, label: ' + label());
    h.notes = 0;
    tick(1200);
    check(h.notes > 0, 'Join music did not draw notes after entrance');
    check(h.swaying(), 'Join music did not sway after entrance');
  };
}

// Delay IPC writes while the actual menu processes an unrelated state refresh.
async function checkRoomWrites() {
  const mock = window.__menuMock;
  const core = window.__TAURI__.core;
  const invoke = core.invoke;
  const code = document.querySelector('#room-code');
  const nick = document.querySelector('#room-nick');
  const auto = document.querySelector('#room-auto');
  const action = document.querySelector('#room-action');
  const note = document.querySelector('#room-error');
  const mouseClick = button => button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  const settle = () => new Promise(resolve => requestAnimationFrame(resolve));
  const input = (el, value) => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let fail;
  core.invoke = async (cmd, args) => {
    if (cmd === fail) throw new Error('write failed');
    if (cmd === 'save_companion_draft') await gate;
    return invoke(cmd, args);
  };
  mouseClick(action);
  await settle();
  if (mock.roomInvokes.shift()?.cmd !== 'leave_companion') throw new Error('Could not leave initial room');
  input(code, 'first');
  await Promise.resolve();
  input(code, 'before-toggle');
  mouseClick(auto);
  input(code, 'discard');
  input(code, 'final');
  input(nick, '新昵称');
  mouseClick(action);
  mock.state.room = { ...mock.state.room, autoJoin: true };
  mock.emit('pet-menu-opened', null);
  await settle();
  if (!auto.disabled || !code.readOnly || !nick.readOnly || auto.getAttribute('aria-checked') !== 'false') {
    throw new Error('An old menu refresh changed the pending join');
  }
  release();
  await settle();
  const writes = mock.roomInvokes.map(({ cmd, args }) => cmd === 'save_companion_draft' ? args.room : cmd);
  const joined = mock.roomInvokes.at(-1)?.args;
  if (writes.join(',') !== 'first,before-toggle,set_companion_auto_join,final,join_companion'
    || joined.room !== 'final' || joined.nickname !== '新昵称' || joined.autoJoin !== false) {
    throw new Error('Out-of-order room writes: ' + JSON.stringify(mock.roomInvokes));
  }

  fail = 'set_companion_auto_join';
  mouseClick(auto);
  await settle();
  if (auto.getAttribute('aria-checked') !== 'false' || note.textContent !== 'write failed') {
    throw new Error('Failed auto-join toggle was not rolled back');
  }
  fail = 'leave_companion';
  mouseClick(action);
  await settle();
  if (action.disabled || action.textContent !== '退出房间' || note.hidden) throw new Error('Could not retry leave');
  fail = 'save_companion_draft';
  input(code, 'retry');
  await settle();
  if (note.textContent !== 'write failed' || code.value !== 'retry') throw new Error('Draft lost after save failure');
  mouseClick(action);
  await settle();
  if (action.textContent !== '加入房间' || code.value !== 'retry') throw new Error('Leaving lost the edited draft');
  fail = 'join_companion';
  mouseClick(action);
  await settle();
  if (action.disabled || nick.readOnly || note.textContent !== 'write failed') throw new Error('Join stayed locked');
  fail = undefined;
  mouseClick(action);
  await settle();
  if (action.disabled || action.textContent !== '退出房间' || !note.hidden || mock.state.room.joinedRoom !== 'retry') throw new Error('Could not retry room join');
}

// 原生按钮会把回车和空格转换成 click。用浏览器实际分派键鼠事件覆盖这条路径。
async function checkRoomInput({ cdp, evalJson }) {
  const key = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) {
      await cdp.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers });
    }
  };
  const click = async (id, clickCount = 1) => {
    const point = await evalJson(`
      const r = document.getElementById('${id}').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    `);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount });
    }
  };
  const commands = () => evalJson(`
    return window.__menuMock.roomInvokes.map(i => i.cmd).filter(cmd => cmd !== 'save_companion_draft').join(',');
  `);
  const drafts = () => evalJson(`
    return window.__menuMock.roomInvokes.filter(i => i.cmd === 'save_companion_draft').map(i => i.args);
  `);
  const compose = async (text, confirmed) => {
    const before = await drafts();
    await evalJson('document.activeElement.select()');
    await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    await key('Enter', 'Enter', 13);
    if ((await drafts()).length !== before.length) throw new Error('Saved unconfirmed IME text');
    await cdp.send('Input.insertText', { text: confirmed });
    const writes = await drafts();
    if (writes.length !== before.length + 1) throw new Error('Expected one confirmed draft: ' + JSON.stringify(writes));
    return writes.at(-1);
  };
  await click('room-code');
  if ((await compose('test', 'test')).room !== 'test') throw new Error('Lost room code');
  await evalJson(`
    const field = document.activeElement;
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  `);
  if ((await drafts()).length !== 1) throw new Error('Duplicate draft on final input or IME cancellation');
  await key('Enter', 'Enter', 13);
  await key('Tab', 'Tab', 9);
  if (await evalJson('return document.activeElement.id') !== 'room-nick') throw new Error('Tab left room inputs');
  if ((await compose('bubu', '布布')).nickname !== '布布') throw new Error('Lost nickname');
  await key('Tab', 'Tab', 9, 8); // Shift+Tab
  if (await evalJson('return document.activeElement.id') !== 'room-code') throw new Error('Shift+Tab left room inputs');
  const tryKeys = async id => {
    await evalJson(`document.getElementById('${id}').focus()`);
    await key('Enter', 'Enter', 13);
    await key(' ', 'Space', 32);
  };
  await tryKeys('room-auto');
  await tryKeys('room-action');
  if (await commands()) throw new Error('Keyboard changed room or auto-join');
  await click('room-action');
  await click('room-action', 2);
  await tryKeys('room-action');
  await click('room-code');
  await key('Enter', 'Enter', 13);
  if (await commands() !== 'leave_companion') throw new Error('Double click or Enter rejoined the room');
  await click('room-auto');
  await click('room-action');
  const state = await evalJson('return window.__menuMock.state.room');
  if (await commands() !== 'leave_companion,set_companion_auto_join,join_companion'
    || state.joinedRoom !== 'test' || state.joinedNickname !== '布布' || state.autoJoin
    || await evalJson('return window.__menuMock.closedActions.length')) {
    throw new Error('Mouse-only room actions failed: ' + JSON.stringify(state));
  }
}

export async function checkCompanionUI(withPage, port, baseUrl, menuMockScript) {
  const init = '(' + installPeerMock.toString() + ')()';
  await withPage(port, 600, 550, init, async ({ goto, evalJson }) => {
    await goto(baseUrl + '/index.html?peer=1');
    await evalJson('return window.runPeerChecks()');
  });
  await withPage(port, 600, 550, init, async ({ goto, evalJson }) => {
    await goto(baseUrl + '/index.html?peer=1');
    await evalJson('return window.runJoinMusicChecks()');
  });
  await withPage(port, 600, 550, init, async ({ goto, evalJson }) => {
    const root = new URL('../examples/character-packs/sprouts-starter/', import.meta.url);
    const read = name => JSON.parse(readFileSync(new URL(name, root), 'utf8'));
    const manifest = read('manifest.json');
    const models = Object.fromEntries(manifest.members.map(m => [m.model, read(m.model)]));
    await goto(baseUrl + '/index.html?peer=1');
    await evalJson('return window.runPeerPackChecks(' + JSON.stringify({ manifest, models }) + ')');
  });
  await withPage(port, 600, 550, '(' + installPeerMock.toString() + ')(true)', async ({ goto, evalJson }) => {
    await goto(baseUrl + '/index.html?peer=1');
    await evalJson('return window.runRestoredPeerChecks()');
  });
  for (const check of [checkCompanionMenu, checkRoomWrites]) {
    await withPage(port, 600, 420, menuMockScript, async ({ goto, evalJson }) => {
      await goto(baseUrl + '/pet-menu.html');
      await evalJson('return (' + check.toString() + ')()');
    });
  }
  await withPage(port, 600, 420, menuMockScript, async page => {
    await page.goto(baseUrl + '/pet-menu.html');
    await checkRoomInput(page);
  });
}
