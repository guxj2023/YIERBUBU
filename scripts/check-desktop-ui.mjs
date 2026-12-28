#!/usr/bin/env node
/**
 * E2 & E3: Headless Chromium UI verification for settings.html, pet-menu.html, and index.html.
 *
 * Tests the REAL production Vite build (no source code forks) in HeadlessChrome:
 *   1. E2 Browser mode (no window.__TAURI__):
 *      - index.html renders builtin canvas without errors
 *      - settings.html hides #character-packs-panel (does not expose unavailable import controls)
 *   2. E2 Desktop mode (settings.html with mocked window.__TAURI__):
 *      - Renders installed external packs with pure text (XSS payload renders literally, 0 injected tags)
 *      - Handles very long pack/member names & duplicate member display names across packs cleanly
 *      - Checks minimum settings viewport width (360px): no horizontal overflow (scrollWidth <= clientWidth)
 *      - Distinct (packId, memberId) buttons send exact request_character_selection payload
 *      - Displays capability tags, pending hidden-window status ("显示桌宠后生效"), fallback reason, errors
 *      - Active pack uninstall button is disabled ("使用中"); switching to builtin re-enables & completes uninstall
 *      - Only external pack accessories stay in settings; builtin appearance/size/opacity/room controls are gone
 *      - Changing opacity / keyboardLayout does NOT reset active external pack back to builtin
 *      - Version & updates section includes share row: copy download link / open download page
 *      - Keyboard focusability & aria-pressed semantics
 *   3. E3 Custom pet menu (pet-menu.html with mocked window.__TAURI__):
 *      - Builtin mode: warm/cool theme, 3-level categorized submenu intact, exclusive action label flips
 *      - Accessory rows: one row per hat/headphones (value + inline wear switch, click row for options);
 *        submenu options stay checked while off, colors always visible, stable panel height
 *      - Scale, opacity controls and room panel render state and apply actions
 *      - Room panel: typing room/nickname auto-saves drafts, auto-join toggle persists, join/leave stay in-menu
 *      - External member with 0 menu actions: #interact-trigger hidden, builtin-only submenus hidden
 *      - External member with custom actions: #interact-trigger visible, #submenu-custom-interact populated,
 *        clicking emits close_pet_menu with { interactAction: { actionId, selectionVersion } }
 *      - Text scaling simulation (150% font size): 3-level menu fits measured layout without clipping
 *
 * Usage:
 *   node scripts/check-desktop-ui.mjs [--browser <path>]
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowserBinary, launchChrome } from './headless-chrome.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const fullPath = path.join(rootDir, rel);
      if (!fullPath.startsWith(rootDir) || !fs.existsSync(fullPath)) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      const ext = path.extname(fullPath);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    // A crashed browser cannot reply to outstanding commands. Don't leave CI waiting.
    this.ws.addEventListener('close', ({ code }) => {
      for (const { reject } of this.pending.values()) reject(new Error('CDP disconnected (' + code + ')'));
      this.pending.clear();
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    if (this.ws.readyState !== WebSocket.OPEN) throw new Error('CDP disconnected before ' + method);
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
  }
  close() {
    this.ws.close();
  }
}

async function withPage(port, width, height, initScript, fn) {
  const createResp = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
  const target = await createResp.json();
  const cdp = new CdpClient(target.webSocketDebuggerUrl);
  try {
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    // Windows Server CI disables OS animations by default, which maps to
    // prefers-reduced-motion: reduce in Chromium and suppresses AI reactions.
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
    });
    if (initScript) {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: initScript });
    }
    const evalJson = async (expression) => {
      const res = await cdp.send('Runtime.evaluate', {
        expression: `(async () => { ${expression} })()`,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        const text = res.exceptionDetails.exception?.description || res.exceptionDetails.text;
        throw new Error(`Page eval failed: ${text}`);
      }
      return res.result?.value;
    };
    const goto = async (url) => {
      await cdp.send('Page.navigate', { url });
      await evalJson(`
        await new Promise((resolve) => {
          if (document.readyState === 'complete') return setTimeout(resolve, 60);
          window.addEventListener('load', () => setTimeout(resolve, 60), { once: true });
        });
      `);
    };
    return await fn({ cdp, goto, evalJson });
  } finally {
    cdp.close();
    await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(() => {});
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

// Exercise the production index entry point. Only the desktop IPC, clock and
// pointer capture are simulated. Observe the actual canvas, never call the runtime.
function installPetMock(pack, mac = false, testCollaboration = false) {
  const handlers = {};
  const realDelay = window.setTimeout.bind(window);
  let warm;
  window.requestIdleCallback = callback => { warm = callback; };
  let ready;
  const startup = new Promise(resolve => { ready = resolve; });
  let version = 1;
  let requestSeq = 0;
  const packId = pack?.manifest.id ?? 'builtin.yierbubu';
  const prefs = {
    character: '一二', devicesFacePet: false, keyProjection: !pack, opacity: 100, powerSaving: false,
    accessories: pack ? {
      [packId + ':leaf:hat']: { enabled: true, variant: 'red' },
      [packId + ':bud:hat']: { enabled: true, variant: 'blue' },
    } : { 'builtin:airpodsMax': { enabled: true, model: testCollaboration ? 'earPods' : undefined } },
  };
  const selection = memberId => ({ packId, memberId });
  const emit = (name, payload) => handlers[name]({ payload });
  const confirmations = [];
  const monitors = [];
  const teamStates = [];
  const animCalls = [];
  let actionCatalog = [];
  let companionIdle;
  window.__TAURI__ = {
    window: { getCurrentWindow: () => ({ listen: async (key, handler) => { handlers[key] = handler; } }) },
    core: { async invoke(command, args) {
      if (command === 'ai_status') return {
        revision: 0, preferences: { codex: false, claude: false, reactions: false, team: false },
        codex: { active: 0, pending: 0 }, claude: { active: 0, pending: 0 }, notice: null,
      };
      if (command === 'set_music_monitor') monitors.push(args);
      if (command === 'set_pet_team_active') {
        teamStates.push({
          active: Boolean(args?.active),
          partnerPresent: Boolean(args?.partnerPresent ?? args?.active),
        });
      }
      if (command === 'register_pet_actions') actionCatalog = args.actions;
      if (command === 'send_companion_anim') animCalls.push(args);
      if (command === 'set_companion_idle') companionIdle = args.elapsedMs;
      if (command === 'get_pet_settings') {
        await startup;
        return { preferences: prefs, sceneTop: 50, musicAvailable: true, lowPowerMode: mac ? false : undefined,
          inputEnabled: true, characterSelection: selection(pack ? 'leaf' : 'yier'), selectionVersion: version };
      }
      if (command === 'load_character_pack') return pack;
      if (command === 'set_character_selection') {
        if (args.requestSeq !== requestSeq) throw new Error('Bad request sequence');
        const snapshot = { ...args, version: ++version };
        emit('pet-character-selection', snapshot);
        return snapshot;
      }
      if (command === 'confirm_pet_exit') confirmations.push(performance.now());
    } },
  };
  window.runPetChecks = async () => {
    const check = (value, message) => { if (!value) throw new Error(message + ' at ' + now); };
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
    function tick(ms) {
      const until = now + ms;
      let count = 0;
      while (tasks.size) {
        const [id, job] = [...tasks].sort((a, b) => a[1].at - b[1].at)[0];
        if (job.at > until) break;
        check(++count < 10000, 'Timer spin');
        tasks.delete(id);
        now = job.at;
        job.fn();
      }
      now = until;
    }
    const canvas = document.querySelector('#bear-scene');
    canvas.setPointerCapture = () => {};
    const ctx = canvas.getContext('2d');
    const clear = ctx.clearRect.bind(ctx);
    const transform = ctx.transform.bind(ctx);
    const fill = ctx.fill.bind(ctx);
    let frames = 0;
    let matrices = [];
    let hats = [];
    ctx.clearRect = (...args) => {
      // Keyboard patches and desk caches can also clear subrectangles.
      if (args[2] === 600 && args[3] >= 500) { frames++; matrices = []; hats = []; }
      clear(...args);
    };
    ctx.transform = (...args) => { matrices.push(args); transform(...args); };
    if (pack) ctx.fill = (...args) => {
      if (ctx.fillStyle === '#f30123' || ctx.fillStyle === '#3102ff') hats.push(ctx.fillStyle);
      fill(...args);
    };
    // A scale of 1 and a seat at (120,150) put the model origin at (180,168).
    const translated = dy => matrices.some(([a, , , d, x, y]) =>
      a === 1 && d === 1 && x === 180 && Math.abs(y - 168 - dy) < 0.01);
    const settle = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
    const switchTo = async memberId => {
      emit('pet-activate-selection', { requestSeq: ++requestSeq, selection: selection(memberId) });
      await settle();
    };
    if (!pack) {
      // Force a daytime phone idle and skip random short actions.
      Date.prototype.getHours = () => 12;
      Math.random = () => 0.9;
      ready();
      await settle();
      await warm();
      const label = () => canvas.getAttribute('aria-label');
      const wearing = member => check(label() === member + '戴着耳机坐在键盘和鼠标前', 'Expected headphones, got ' + label());
      const checkHeadphonesThroughout = (color, action, play) => {
        const stroke = ctx.stroke;
        const wornFrames = new Set();
        const first = frames;
        ctx.stroke = function (...args) {
          if (this.strokeStyle === color) wornFrames.add(frames);
          return stroke.apply(this, args);
        };
        try {
          play();
        } finally {
          ctx.stroke = stroke;
        }
        check(frames > first && wornFrames.size === frames - first, 'Headphones disappeared during ' + action);
      };
      const checkPhoneIdle = (member, headphoneStroke) => {
        emit('pet-input', { kind: 'activity' });
        tick(118000);
        wearing(member);
        music(true);
        tick(1999);
        check(label() === member + '正在听歌', 'Missing rhythm before phone idle');
        checkHeadphonesThroughout(headphoneStroke, 'phone idle or exit', () => {
          tick(1);
          check(label().includes('玩手机'), 'Music changed phone idle deadline, got ' + label());
          music(false);
          tick(5000);
          check(label().includes('玩手机'), 'Phone idle stopped early');
          emit('pet-input', { kind: 'activity' });
          tick(700);
        });
        wearing(member);
      };
      const checkPartnerAction = (id, name, color, member) => {
        checkHeadphonesThroughout(color, id, () => {
          emit('pet-interact', id);
          tick(1650);
          check(label().includes(name), 'Headphones delayed ' + id);
          emit('pet-input', { kind: 'activity' });
          tick(1800);
          check(label().includes(name), 'Activity interrupted ' + id + ' during departure');
          tick(1200);
          wearing(member);
        });
      };
      // Phone and fishing alternate. Interrupt fishing while taking off the headphones.
      const interruptFishing = member => {
        emit('pet-input', { kind: 'activity' });
        tick(120000);
        check(label().includes('摘下耳机'), 'Fishing should still require take-off');
        emit('pet-input', { kind: 'activity' });
        tick(1000);
        wearing(member);
      };
      const requestAction = detail => canvas.dispatchEvent(new CustomEvent('pet-ai-action', { detail }));
      const requestResult = detail => canvas.dispatchEvent(new CustomEvent('pet-ai-result', { detail }));
      const group = (active, workers, kind, pending = 0, enabled = true) =>
        canvas.dispatchEvent(new CustomEvent('pet-ai-group', {
          cancelable: true, detail: { active, workers, kind, pending, enabled },
        }));
      const hasYes = () => {
        const data = ctx.getImageData(180, 70, 220, 165).data;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] === 255 && data[i + 1] === 121 && data[i + 2] === 125 && data[i + 3] === 255) return true;
        }
        return false;
      };
      if (testCollaboration) {
        // Start during each member's EarPods transition. The entire protected timeline must
        // remain visible after the last put-on frame, including its first and last beats.
        const duringPutOn = (id, name, duration, member) => {
          check(label().includes('戴上耳机'), 'Expected EarPods transition before ' + id);
          emit('pet-interact', 'tea');
          emit('pet-interact', id);
          for (let i = 0; i < 350 && label().includes('戴上耳机'); i++) tick(10);
          check(label().includes(name), 'Missing first frame for ' + id + ': ' + label());
          tick(duration - 30);
          check(label().includes(name), 'Headphone transition consumed part of ' + id);
          tick(60);
          wearing(member);
        };
        tick(3100);
        duringPutOn('cheekKiss', '亲亲', 4410, '一二');
        // Superseding an EarPods take-off reverses back to wearing before starting the protected clock.
        emit('pet-interact', 'stretch');
        tick(1500);
        check(label().includes('摘下耳机'), 'Expected EarPods take-off before cheekKiss reversal');
        emit('pet-interact', 'cheekKiss');
        check(label().includes('戴上耳机'), 'Compatible cheekKiss did not reverse EarPods take-off: ' + label());
        for (let i = 0; i < 200 && label().includes('戴上耳机'); i++) tick(10);
        check(label().includes('亲亲'), 'Missing first frame for cheekKiss after reversal: ' + label());
        tick(4410 - 30);
        check(label().includes('亲亲'), 'Reversed EarPods transition consumed part of cheekKiss');
        tick(60);
        wearing('一二');
        await switchTo('bubu');
        tick(8300);
        await settle();
        duringPutOn('nuzzle', '贴贴', 4500, '布布');

        let revision = 0;
        const send = (kind, reactions, active, attention = 'none', codex = true) => emit('pet-ai-status', {
          revision: ++revision,
          preferences: { codex, claude: false, team: true, reactions, actions: { attention } },
          codex: { active, pending: Number(kind === 'attention') }, claude: { active: 0, pending: 0 },
          notice: kind ? { tool: 'codex', kind } : null,
        });
        const advanceTeamCooldown = () => {
          for (let i = 0; i < 2; i++) {
            tick(95000);
            emit('pet-input', { kind: 'activity' });
          }
        };
        const reminder = document.querySelector('#ai-announcement');
        send('start', false, 2);
        check(reminder.textContent.includes('2 个会话'), 'Disabled motion lost group reminders');
        send('testing', false, 2);
        tick(5300);
        wearing('布布');
        send(null, false, 0);
        send('start', true, 2);
        tick(5300);
        check(label().includes('布布正在和伙伴协作打字'), 'Missing Bubu collaboration');
        send(null, false, 2);
        wearing('布布');
        send('testing', false, 2);
        tick(3000);
        wearing('布布');
        send(null, false, 0);
        // Turning off all AI tools mid-collaboration while reactions stays checked also stops immediately.
        advanceTeamCooldown();
        send('start', true, 2);
        tick(5300);
        check(label().includes('布布正在和伙伴协作打字'), 'Second Bubu collaboration did not start');
        send(null, true, 0, 'none', false);
        wearing('布布');
        advanceTeamCooldown();
        send('start', true, 2);
        tick(5300);
        send('attention', true, 2);
        requestAction('aiType');
        check(label().includes('协作打字'), 'Silent approval consumed an unrelated action');
        send('attention', true, 2, 'cheekRub');
        check(label().includes('协作打字'), 'Incompatible approval replaced a wearing pair');
        send('attention', true, 2, 'aiRaise');
        tick(400);
        check(label().includes('举爪提醒'), 'Default aiRaise did not raise paw in-place on Bubu: ' + label());
        send('resume', true, 2, 'aiRaise');
        tick(400);
        check(label().includes('协作打字'), 'Partner left after in-place aiRaise resolved: ' + label());
        send('attention', true, 2, 'tea');
        tick(400);
        check(label().includes('喝热茶'), 'Custom approval ignored: ' + label());
        send('resume', true, 2);
        tick(1000);
        wearing('布布');
        send(null, true, 0);
        // An approval arriving during teamHighFive/exit waits for guest exit and resists routine aiType overwrites.
        advanceTeamCooldown();
        send('start', true, 2);
        tick(5300);
        send('end', true, 1);
        send('end', true, 0);
        send('attention', true, 1, 'tea');
        requestAction('aiType');
        tick(400);
        check(label().includes('击掌庆祝'), 'Approval during finishing aborted high-five: ' + label());
        tick(2000);
        requestAction('aiType');
        check(label().includes('蹬桌下班'), 'Guest exit truncated before handing off queued approval: ' + label());
        tick(2500);
        check(label().includes('喝热茶'), 'Queued custom approval lost or overwritten during guest exit: ' + label());
        send('resume', true, 1, 'tea');
        tick(1000);
        wearing('布布');

        // Manual solo work actions and 90s manual partner help work without any AI tool enabled.
        send(null, false, 0, 'none', false);
        emit('pet-interact', 'aiThink');
        tick(500);
        check(label().includes('托腮思考'), 'Manual aiThink did not play without AI tools: ' + label());
        tick(4100);
        wearing('布布');

        // aiThink starts the three-minute short-idle cooldown. Let it expire before testing the pair.
        advanceTeamCooldown();
        teamStates.length = 0;
        // Force the next eligible random action to be tea.
        Math.random = () => 0;
        emit('pet-partner-help', true);
        check(teamStates.at(-1)?.active === true && teamStates.at(-1)?.partnerPresent === true,
          'Manual partner help did not report active + present team state');
        tick(5300);
        check(label().includes('布布正在和伙伴协作打字'), 'Manual partner help did not enter working: ' + label());
        // Pair-only menu actions (headStack / nuzzle / cheekKiss) are blocked while both bears are on screen.
        emit('pet-interact', 'headStack');
        emit('pet-interact', 'nuzzle');
        tick(200);
        check(label().includes('布布正在和伙伴协作打字'), 'Pair action interrupted duo collaboration: ' + label());
        // Stray AI status with tools disabled must not interrupt manual partner help.
        send(null, false, 0, 'none', false);
        tick(800);
        check(label().includes('布布正在和伙伴协作打字'), 'Disabled AI status interrupted manual partner help');
        // 40s, 60s, 80s trigger teamReview (and NO random actions trigger at 25-45s or later); 90s triggers teamHighFive then exit.
        tick(34100); // ~40.4s
        check(label().includes('协作思考'), 'Manual partner help missed 40s teamReview: ' + label());
        tick(2000);
        check(label().includes('协作打字'), 'Manual partner help did not resume working after 40s review');
        tick(18000); // ~60.4s
        check(label().includes('协作思考'), 'Manual partner help missed 60s teamReview: ' + label());
        tick(2000);
        check(label().includes('协作打字'), 'Manual partner help did not resume working after 60s review');
        tick(18000); // ~80.4s
        check(label().includes('协作思考'), 'Manual partner help missed 80s teamReview: ' + label());
        tick(2000);
        check(label().includes('协作打字'), 'Manual partner help did not resume working after 80s review');
        tick(8000); // ~90.4s
        check(label().includes('击掌庆祝'), 'Manual partner help missed 90s teamHighFive: ' + label());
        check(teamStates.at(-1)?.active === false && teamStates.at(-1)?.partnerPresent === true,
          '90s high-five should clear leave label while keeping partnerPresent true');
        tick(2000);
        check(label().includes('蹬桌下班'), 'Manual partner help did not transition to exit after high-five');
        emit('pet-interact', 'headStack');
        emit('pet-interact', 'nuzzle');
        check(label().includes('蹬桌下班'), 'Pair action interrupted guest exit');
        tick(2800);
        check(teamStates.at(-1)?.active === false && teamStates.at(-1)?.partnerPresent === false,
          'Partner exit did not clear partnerPresent');
        wearing('布布');
        // A random action hidden by the pair would have restarted the cooldown and blocked this tea.
        for (let elapsed = 0; elapsed < 45000 && !label().includes('喝热茶'); elapsed += 500) tick(500);
        check(label().includes('喝热茶'), 'Expected the first random tea after collaboration, got ' + label());
        Math.random = () => 0.9;
        tick(8000);
        wearing('布布');

        // Manual partner leave skips teamHighFive and exits directly.
        teamStates.length = 0;
        emit('pet-partner-help', true);
        check(teamStates.at(-1)?.active === true && teamStates.at(-1)?.partnerPresent === true,
          'Second manual partner help did not report active state');
        tick(6000);
        check(label().includes('协作打字'), 'Second manual partner help did not enter working');
        emit('pet-partner-help', false);
        check(teamStates.at(-1)?.active === false && teamStates.at(-1)?.partnerPresent === true,
          'Manual partner leave should clear active while partner is still exiting');
        tick(100);
        check(label().includes('蹬桌下班') && !label().includes('击掌庆祝'), 'Manual partner leave must skip high-five: ' + label());
        tick(2800);
        check(teamStates.at(-1)?.active === false && teamStates.at(-1)?.partnerPresent === false,
          'Manual partner leave did not clear partnerPresent after exit');
        wearing('布布');

        // Partner help and solo actions share one last-request-wins queue during locked actions.
        emit('pet-interact', 'nuzzle');
        tick(1200);
        emit('pet-interact', 'tea');
        emit('pet-partner-help', true);
        tick(3200);
        check(label().includes('贴贴'), 'Queued help interrupted nuzzle');
        tick(200);
        check(label().includes('准备协作') && teamStates.at(-1)?.active,
          'Help did not replace queued tea after nuzzle: ' + label());
        tick(5200);
        check(label().includes('协作打字'), 'Queued help did not start working');
        emit('pet-partner-help', false);
        tick(2800);
        wearing('布布');

        emit('pet-interact', 'nuzzle');
        tick(1200);
        emit('pet-partner-help', true);
        emit('pet-interact', 'tea');
        tick(3500);
        check(label().includes('喝热茶'), 'Tea did not replace queued help: ' + label());
        tick(8000);
        wearing('布布');

        await switchTo('yier');
        tick(3500);
        check(label().includes('交接给一二'), 'Expected handoff before queuing help: ' + label());
        emit('pet-partner-help', true);
        for (let elapsed = 0; elapsed < 5000 && label().includes('交接给一二'); elapsed += 100) tick(100);
        check(label().includes('一二正在和伙伴准备协作'), 'Help lost during handoff: ' + label());
        tick(5300);
        check(label().includes('一二正在和伙伴协作打字'), 'New host did not start working: ' + label());
        return frames;
      }

      // A compatible menu action waits for the accessory to release the canvas.
      tick(3100);
      check(label().includes('戴上耳机'), 'Startup did not begin putting on headphones');
      requestAction('tea');
      check(label().includes('戴上耳机'), 'AI action interrupted an accessory transition');
      emit('pet-interact', 'tea');
      tick(1900);
      requestAction('boba');
      check(label().includes('喝热茶'), 'AI action interrupted a menu action');
      requestResult('aiCelebrate');
      canvas.dispatchEvent(new Event('pet-ai-stop'));
      check(label().includes('喝热茶'), 'Result interrupted a manual action');
      tick(100);
      check(label().includes('喝热茶'), 'Compatible action did not start');
      const actions = { start: 'tea', typing: 'none', command: 'none', testing: 'none',
        attention: 'cheekRub', end: 'stretch', passed: 'none', failed: 'none' };
      const requests = [];
      const collectRequest = event => requests.push(event.detail);
      canvas.addEventListener('pet-ai-action', collectRequest);
      emit('pet-ai-status', {
        revision: 1, preferences: { codex: true, claude: false, reactions: true, team: false, actions },
        codex: { active: 1, pending: 0 }, claude: { active: 0, pending: 0 }, notice: { tool: 'codex', kind: 'attention' },
      });
      canvas.removeEventListener('pet-ai-action', collectRequest);
      check(label().includes('喝热茶') && !requests.length, 'Approval interrupted a manual action');
      tick(7400);
      wearing('一二');

      if (!mac) {
        const experiment = () => emit('pet-interact', 'cellExperiment');
        const lab = () => label().includes('正在做实验');
        experiment();
        tick(600);
        emit('pet-input', { kind: 'mouseButton', button: 'left', down: true });
        tick(5000);
        wearing('一二');
        experiment();
        tick(550);
        emit('pet-visible', false);
        tick(3500);
        emit('pet-visible', true);
        tick(7200);
        check(lab() && animCalls.at(-1)?.kind === 'cellExperiment' && animCalls.at(-1).on && animCalls.at(-1).ms === null,
          'Experiment should start without a deadline: ' + label());
        for (const payload of [{ kind: 'mouse', dx: 40, dy: 10 }, { kind: 'scroll' }, { kind: 'activity' },
          { kind: 'mouseButton', button: 'middle', down: true }, { kind: 'mouseButton', button: 'middle', down: false },
          { kind: 'reset' }, { kind: 'key', code: 'KeyA', down: false }]) emit('pet-input', payload);
        requestAction('tea');
        emit('peer-action', { kind: 'headStack' });
        tick(490000);
        check(lab(), 'Experiment interrupted by movement, AI or deep sleep: ' + label());
        for (const exit of [
          () => {
            canvas.dispatchEvent(new MouseEvent('contextmenu', { button: 2 }));
            emit('pet-input', { kind: 'backgroundKey', code: 'ArrowDown', down: true });
            check(lab(), 'Navigating the menu ended the experiment');
            emit('pet-menu-closed');
            emit('pet-input', { kind: 'backgroundKey', code: 'KeyA', down: true });
          },
          () => emit('pet-input', { kind: 'mouseButton', button: 'left', down: true }),
          () => {
            // Native and browser events both arrive before the menu command.
            emit('pet-input', { kind: 'mouseButton', button: 'right', down: true });
            canvas.dispatchEvent(new PointerEvent('pointerdown', { button: 2, pointerType: 'mouse', bubbles: true }));
            canvas.dispatchEvent(new MouseEvent('contextmenu', { button: 2 }));
            emit('pet-input', { kind: 'mouseButton', button: 'left', down: true });
            tick(700);
            check(lab(), 'Opening or navigating the menu ended the experiment');
            experiment();
            emit('pet-menu-closed');
          },
        ]) {
          if (!lab()) { experiment(); tick(7200); }
          check(lab(), 'Experiment failed to restart');
          exit();
          check(!lab() && animCalls.at(-1)?.kind === 'cellExperiment' && !animCalls.at(-1).on,
            'Experiment should send off on return');
          tick(6200);
          wearing('一二');
        }
        emit('pet-interact', 'headStack');
        tick(550);
        experiment();
        emit('pet-interact', 'sleep');
        tick(2800);
        check(label().includes('叠叠乐'), 'Away selection interrupted head stack');
        tick(30000);
        emit('pet-input', { kind: 'mouse', dx: 40, dy: 10 });
        check(label().includes('打瞌睡') && animCalls.at(-1)?.ms === null, 'Away sleep ended early: ' + label());
        emit('pet-input', { kind: 'key', code: 'KeyA', down: true });
        tick(6200);
        wearing('一二');
      }

      // Capture the crown's central jewel in canvas pixels, including the scene's top inset.
      const checkHats = member => {
        const previousFill = ctx.fill;
        const samples = [];
        ctx.fill = function (...args) {
          if (this.fillStyle === '#e0524a') samples.push(this.getTransform());
          return previousFill.apply(this, args);
        };
        const inspect = (kind, ms) => {
          samples.length = 0;
          tick(ms);
          const matrix = samples.at(-1);
          check(matrix, member + ' lost the crown during ' + kind);
          const { x, y } = matrix.transformPoint({ x: 120, y: 43 });
          check(x > 160 && x < 440 && y > 10 && y < 400,
            kind + ' misplaced the crown at ' + x + ',' + y);
          return matrix;
        };
        try {
          const crownFill = ctx.fill;
          // 比较帽身坐标里的绒球位置，排除敲键时整个角色的平移和歪头。
          let cone, pom;
          ctx.fill = function (...args) {
            if (this.fillStyle === '#df5143') cone = this.getTransform();
            if (this.fillStyle === '#fff6e5') pom = this.getTransform();
            return previousFill.apply(this, args);
          };
          emit('pet-preferences', { ...prefs, hat: 'santa' });
          tick(1000);
          let lastX = 120;
          for (const code of ['KeyA', 'KeyG', 'KeyL', 'Enter', 'ArrowRight']) {
            cone = pom = undefined;
            emit('pet-input', { kind: 'backgroundKey', code, down: true });
            tick(600);
            check(cone && pom, member + ' lost the Santa hat on ' + code);
            const x = cone.inverse().multiply(pom).e;
            check(x > lastX, member + ' Santa pom reversed on ' + code);
            lastX = x;
            emit('pet-input', { kind: 'backgroundKey', code, down: false });
            tick(500);
          }
          ctx.fill = crownFill;

          const positions = new Map();
          for (const enabled of [false, true]) {
            emit('pet-preferences', { ...prefs, hat: 'crown', accessories: { 'builtin:airpodsMax': { enabled } } });
            tick(4000);
            const pinch = (x, y, on = true) => emit('peer-touch', { target: 'peer', kind: 'pinch', x, y, on });
            pinch(-120, -80);
            const pull = inspect('pinch left', 300);
            pinch(90, 60);
            const push = inspect('pinch right', 300);
            check(Math.abs(pull.b - push.b) > 0.1, member + ' crown did not tilt with cheek pinch');
            pinch(0, 0, false);
            const rest = inspect('pinch release', 900);
            check(Math.abs(rest.b) < 0.01, member + ' crown stayed tilted after release');
            for (const kind of ['aiThink', 'aiType', 'aiRaise', 'aiCelebrate', 'aiCrazy']) {
              emit('pet-interact', { actionId: kind, version });
              const matrix = inspect(kind, 580);
              if (kind === 'aiCrazy') check(Math.abs(matrix.b) > 0.05, 'Crown ignored the ear angle');
              if (enabled) {
                const prior = positions.get(kind);
                check(['a', 'b', 'c', 'd', 'e', 'f'].every(key => Math.abs(matrix[key] - prior[key]) < 0.01),
                  'Headphones displaced the crown during ' + kind);
              } else positions.set(kind, matrix);
              tick(4800);
            }
            emit('pet-interact', 'headStack');
            inspect('peek', 580);
            inspect('landing', 1080);
            tick(8500);
          }
        } finally {
          ctx.fill = previousFill;
          emit('pet-preferences', prefs);
        }
      };
      checkHats('一二');

      const aiReactions = member => {
        const before = canvas.toDataURL();
        const pose = (id, description, result = false) => {
          if (result) requestResult(id);
          else requestAction(id);
          tick(515);
          check(label().includes(member) && label().includes(description), id + ' did not resolve for ' + member + ': ' + label());
          check(canvas.toDataURL() !== before, id + ' did not render');
        };
        const approval = () => check(label().includes('举爪提醒'), 'Expected approval animation: ' + label());
        pose('aiThink', '托腮思考');
        pose('aiType', '专注敲键');
        check(!document.querySelector('#press-status').textContent.includes('按下'), 'AI typing generated real input');
        pose('aiRaise', '举爪提醒');
        requestAction('aiType');
        approval();
        canvas.dispatchEvent(new Event('pet-ai-stop'));
        wearing(member);
        // A menu binding selected by the hook is automatic too.
        pose('tea', '喝热茶');
        pose('aiRaise', '举爪提醒');
        canvas.dispatchEvent(new Event('pet-ai-stop'));
        wearing(member);
        pose('aiCelebrate', '开心庆祝', true);
        requestResult('stretch');
        requestResult('cheekRub'); // Requires taking off headphones.
        check(label().includes('开心庆祝'), 'An incompatible result interrupted the current action');
        pose('aiCrazy', '懊恼抓狂', true);
        emit('pet-low-power', true);
        requestAction('aiThink');
        wearing(member);
        emit('pet-low-power', false);
        pose('aiType', '专注敲键');
        emit('pet-input', { kind: 'backgroundKey', code: 'KeyD', down: true });
        tick(100);
        check(!label().includes('专注敲键'), 'Real input did not interrupt AI typing');
        requestAction('aiRaise');
        check(!label().includes('举爪提醒'), 'AI interrupted real typing');
        emit('pet-input', { kind: 'backgroundKey', code: 'KeyD', down: false });
        tick(1300);
        wearing(member);

        // A native session reset may arrive instead of the matching key-up.
        // Hiding explicitly cancels a pose and never queues another one.
        requestAction('aiType');
        tick(320);
        emit('pet-visible', false);
        requestAction('aiCelebrate');
        emit('pet-visible', true);
        tick(180);
        wearing(member);
        emit('pet-input', { kind: 'backgroundKey', code: 'KeyF', down: true });
        tick(100);
        emit('pet-input', { kind: 'reset' });
        tick(1300);
        pose('aiRaise', '举爪提醒');
        // Brief WebView occlusion preserves the pose. A long one must
        // neither restart an expired pose nor replay a hidden request.
        const occlude = ms => {
          Object.defineProperty(document, 'hidden', { value: true, configurable: true });
          document.dispatchEvent(new Event('visibilitychange'));
          try {
            tick(ms);
            requestAction('aiCrazy');
          } finally {
            delete document.hidden;
            document.dispatchEvent(new Event('visibilitychange'));
          }
        };
        occlude(250);
        approval();
        occlude(5000);
        tick(300);
        wearing(member);
        pose('aiThink', '托腮思考');
        canvas.dispatchEvent(new Event('pet-ai-stop'));
        wearing(member);
      };
      aiReactions('一二');
      const current = () => monitors.at(-1);
      check(current()?.enabled, 'Wearing headphones should start the media monitor');
      const music = (playing, generation = current().generation) => emit('pet-music', [generation, playing]);
      const dancing = () => check(label() === '一二正在听歌', 'Expected music, got ' + label());
      for (const id of [null, {}, 'unknown', 'sleep', 'headStack', 'nosePick', 'cheekRub']) {
        requestAction(id);
        wearing('一二');
      }
      emit('pet-low-power', true);
      requestAction('tea');
      wearing('一二');
      emit('pet-low-power', false);
      requestAction('tea');
      check(label().includes('喝热茶'), 'AI action did not use the current menu');
      emit('pet-input', { kind: 'activity' });
      tick(1200);
      wearing('一二');
      music(true);
      tick(650);
      wearing('一二');
      music(false);
      tick(300);
      wearing('一二');
      music(true);
      tick(900);
      dancing();
      requestAction('tea');
      dancing();
      let musicNotes = 0;
      const previousStroke = ctx.stroke;
      ctx.stroke = function (...args) {
        if (this.strokeStyle === '#ee8698' || this.strokeStyle === '#a482ce') musicNotes++;
        return previousStroke.apply(this, args);
      };
      const before = frames;
      tick(1000);
      check(musicNotes > 0, 'Music notes missing');
      check(frames - before >= 28 && frames - before <= 31, 'Music must have its own 30fps cadence');
      check(matrices.some(([a,b]) => Math.abs(b) > .01 && a > .9), 'No music tilt');
      const announcement = document.querySelector('#ai-announcement');
      canvas.addEventListener('pet-ai-action', collectRequest);
      const preferences = { codex: true, claude: true, reactions: true, team: false, actions };
      const notify = (revision, tool, kind, active, pending) => emit('pet-ai-status', {
        revision: revision + 1, preferences: { ...preferences, actions: { ...actions } }, notice: kind ? { tool, kind } : null,
        codex: { active, pending: 0 }, claude: { active: pending ? 1 : 0, pending },
      });
      const texts = [];
      const fillText = ctx.fillText;
      ctx.fillText = function (value, ...args) {
        texts.push(value);
        return fillText.call(this, value, ...args);
      };
      notify(1, 'claude', 'attention', 1, 2);
      notify(1, 'claude', 'attention', 1, 2);
      notify(0, 'codex', 'end', 0, 0);
      check(announcement.textContent.includes('2 项待确认') && requests.join() === 'cheekRub', 'Lost or repeated prompt');
      notify(2, 'codex', 'end', 0, 2);
      check(announcement.textContent.includes('待确认') && requests.length === 1,
        'Another session displaced a pending approval');
      canvas.dispatchEvent(new Event('pointerenter'));
      check(texts.includes('Codex 本轮已结束'), 'Missing last completed tool alongside pending prompt');
      canvas.dispatchEvent(new Event('pointerleave'));
      notify(3, 'claude', 'resume', 1, 1);
      check(!announcement.textContent && texts.at(-1) === '1', 'Missing remaining approval badge');
      canvas.dispatchEvent(new Event('pointerenter'));
      check(texts.includes('Codex · 1 个会话运行中') && texts.includes('Claude Code · 1 项待确认'), 'Missing hover details');
      canvas.dispatchEvent(new Event('pointerleave'));
      notify(4, 'claude', 'cancel', 1, 0);
      check(!announcement.textContent, 'Cancellation reported a failure');
      notify(5, 'codex', 'attention', 1, 0);
      check(announcement.textContent === 'Codex 等你确认', 'Missing transient prompt');
      tick(5100);
      check(!announcement.textContent, 'Transient prompt failed to expire');
      notify(6, 'codex', 'end', 0, 0);
      check(announcement.textContent === 'Codex 本轮已结束', 'Stop should not imply success');
      notify(7, 'codex', null, 0, 0);
      check(!announcement.textContent, 'Manual clear retained stale text');
      const agent = (revision, workers, kind) => emit('pet-ai-status', {
        revision, preferences: { ...preferences, team: true },
        codex: { active: 1, pending: 0, workers }, claude: { active: 0, pending: 0 },
        notice: { tool: 'codex', kind },
      });
      agent(9, 1, 'join');
      canvas.dispatchEvent(new Event('pointerenter'));
      check(texts.includes('Codex · 1 会话 · 1 子任务'), 'Subagent counted as a separate conversation');
      agent(10, 0, 'leave');
      check(!announcement.textContent, 'Subagent stop announced completion');
      canvas.dispatchEvent(new Event('pointerleave'));
      notify(10, 'codex', null, 0, 0);
      check(requests.join() === 'cheekRub,cheekRub,stretch', 'Unexpected motion for approval, stop or subagent');
      notify(11, 'codex', 'typing', 1, 0);
      notify(12, 'codex', 'failed', 0, 0);
      check(requests.length === 3 && announcement.textContent === 'Codex 本轮失败', 'Silent choices lost failure text');
      preferences.reactions = false;
      notify(13, 'codex', 'attention', 1, 0);
      check(requests.length === 3 && announcement.textContent === 'Codex 等你确认', 'Motion switch disabled reminders');
      notify(14, 'codex', null, 0, 0);
      preferences.reactions = true;
      ctx.fillText = fillText;
      dancing();
      const musicGeneration = current().generation;
      for (const powerSaving of [true, false]) {
        emit('pet-preferences', { ...prefs, powerSaving });
        const start = frames;
        tick(1000);
        check(Math.abs(frames - start - (powerSaving ? 15 : 30)) <= 1, 'Incorrect live music cadence');
        check(current().generation === musicGeneration, 'Power change restarted media monitoring');
        dancing();
      }
      // Simulate high refresh. The interaction owns redraws until it settles.
      const normalRAF = window.requestAnimationFrame;
      window.requestAnimationFrame = fn => setTimeout(() => fn(now), 1000 / 144);
      for (const powerSaving of [false, true]) {
        emit('pet-preferences', { ...prefs, powerSaving });
        const start = frames;
        const keycaps = new Set();
        for (let i = 0; i < 10; ++i) {
          for (const down of [true, false]) {
            emit('pet-input', { kind: 'backgroundKey', code: i % 2 ? 'KeyA' : 'KeyP', down });
            tick(50);
          }
          for (const canvas of document.querySelectorAll('#key-projections canvas')) keycaps.add(canvas);
        }
        check(keycaps.size === 6, 'Typing did not reuse the six projection canvases');
        const target = powerSaving ? 30 : 60;
        check(Math.abs(frames - start - target) <= 3, 'Unexpected 144Hz typing cadence: ' + (frames - start));
        tick(3000);
        const resumed = frames;
        tick(1000);
        check(Math.abs(frames - resumed - target / 2) <= 1, 'Music timer missing or duplicated after typing');
      }
      window.requestAnimationFrame = normalRAF;
      emit('pet-preferences', prefs);
      emit('pet-input', { kind: 'backgroundKey', code: 'KeyK', down: true });
      tick(135);
      dancing();
      emit('pet-input', { kind: 'backgroundKey', code: 'KeyK', down: false });
      music(false);
      tick(160);
      dancing();
      music(true);
      tick(400);
      dancing();
      music(false);
      tick(330);
      wearing('一二');
      music(true);
      tick(40);
      dancing();
      tick(650);
      music(false);
      tick(240);
      wearing('一二');
      tick(300);
      wearing('一二');
      const stopped = frames;
      tick(600);
      check(frames === stopped, 'Music kept rendering after fade-out');
      // Test the configured choice without relying on the optional action consumer.
      actions.attention = 'boba';
      notify(15, 'codex', 'attention', 1, 0);
      canvas.removeEventListener('pet-ai-action', collectRequest);
      check(requests.at(-1) === 'boba' && requests.length === 4, 'Ignored custom action choice');
      emit('pet-input', { kind: 'activity' });
      tick(1200);
      notify(16, 'codex', null, 0, 0);
      wearing('一二');

      // Exercise the same production settings in both standalone and combined builds.
      const overlay = [];
      ctx.fillText = function (value, ...args) {
        if (/Codex|Claude|待确认|^[1-9]$/.test(value)) overlay.push(value);
        return fillText.call(this, value, ...args);
      };
      canvas.addEventListener('pet-ai-action', collectRequest);
      Object.assign(actions, { command: 'tea', testing: 'boba', passed: 'stretch', failed: 'cheekRub' });
      tick(8100);
      notify(17, 'codex', 'command', 1, 0);
      check(requests.at(-1) === 'tea', 'Command action ignored');
      canvas.dispatchEvent(new Event('pointerenter'));
      check(overlay.some(s => s.includes('最近发起命令')), 'Missing command activity on hover');
      emit('pet-input', { kind: 'activity' });
      tick(8100);
      notify(18, 'codex', 'testing', 1, 0);
      check(overlay.some(s => s.includes('最近发起测试')) && requests.at(-1) === 'boba',
        'Test activity did not replace command activity');
      emit('pet-input', { kind: 'activity' });
      tick(1200);
      notify(19, 'claude', 'attention', 1, 2);
      check(announcement.textContent.includes('待确认'), 'Missing approval before mode change');
      // Release the previous action before expecting another one. The full
      // desktop intentionally ignores motion requests while a menu pose is busy.
      emit('pet-input', { kind: 'activity' });
      tick(1200);
      wearing('一二');
      preferences.actionsOnly = true;
      overlay.length = 0;
      notify(20, 'claude', null, 1, 2);
      canvas.dispatchEvent(new Event('pointerleave'));
      canvas.dispatchEvent(new Event('pointerenter'));
      let resultReactions = 0;
      const onResult = () => resultReactions++;
      canvas.addEventListener('pet-ai-result', collectRequest);
      canvas.addEventListener('pet-ai-result', onResult);
      const beforeSilentRequest = requests.length;
      notify(21, 'claude', 'attention', 1, 3);
      notify(22, 'codex', 'passed', 1, 3);
      check(!announcement.textContent && !overlay.length && resultReactions === 0
        && requests.length === beforeSilentRequest + 1 && requests.at(-1) === 'boba',
        'Overlay leaked in actions-only mode or a report displaced an approval');
      emit('pet-input', { kind: 'activity' });
      tick(1200);
      preferences.actionsOnly = false;
      notify(23, 'claude', null, 1, 3);
      check(overlay.includes('3') && overlay.some(s => s.includes('3 项待确认')), 'Lost pending approvals on mode toggle');
      canvas.dispatchEvent(new Event('pointerleave'));
      notify(24, 'claude', 'resume', 1, 0);
      const beforeReports = requests.length;
      notify(25, 'codex', 'passed', 0, 0);
      check(announcement.textContent === 'Codex 验收通过' && requests.at(-1) === 'stretch', 'Explicit success missing');
      notify(26, 'codex', 'checkfailed', 0, 0);
      check(announcement.textContent === 'Codex 验收未通过' && requests.at(-1) === 'cheekRub', 'Check failure missing');
      notify(27, 'codex', 'runfailed', 0, 0);
      check(announcement.textContent === 'Codex 本轮失败', 'Codex CLI error was not distinguished from check failure');
      check(resultReactions === 3 && requests.slice(beforeReports).join() === 'stretch,cheekRub,cheekRub',
        'Each report must deliver one result action with no separate stop or duplicate');
      canvas.removeEventListener('pet-ai-result', onResult);
      preferences.actionsOnly = true;
      preferences.reactions = false;
      notify(28, 'codex', 'end', 0, 0);
      check(announcement.textContent === 'Codex 本轮已结束', 'Disabling actions left text hidden');
      notify(29, 'codex', null, 0, 0);
      preferences.team = true;
      notify(30, 'codex', 'attention', 1, 0);
      notify(31, 'codex', 'start', 2, 0);
      check(announcement.textContent === 'Codex 等你确认', 'A parallel session displaced a transient prompt');
      notify(32, 'codex', 'end', 1, 0);
      check(announcement.textContent === 'Codex 等你确认', 'A parallel stop displaced a transient prompt');
      tick(5100);
      check(!announcement.textContent, 'Parallel activity extended a transient prompt');
      notify(33, 'codex', 'attention', 1, 0);
      notify(34, 'codex', 'start', 1, 0);
      check(!announcement.textContent, 'A new turn retained its old transient prompt');
      emit('pet-ai-status', {
        revision: 36, preferences, notice: { tool: 'claude', kind: 'attention' },
        codex: { active: 1, pending: 1 }, claude: { active: 1, pending: 1 },
      });
      check(announcement.textContent === '还有 2 项待确认', 'Missing two-tool approval summary');
      notify(36, 'codex', 'resume', 1, 1);
      check(!announcement.textContent && overlay.at(-1) === '1', 'Stale count after the other tool resumed');
      emit('pet-ai-status', {
        revision: 38, preferences, notice: { tool: 'claude', kind: 'attention' },
        codex: { active: 1, pending: 0 }, claude: { active: 1, pending: 2 },
      });
      emit('pet-ai-status', {
        revision: 39, preferences, notice: { tool: 'claude', kind: 'start' },
        codex: { active: 1, pending: 0 }, claude: { active: 2, pending: 2 },
      });
      check(announcement.textContent === '还有 2 项待确认', 'A parallel session displaced a counted prompt');
      notify(39, 'codex', null, 0, 0);
      tick(8100);
      preferences.reactions = true;
      preferences.team = false;
      Object.assign(actions, { start: 'aiThink', typing: 'aiType', command: 'aiType', testing: 'aiType',
        attention: 'aiRaise', end: 'aiRaise', passed: 'aiCelebrate', failed: 'aiCrazy' });
      const initialCount = requests.length;
      let stops = 0;
      const countStops = () => stops++;
      canvas.addEventListener('pet-ai-stop', countStops);
      notify(40, 'codex', 'start', 1, 0);
      tick(100);
      notify(41, 'codex', 'typing', 1, 0);
      notify(42, 'codex', 'testing', 1, 0);
      notify(43, 'claude', 'attention', 1, 1);
      notify(44, 'codex', 'passed', 1, 1);
      check(requests.slice(initialCount).join() === 'aiThink,aiType,aiRaise', 'Missed first work or displaced approval: ' + requests.slice(initialCount).join());
      notify(45, 'claude', 'resume', 1, 0);
      check(stops === 1, 'Resolved approval did not release its pose');
      notify(46, 'codex', 'end', 0, 0);
      check(requests.length === initialCount + 4 && requests.at(-1) === 'aiRaise',
        'Normal Stop did not trigger default aiRaise: ' + requests.slice(initialCount).join());
      notify(47, 'codex', 'passed', 0, 0);
      notify(48, 'codex', 'runfailed', 0, 0);
      check(requests.slice(-2).join() === 'aiCelebrate,aiCrazy', 'Explicit results lost their motions');
      preferences.reactions = false;
      notify(49, 'codex', null, 0, 0);
      check(stops === 2, 'Disabling reactions left a pose running');
      canvas.removeEventListener('pet-ai-stop', countStops);
      // A Space change can hide WebKit before the permission request arrives.
      // In actions-only mode this gesture is the entire notification.
      preferences.reactions = preferences.actionsOnly = true;
      const originalNow = Date.now;
      Date.now = () => now;
      let revision = 50;
      // 并行工作必须保持反馈，清空会话后不能继续触发动作。
      const workingSnapshot = active => emit('pet-ai-status', {
        revision: ++revision, preferences: { ...preferences, actionsOnly: false },
        codex: { active, pending: 0, working: active ? 1 : 0 },
        claude: { active: 0, pending: 0 }, notice: null,
      });
      const beforeRepeat = requests.length;
      workingSnapshot(2);
      tick(2800);
      check(requests.length === beforeRepeat + 1 && requests.at(-1) === 'aiType', 'Missing repeated Codex work');
      workingSnapshot(0);
      tick(5500);
      check(requests.length === beforeRepeat + 1, 'Work continued after the last session closed');
      const prompt = (kind, pending) => notify(revision++, 'claude', kind, 0, pending);
      const occlude = () => {
        Object.defineProperty(document, 'hidden', { value: true, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      };
      const uncover = () => {
        delete document.hidden;
        document.dispatchEvent(new Event('visibilitychange'));
      };
      try {
        const count = requests.length;
        const expected = count + Number(mac);
        occlude();
        prompt('attention', 1);
        tick(250);
        check(requests.length === count, 'Played an approval while WebKit was hidden');
        if (mac) emit('pet-exposed', true);
        uncover();
        check(requests.length === expected && (!mac || requests.at(-1) === 'aiRaise') && !announcement.textContent,
          'Lost or repeated an approval across native exposure and WebKit reveal');
        prompt('resume', 0);
        occlude();
        prompt('attention', 1);
        prompt('resume', 0);
        uncover();
        occlude();
        prompt('attention', 1);
        tick(3100);
        uncover();
        prompt('resume', 0);
        emit('pet-visible', false);
        prompt('attention', 1);
        emit('pet-visible', true);
        prompt('resume', 0);
        check(requests.length === expected, 'Replayed a resolved, expired or explicitly hidden approval');
        // A second tool can ask and finish while the first is still waiting.
        occlude();
        notify(revision++, 'codex', 'attention', 1, 0);
        notify(revision++, 'claude', 'attention', 1, 1);
        notify(revision++, 'claude', 'resume', 1, 0);
        tick(1600);
        uncover();
        check(requests.length === expected + Number(mac) && (!mac || requests.at(-1) === 'aiRaise'),
          'Incorrect reaction after one of two tools resumed');
        occlude();
        uncover();
        notify(revision++, 'codex', 'end', 0, 0);
        const afterEnd = requests.length;
        occlude();
        notify(revision++, 'codex', 'testing', 1, 0);
        uncover();
        occlude();
        prompt('attention', 1);
        preferences.reactions = false;
        prompt(null, 1);
        preferences.reactions = true;
        prompt(null, 1);
        uncover();
        check(requests.length === afterEnd, 'Replayed a seen prompt, routine activity or disabled reaction');
        // The pending count is 1 in both cases. It matters which request survived.
        const approval = (kind, pending, pendingRevision, active = 1) => {
          const seq = ++revision;
          emit('pet-ai-status', {
            revision: seq, preferences, notice: kind ? { tool: 'codex', kind } : null,
            codex: { active, pending, pendingRevision: pendingRevision ?? seq }, claude: { active: 0, pending: 0 },
          });
          return seq;
        };
        const old = approval('attention', 1);
        const shown = requests.length;
        occlude();
        approval('attention', 2);
        approval('resume', 1, old);
        uncover();
        check(requests.length === shown, 'Resolving the new request replayed a previously visible prompt');
        occlude();
        const recent = approval('attention', 2);
        approval('resume', 1, recent);
        uncover();
        check(requests.length === shown + Number(mac), 'Resolving the previous request dropped a new prompt');
        tick(5100);
        occlude();
        approval('attention', 1, recent); // No request ID, the older count did not grow.
        approval('resume', 0, 0);
        uncover();
        check(requests.length === shown + 2 * Number(mac), 'Resolving an older request swallowed a transient prompt');
        // A different session expires silently while the new Claude prompt is still pending.
        const beforeExpiry = requests.length;
        occlude();
        notify(revision++, 'claude', 'attention', 1, 1);
        prompt(null, 1);
        uncover();
        check(requests.length === beforeExpiry + Number(mac), 'Silent expiry discarded an unrelated approval');
        prompt('resume', 0);
        occlude();
        prompt('attention', 1);
        prompt(null, 0);
        uncover();
        check(requests.length === beforeExpiry + Number(mac), 'A cleared approval survived a silent update');
        // One of two sessions of the same tool expires. The count is identical
        // in both cases, but only a request first seen while hidden can replay.
        const earlier = approval('attention', 1);
        const seenBefore = requests.length;
        occlude();
        approval('attention', 2, undefined, 2);
        approval(null, 1, earlier);
        uncover();
        check(requests.length === seenBefore, 'Silent expiry replayed the older approval');
        occlude();
        const newer = approval('attention', 2, undefined, 2);
        approval(null, 1, newer);
        uncover();
        check(requests.length === seenBefore + Number(mac), 'Silent expiry lost the newer approval');
      } finally {
        delete document.hidden;
        Date.now = originalNow;
      }
      // With the paired renderer connected, overlapping work claims teamCode/teamReview/teamHighFive
      // instead of falling back to single actions, while the end announcement still appears.
      notify(revision++, 'codex', null, 0, 0);
      preferences.team = true;
      preferences.actionsOnly = false;
      actions.end = 'tea';
      tick(8100);
      const beforeGroup = requests.length;
      notify(revision++, 'codex', 'start', 2, 0);
      check(label().includes('协作'), 'Paired start did not enter teamCode: ' + label());
      notify(revision++, 'codex', 'testing', 2, 0);
      notify(revision++, 'codex', 'end', 1, 0);
      notify(revision++, 'codex', 'end', 0, 0);
      check(requests.length === beforeGroup
        && announcement.textContent === 'Codex 本轮已结束', 'Paired renderer leaked single fallback');
      preferences.reactions = preferences.team = false;
      notify(revision++, 'codex', null, 0, 0);
      emit('pet-input', { kind: 'activity' });
      tick(1500);
      canvas.removeEventListener('pet-ai-result', collectRequest);
      canvas.removeEventListener('pet-ai-action', collectRequest);
      ctx.fillText = fillText;
      wearing('一二');
      const stale = current().generation;
      music(true);
      const caps = [...document.querySelectorAll('#key-projections canvas')];
      emit('pet-visible', false);
      check(!document.querySelector('#key-projections canvas') && caps.every(c => !c.width && !c.height),
        'Hidden pet retained projection canvases');
      check(!current().enabled, 'Hidden pet still monitors music');
      emit('pet-visible', true);
      check(current().enabled && current().generation !== stale, 'No fresh music subscription on reveal');
      music(true, stale);
      tick(1100);
      wearing('一二');
      emit('pet-preferences', { ...prefs, musicMotion: false, musicNotes: false });
      check(current().enabled, 'Obsolete music preferences stopped monitoring');
      musicNotes = 0;
      music(true);
      tick(1600);
      dancing();
      check(musicNotes > 0, 'Obsolete music preferences suppressed notes');
      ctx.stroke = previousStroke;
      emit('pet-interact', 'tea');
      tick(1000);
      check(label().includes('喝热茶'), 'Music blocked a manually requested action');
      tick(7200);
      dancing();
      // A model change takes off the old pair first. Color changes keep the same pose.
      const originalStroke = ctx.stroke;
      const chooseBear = variant => emit('pet-preferences', { ...prefs, accessories: {
        'builtin:airpodsMax': { enabled: true, model: 'beihaiBear', variant: 'purple' },
        'builtin:beihaiBear': { enabled: true, variant },
      } });
      const strokes = new Set();
      const earTransforms = [];
      ctx.stroke = function (...args) {
        strokes.add(this.strokeStyle);
        if (Math.abs(this.lineWidth - 6.15) < .001 &&
          (this.strokeStyle === '#134b1e' || this.strokeStyle === '#b75e7d')) {
          earTransforms.push(this.getTransform());
        }
        return originalStroke.apply(this, args);
      };
      const checkCatBand = () => {
        const bounds = canvas.closest('.scene-stage').getBoundingClientRect();
        check(canvas.height === 550 && Math.abs(bounds.top - 50) < .05 && Math.abs(bounds.height - 500) < .05,
          'Extra space must sit above the original stage');
        const height = m => Math.hypot(m.c, m.d);
        const restingHeight = height(earTransforms.at(-1));
        music(true);
        tick(1500);
        dancing();
        earTransforms.length = 0;
        const gradient = ctx.createLinearGradient;
        let gradients = 0;
        ctx.createLinearGradient = function (...args) {
          gradients++;
          return gradient.apply(this, args);
        };
        tick(1450);
        ctx.createLinearGradient = gradient;
        check(gradients === 0, 'Stable listening pose recreated gradients');
        check(earTransforms.length >= 70 && earTransforms.length % 2 === 0, 'Cat ears missing during sway');
        const firstHeight = height(earTransforms[0]);
        check(Math.abs(firstHeight - restingHeight) < .001, 'Head size changed when music started');
        for (let i = 0; i < earTransforms.length; i += 2) {
          const left = earTransforms[i], right = earTransforms[i + 1];
          check(Math.abs(height(left) - firstHeight) < .001, 'Headband compressed during sway');
          const relative = left.inverse().multiply(right);
          check(Math.abs(relative.f) < .001, 'One cat ear slipped relative to the other');
        }
        music(false);
        tick(550);
        wearing('一二');
      };
      chooseBear('bear-cat-black');
      check(!current().enabled, 'Music still active during take-off');
      tick(1700);
      check(label().includes('戴上耳机'), 'Beihai did not replace Max');
      tick(1900);
      wearing('一二');
      check(strokes.has('#2df516'), 'Black cat lights missing');
      checkCatBand();
      strokes.clear();
      chooseBear('bear-cat-pink');
      wearing('一二');
      check(strokes.has('#b75e7d') && strokes.has('#ffffff') && !strokes.has('#2df516'), 'Pink cat lights mismatch');
      checkCatBand();
      // Sweep through both sides of the beat while gripping the mouse. The
      // shoulder must stay filled from the cheek to the forearm.
      music(true);
      tick(1500);
      for (let i = 0; i < 24; i++) {
        emit('pet-input', { kind: 'mouse', dx: i % 2 ? -4 : 4, dy: 0 });
        tick(75);
        if (i < 4) continue;
        dancing();
        const shoulder = ctx.getImageData(75, 345, 88, 55).data;
        for (let y = 0; y < 55; y++) {
          const x = Math.round(67 - y * .54);
          check(shoulder[(y * 88 + x) * 4 + 3] >= 240, 'Gap between mouse paw and shoulder');
        }
      }
      music(false);
      tick(1200);
      wearing('一二');

      // Advance past the three-minute team cooldown from the earlier reminder check.
      for (let i = 0; i < 2; i++) {
        tick(95000);
        emit('pet-input', { kind: 'activity' });
        tick(100);
      }
      const phases = [];
      const capturePhase = event => phases.push(event.detail);
      canvas.addEventListener('pet-ai-team-action', capturePhase);
      group(1, 0, 'start');
      check(!group(1, 1, 'join'), 'Built-in teamCode did not claim concurrent session');
      tick(5200);
      check(label().includes('协作打字'), 'teamCode did not enter continuous typing: ' + label());
      // Local user input keeps the pair running without projecting full-size solo keycaps over the partner.
      emit('pet-input', { kind: 'backgroundKey', code: 'KeyF', down: true });
      tick(80);
      check(!document.querySelector('#key-projections').childElementCount, 'Solo key projection leaked into team scene');
      emit('pet-input', { kind: 'backgroundKey', code: 'KeyF', down: false });
      tick(80);
      check(label().includes('协作打字'), 'Local input interrupted teamCode: ' + label());
      // Background music starting mid-collaboration must not kill teamReview or teamHighFive.
      music(true);
      tick(900);
      check(!group(1, 1, 'testing'), 'Built-in teamReview did not claim first test while music played');
      tick(400);
      check(label().includes('协作思考'), 'teamReview did not enter thinking pose: ' + label());
      tick(2000);
      check(label().includes('协作打字'), 'teamReview did not return to teamCode typing: ' + label());
      // Approval prompt raises left host's paw in-place without kicking out the partner.
      preferences.reactions = preferences.team = true;
      actions.attention = 'aiRaise';
      notify(revision++, 'codex', 'attention', 1, 0);
      tick(400);
      check(label().includes('举爪提醒'), 'Approval did not raise left host paw in-place: ' + label());
      notify(revision++, 'codex', 'resume', 1, 0);
      tick(5200);
      check(label().includes('协作打字'), 'Partner did not remain after approval resolved: ' + label());
      group(1, 0, 'leave');
      notify(revision++, 'codex', 'end', 0, 0);
      check(phases.at(-1) === 'teamHighFive', 'Missing normal sign-off while music played');
      music(false);
      // Results can arrive before the aligned high-five frame.
      requestResult('aiCelebrate');
      tick(350);
      tick(700);
      check(hasYes(), 'Missing YES celebration during teamHighFive');
      tick(3700);
      check(label().includes('开心庆祝'), 'Verification result during highFive did not play after guest exit: ' + label());
      tick(3000);
      check(phases.join() === 'teamCode,teamReview,teamHighFive', 'Lost phases: ' + phases);
      wearing('一二');
      // After cooldown expires, disabling headphones mid-team defers take-off until cancelled group exits.
      for (let i = 0; i < 2; i++) {
        tick(95000);
        emit('pet-input', { kind: 'activity' });
        tick(100);
      }
      check(!group(2, 0, 'start'), 'Second teamCode did not start after cooldown');
      tick(5200);
      emit('pet-preferences', { ...prefs, accessories: { 'builtin:airpodsMax': { enabled: false } } });
      tick(200);
      check(label().includes('协作打字'), 'Disabling headphones mid-team disrupted the pair scene: ' + label());
      group(1, 0, 'cancel');
      check(label().includes('蹬桌下班'), 'Cancelled team did not kick off exit: ' + label());
      check(!group(0, 0, 'end'), 'Cancelled group fell back to an end action');
      tick(2800);
      check(label().includes('摘下耳机'), 'Deferred headphone take-off did not run after guest exit: ' + label());
      tick(1700);
      emit('pet-preferences', prefs);
      tick(2000);
      wearing('一二');
      group(2, 0, 'start', 0, false);
      check(group(0, 0, 'end', 0, false), 'Disabled team option consumed a single end action');
      for (let i = 0; i < 2; i++) {
        tick(95000);
        emit('pet-input', { kind: 'activity' });
        tick(100);
      }
      group(1, 0, 'start');
      group(1, 1, 'join');
      tick(5200);
      check(label().includes('协作打字'), 'Team did not start before power saving');
      emit('pet-preferences', { ...prefs, powerSaving: true });
      check(!label().includes('协作'), 'Windows power saving did not stop team');
      tick(7000);
      check(!label().includes('协作'), 'Windows power saving resumed or kept team alive after 7s');
      emit('pet-preferences', { ...prefs, powerSaving: false });
      canvas.removeEventListener('pet-ai-team-action', capturePhase);
      wearing('一二');

      // Only EarPods should draw white cord cores.
      let cables = 0;
      let cableScale = 0;
      let cablePath;
      const buds = [];
      ctx.stroke = function (...args) {
        if (this.strokeStyle === '#a3aaba') {
          check(this.lineWidth === 1.625, 'EarPods cable outline is not half width');
          const { a, b } = this.getTransform();
          cableScale = Math.hypot(a, b);
          cablePath = args[0];
        } else if (cablePath && args[0] === cablePath) {
          check(this.strokeStyle === '#ffffff' && this.lineWidth === 1, 'EarPods cable core is not half width');
          cablePath = undefined;
          cables++;
        }
        if (this.strokeStyle === '#a0a6b3' && Math.abs(this.lineWidth - 1.05) < 0.001) {
          const { a, b, e, f } = this.getTransform();
          check(Math.abs(Math.hypot(a, b) / cableScale - 0.5) < 0.001, 'EarPods shell is not half size');
          buds.push([e / canvas.width, (f - 50) / 500]);
        }
        return originalStroke.apply(this, args);
      };
      emit('pet-preferences', { ...prefs, accessories: {
        'builtin:airpodsMax': { enabled: true, model: 'earPods', variant: 'purple' },
      } });
      tick(2000);
      check(label().includes('戴上耳机'), 'EarPods did not replace Beihai');
      emit('pet-visible', false);
      emit('pet-visible', true);
      wearing('一二');
      check(cables > 0, 'No EarPods wires rendered');
      emit('pet-interact', 'headStack');
      check(label().includes('叠叠乐'), 'EarPods delayed the jump for a separate take-off');
      tick(1500);
      buds.length = 0;
      tick(80);
      check(buds.length >= 2 && buds.at(-1)[1] < 0.6, 'EarPods missing before first paw contact');
      const [left, right] = buds.slice(-2);
      buds.length = 0;
      tick(300);
      check(buds.length >= 20, 'EarPods fall skipped intermediate frames');
      check(buds.at(-2)[0] < left[0] - 0.05 && buds.at(-1)[0] > right[0] + 0.05
        && buds.at(-2)[1] > left[1] + 0.12 && buds.at(-1)[1] > right[1] + 0.12,
        'EarPods did not separate and fall on the first landing');
      tick(300);
      cables = 0;
      tick(3000);
      check(!cables, 'EarPods reappeared during later bounces or the return jump');
      tick(4000);
      wearing('一二');
      check(cables > 0, 'EarPods were not put back on after head stack');
      checkPartnerAction('cheekKiss', '亲亲', '#a3aaba', '一二');
      checkPhoneIdle('一二', '#a3aaba');
      interruptFishing('一二');
      tick(121000);
      check(label().includes('玩手机'), 'Expected phone idle before changing models');
      emit('pet-preferences', prefs);
      tick(3800);
      check(label().includes('戴上耳机'), 'Max did not replace EarPods');
      cables = 0;
      tick(2000);
      wearing('一二');
      check(!cables, 'EarPods wires remained on Max');
      ctx.stroke = originalStroke;
      emit('pet-input', { kind: 'activity' });

      // Track the silver band in canvas coordinates, including its motion after contact.
      const stroke = ctx.stroke;
      let bandY;
      ctx.stroke = function (...args) {
        if (this.strokeStyle === '#f2f4f8' && this.lineWidth === 6) {
          bandY = (this.getTransform().transformPoint({ x: 119, y: 91 }).y - 50) / 500;
        }
        return stroke.apply(this, args);
      };
      emit('pet-interact', 'headStack');
      check(label().includes('叠叠乐'), 'Head stack waited for a separate take-off');
      tick(620);
      check(bandY > 0 && bandY < 0.6, 'Headphones missing during peek');
      const wornY = bandY;
      tick(180);
      check(bandY > wornY + 0.15, 'Visitor did not knock headphones down toward the keyboard');
      tick(260);
      bandY = undefined;
      tick(500);
      check(bandY === undefined, 'Headphones returned before landing');
      ctx.stroke = stroke;
      // Sample the middle of each 80 ms slot, starting at 1520 + 40 ms.
      const painted = [];
      const firstStackFrame = frames;
      const drawImage = ctx.drawImage;
      ctx.drawImage = () => { throw new Error('Head stack must use vector paths'); };
      for (let i = 0; i < 36; i++) {
        if (i) tick(80);
        painted.push(canvas.toDataURL());
      }
      ctx.drawImage = drawImage;
      check(frames - firstStackFrame === 35, 'Head stack redrew between poses');
      check(new Set(painted.slice(0, 5)).size === 5, 'Missing head stack poses');
      check(painted.every((p, i) => p === painted[i % 6]), 'Head stack timing drifted');
      tick(1300);
      check(label().includes('戴上耳机'), 'Headphones did not resume after the visitor left');
      tick(2000);
      wearing('一二');

      for (const kind of ['aiThink', 'aiType', 'aiRaise', 'aiCelebrate', 'aiCrazy']) {
        const item = actionCatalog.find(action => action.kind === kind);
        check(item?.ai && item.label && item.ms > 0, 'Missing registered AI action: ' + kind);
        emit('pet-interact', { actionId: kind, version });
        tick(420);
        check(label().includes(item.label), 'Manual animation did not play: ' + kind + ' ' + label());
        check(animCalls.at(-1)?.kind === kind && animCalls.at(-1).on, 'Missing manual peer sync: ' + kind);
        tick(4800);
        wearing('一二');
      }
      // 对方右键菜单触发的动作（peer-action）：主窗按本机触发演，并广播 anim 给对方。
      animCalls.length = 0;
      emit('peer-action', { kind: 'headStack', ms: null });
      check(label().includes('叠叠乐'), 'Peer action did not start head stack');
      check(animCalls.some((call) => call.kind === 'headStack' && call.on === true && call.ms === 4400),
        'Peer action did not broadcast the head stack anim');
      tick(12000);
      wearing('一二');

      // A new menu choice waits for the entire exit, including the return to the wall.
      emit('pet-interact', 'headStack');
      tick(800);
      emit('pet-interact', 'tea');
      check(label().includes('叠叠乐'), 'Menu interrupted the falling headset');
      tick(4100);
      emit('pet-interact', 'cheekRub');
      tick(500);
      check(!label().includes('揉脸') && !label().includes('喝热茶'), 'Menu interrupted the return jump');
      tick(300);
      check(label().includes('正在揉脸'), 'Last menu choice did not run after head stack');
      tick(9000);
      wearing('一二');

      emit('pet-interact', 'cheekRub');
      check(label().includes('摘下耳机'), 'Manual action skipped take-off');
      // Take-off ends at 1550 ms. Input at 1551 ms precedes the next 16 ms frame.
      tick(1551);
      emit('pet-input', { kind: 'activity' });
      tick(32);
      check(label().includes('正在揉脸'), 'Manual action was lost or interrupted by putting headphones back on');
      tick(9000);
      wearing('一二');
      emit('pet-input', { kind: 'backgroundKey', code: 'KeyA', down: true });
      check(document.querySelector('#key-projections').childElementCount > 0, 'Manual action kept keyboard locked');
      emit('pet-input', { kind: 'backgroundKey', code: 'KeyA', down: false });
      tick(500);

      // A focused macOS WebKit reports lock state, not travel: keydown when Caps Lock
      // turns on and keyup when it turns off. Each must be a complete tap.
      const pressStatus = document.querySelector('#press-status');
      const capsLock = type => {
        pressStatus.textContent = '';
        window.dispatchEvent(new KeyboardEvent(type, { code: 'CapsLock', key: 'CapsLock', cancelable: true }));
        tick(500);
        return pressStatus.textContent;
      };
      for (let i = 0; i < 2; i++) {
        const locked = capsLock('keydown');
        check(locked.includes(mac ? '松开 Caps' : '按下 Caps'), 'Wrong Caps Lock state after keydown: ' + locked);
        const unlocked = capsLock('keyup');
        check(unlocked.includes('松开 Caps'), 'Caps Lock keyup did not finish the key press: ' + unlocked);
      }

      const stage = canvas.closest('.scene-stage');
      const readPixels = ctx.getImageData;
      ctx.getImageData = () => { throw new Error('Hover performed a pixel readback'); };
      emit('pet-pass-through-cursor', { x: 0.5, y: 0.5 });
      check(Number(stage.style.opacity) < 1, 'Hover missed the pet');
      emit('pet-pass-through-cursor', { x: 0, y: 0 });
      check(stage.style.opacity === '1', 'Transparent corner captured hover');
      ctx.getImageData = readPixels;
      // A Caps Lock toggle may have no matching keyup, or keyup may come from a different source.
      const keyStatus = () => document.querySelector('#press-status').textContent;
      const capsLockKey = { code: 'CapsLock' };
      window.dispatchEvent(new KeyboardEvent('keydown', capsLockKey));
      window.dispatchEvent(new KeyboardEvent('keydown', { ...capsLockKey, repeat: true }));
      emit('pet-input', { kind: 'key', ...capsLockKey, down: false });
      tick(2000);
      check(keyStatus().includes('松开 Caps'), 'Caps Lock stayed down after a cross-source release');
      emit('pet-input', { kind: 'backgroundKey', ...capsLockKey, down: true });
      tick(2000);
      check(keyStatus().includes('松开 Caps'), 'Caps Lock waited for a missing keyup');
      emit('pet-input', { kind: 'backgroundKey', code: 'ShiftLeft', down: true });
      tick(2000);
      check(keyStatus().includes('按下'), 'A held Shift was released early');
      emit('pet-input', { kind: 'backgroundKey', code: 'ShiftLeft', down: false });
      tick(500);

      // Simulate Win+L lock screen where key-up is lost and backend emits reset.
      emit('pet-input', { kind: 'backgroundKey', code: 'MetaLeft', down: true });
      emit('pet-input', { kind: 'backgroundKey', code: 'KeyL', down: true });
      tick(120);
      check(document.querySelector('#press-status').textContent.includes('按下'), 'Expected held key status before reset');
      emit('pet-input', { kind: 'reset' });
      tick(16);
      check(document.querySelector('#press-status').textContent === '', 'Reset did not clear stuck lock-screen keys');
      await switchTo('bubu');
      tick(300);
      check(version === 1, 'Saved a selection before take-off finished');
      check(label().includes('摘下耳机'), 'Switch skipped take-off');
      await switchTo('yier');
      tick(9000);
      wearing('一二');

      await settle();
      const beforeHandoff = version;
      // Hold MetaLeft across a character-switch headphone take-off (which blocks input
      // without clearing held keys) and send reset mid-transition.
      emit('pet-input', { kind: 'backgroundKey', code: 'MetaLeft', down: true });
      tick(32);
      await switchTo('bubu');
      tick(300);
      check(version === beforeHandoff, 'Saved a selection before take-off finished');
      check(label().includes('摘下耳机'), 'Switch skipped take-off');
      emit('pet-input', { kind: 'reset' });
      // Once take-off completes and handoff starts, input is unblocked before put-on runs.
      tick(1400);
      check(!document.querySelector('#press-status').textContent.includes('按下'), 'Unexpected press status before re-press');
      emit('pet-input', { kind: 'backgroundKey', code: 'MetaLeft', down: true });
      check(
        document.querySelector('#press-status').textContent.includes('按下'),
        'Reset during headphone transition did not clear held key',
      );
      emit('pet-input', { kind: 'backgroundKey', code: 'MetaLeft', down: false });
      emit('pet-interact', 'boba');
      emit('pet-interact', 'tea');
      tick(3000);
      await settle();
      check(version === beforeHandoff, 'Saved a selection midway through handoff');
      check(label().includes('正在交接给布布'), 'A menu request interrupted the handoff');
      tick(2000);
      await settle();
      check(version === beforeHandoff + 1, 'Expected exactly one completed handoff');
      check(label().includes('布布正在喝热茶'), 'Last menu request was lost during handoff');
      tick(9500);
      wearing('布布');

      checkHats('布布');
      aiReactions('布布');
      requestAction('boba');
      check(label().includes('布布') && label().includes('奶茶'), 'Stale member used after handoff');
      emit('pet-input', { kind: 'activity' });
      tick(1200);
      wearing('布布');

      // Changing the preference during the peek must not start a second take-off or put-on.
      emit('pet-interact', 'headStack');
      tick(550);
      emit('pet-preferences', { ...prefs, accessories: { 'builtin:airpodsMax': { enabled: false } } });
      tick(250);
      check(label().includes('叠叠乐'), 'Accessory preference interrupted the peek');
      tick(7000);
      check(label() === '布布坐在键盘和鼠标前', 'Disabled headphones came back');
      emit('pet-preferences', prefs);
      tick(2200);
      wearing('布布');

      checkPartnerAction('nuzzle', '贴贴', '#2c2f37', '布布');

      interruptFishing('布布');
      checkPhoneIdle('布布', '#2c2f37');

      // After cooldown, a roll at the 50% threshold must skip the entire idle period.
      tick(55000);
      emit('pet-input', { kind: 'activity' });
      Math.random = () => 0.5;
      for (let elapsed = 0; elapsed < 45000; elapsed += 1000) {
        tick(1000);
        wearing('布布');
      }
      const triggerRandomStack = () => {
        emit('pet-input', { kind: 'activity' });
        Math.random = () => 0.49; // Pass the shared roll and pick Bubu's headStack in [8/19, 10/19).
        tick(24999);
        wearing('布布');
        tick(1);
        for (let elapsed = 25000; elapsed < 45000 && !label().includes('叠叠乐'); elapsed += 100) tick(100);
        check(label().includes('叠叠乐'), 'Idle did not trigger head stack');
        Math.random = () => 0.9;
      };
      triggerRandomStack();
      tick(1000);
      emit('pet-input', { kind: 'activity' });
      emit('pet-input', { kind: 'mouse', dx: 30, dy: 10 });
      tick(1600);
      emit('pet-input', { kind: 'backgroundKey', code: 'KeyA', down: true });
      check(label().includes('叠叠乐'), 'Input interrupted a random head stack');
      check(!document.querySelector('#key-projections').childElementCount, 'Typing leaked into head stack');
      emit('pet-input', { kind: 'backgroundKey', code: 'KeyA', down: false });
      tick(2200);
      emit('pet-input', { kind: 'activity' });
      tick(300);
      check(!label().includes('戴上耳机'), 'Input skipped the return jump');
      tick(2600);
      wearing('布布');

      // Input during the peek must not cancel the swat or override the accessory preference.
      tick(90000);
      emit('pet-input', { kind: 'activity' });
      tick(90000);
      triggerRandomStack();
      tick(400);
      emit('pet-preferences', { ...prefs, accessories: { 'builtin:airpodsMax': { enabled: false } } });
      emit('pet-input', { kind: 'activity' });
      tick(3000);
      check(label().includes('叠叠乐'), 'Activity interrupted the peek');
      tick(2500);
      check(label() === '布布坐在键盘和鼠标前', 'Head stack ignored disabled headphones');
      emit('pet-interact', 'nuzzle');
      tick(1650);
      check(label().includes('贴贴'), 'Bubu did not start the nuzzle');
      emit('pet-interact', 'tea');
      emit('pet-interact', 'cookie');
      tick(1510);
      check(label().includes('贴贴'), 'A queued action interrupted the nuzzle');
      tick(1500);
      check(label().includes('吃饼干'), 'Nuzzle did not play the last queued action');
      tick(6700); // Include the cookie's 720 ms exit before testing keyboard input.
      check(label() === '布布坐在键盘和鼠标前', 'Queued action did not release the desk');
      emit('pet-input', { kind: 'backgroundKey', code: 'KeyA', down: true });
      check(document.querySelector('#key-projections').childElementCount > 0, 'Queued action kept keyboard locked');
      emit('pet-input', { kind: 'backgroundKey', code: 'KeyA', down: false });
      emit('pet-preferences', prefs);
      tick(2200);
      wearing('布布');

      emit('pet-interact', 'stretch');
      tick(500);
      emit('pet-interact', 'tea');
      tick(2000);
      check(label().includes('喝热茶'), 'Superseded action displaced the new menu selection');
      tick(6000);
      wearing('布布');

      emit('pet-interact', 'headStack');
      tick(500);
      emit('pet-interact', 'tea');
      await switchTo('yier');
      tick(3600);
      check(label().includes('叠叠乐'), 'Handoff interrupted head stack');
      tick(1700);
      check(label().includes('正在交接给一二'), 'Handoff did not start after head stack');
      tick(7000);
      wearing('一二');

      Date.prototype.getHours = () => 1;
      emit('pet-input', { kind: 'activity' });
      tick(126000);
      check(label().includes('打瞌睡'), 'Late-night sleep never started');
      check(companionIdle === 0, 'Sleep did not reach the relay');
      for (const powerSaving of [false, true, false]) {
        emit('pet-preferences', { ...prefs, powerSaving });
        const start = frames;
        tick(2000);
        check(Math.abs(frames - start - (powerSaving ? 16 : 30)) <= 1, 'Incorrect sleep cadence');
      }
      emit('pet-low-power', true);
      requestAction('aiRaise');
      check(label().includes('打瞌睡'), 'A suppressed approval woke the pet');
      emit('pet-low-power', false);
      requestResult('aiCrazy');
      tick(450);
      check(label().includes('懊恼抓狂'), 'A sleeping pet missed the failure animation');
      check(companionIdle === null, 'AI wake left the peer asleep');
      check(animCalls.at(-1)?.kind === 'aiCrazy' && animCalls.at(-1).on, 'Peer missed the failure animation');
      canvas.dispatchEvent(new Event('pet-ai-stop'));
      tick(126000);
      check(label().includes('打瞌睡'), 'Late-night sleep did not resume');
      requestAction('aiRaise');
      tick(600);
      check(label().includes('举爪提醒'), 'A sleeping pet missed an approval');
      tick(6000); // Finish the reminder and put the headphones back on.
      wearing('一二');
      Date.prototype.getHours = () => 12;
      // Exercise the production idle dispatcher without the newer WebKit API.
      const hasOwn = Object.hasOwn;
      try {
        Object.hasOwn = undefined;
        tick(126000);
        check(/摸鱼|玩手机/.test(label()), 'Daytime idle did not start');
        requestResult('aiCelebrate');
        tick(450);
        check(label().includes('开心庆祝'), 'A passive idle blocked the result animation');
      } finally {
        Object.hasOwn = hasOwn;
      }
      emit('pet-input', { kind: 'activity' });
      tick(4000);
      wearing('一二');

      emit('pet-interact', 'headStack');
      tick(800);
      emit('pet-exit');
      tick(3000);
      check(confirmations.length === 1, 'Exit replayed take-off after the headphones were knocked off');
      return frames;
    }
    ready();
    await settle();
    // The external runtime is fetched on demand. Keep the animation clock
    // frozen while allowing real network tasks to finish.
    for (let i = 0; i < 200 && !translated(21); i++) await new Promise(resolve => realDelay(resolve, 10));
    check(translated(21), 'Missing external entrance');
    tick(480);
    check(!translated(21), 'Entrance did not finish');
    tick(1040);
    check(translated(17), 'Random action did not run');
    emit('pet-input', { kind: 'activity' });
    tick(48);
    check(translated(17), 'Input interrupted a protected random timeline');
    tick(1112);
    check(!translated(17), 'Random action ignored cooldown');
    const beforeBlink = frames;
    tick(130);
    check(frames > beforeBlink + 2, 'No blink while sitting still');
    tick(1800);
    check(translated(13), 'Idle threshold ignored');
    tick(500);
    check(translated(13), 'Looping idle ended');
    emit('pet-input', { kind: 'activity' });
    tick(48);
    check(!translated(13), 'Input did not stop idle');
    // Names shared with builtins must retain external durations, transforms and input handling.
    const aliases = pack.manifest.members[0].actions.filter(action => action.label === '同名动作');
    check(aliases.length === 10, 'Missing external action aliases');
    for (const [i, action] of aliases.entries()) {
      emit('pet-interact', { actionId: action.id, version });
      tick(48);
      check(translated(40 + i), 'Lost external menu binding for ' + action.id);
      emit('pet-input', { kind: 'activity' });
      tick(48);
      check(!translated(40 + i), 'Inherited builtin lock for ' + action.id);
    }
    let attempts = 0;
    canvas.addEventListener('pet-ai-team-action', () => { attempts++; });
    canvas.dispatchEvent(new CustomEvent('pet-ai-group', {
      detail: { enabled: true, active: 2, workers: 0, pending: 0, kind: 'start' }, cancelable: true,
    }));
    check(!attempts, 'External pack retained a team listener');
    for (const detail of ['teamCode', 'teamReview', 'teamHighFive']) {
      check(canvas.dispatchEvent(new CustomEvent('pet-ai-team-action', { detail, cancelable: true })),
        'External pack claimed ' + detail);
    }
    emit('pet-interact', { actionId: 'nod', version });
    tick(48);
    check(translated(19), 'Menu action missing');
    emit('pet-input', { kind: 'backgroundKey', code: 'KeyA', down: true });
    tick(48);
    check(!translated(19), 'Keyboard did not interrupt menu action');
    emit('pet-input', { kind: 'backgroundKey', code: 'KeyA', down: false });
    tick(300);
    const pointer = (type, dx = 0) => {
      const rect = canvas.closest('.scene-stage').getBoundingClientRect();
      canvas.dispatchEvent(new PointerEvent(type, {
        pointerId: 1, isPrimary: true, pointerType: 'mouse', bubbles: true,
        button: 0, buttons: type === 'pointerup' ? 0 : 1,
        clientX: rect.left + (360 + dx) * rect.width / 600,
        clientY: rect.top + 218 * rect.height / 500,
      }));
    };
    emit('pet-interact', { actionId: 'wave', version });
    tick(48);
    pointer('pointerdown');
    pointer('pointerup');
    emit('pet-input', { kind: 'backgroundKey', code: 'KeyA', down: true });
    emit('pet-input', { kind: 'backgroundKey', code: 'KeyA', down: false });
    emit('pet-interact', { actionId: 'wave', version });
    emit('pet-interact', { actionId: 'nod', version });
    tick(144);
    check(translated(15), 'Input or another menu action interrupted a protected timeline');
    tick(128);
    check(translated(19), 'Last queued menu action did not start after the timeline');
    emit('pet-input', { kind: 'activity' });
    pointer('pointerdown');
    pointer('pointerup');
    tick(48);
    check(translated(23), 'Click action missing');
    tick(300);
    pointer('pointerdown');
    tick(448);
    check(translated(25), 'Hold action missing');
    pointer('pointerup');
    tick(300);
    pointer('pointerdown');
    pointer('pointermove', 16);
    tick(48);
    check(translated(16), 'Drag ignored model scale');
    pointer('pointerup', 16);
    tick(300);
    check(hats.join() === '#f30123', 'Outgoing accessory missing before handoff');
    emit('pet-interact', { actionId: 'wave', version });
    emit('pet-interact', { actionId: 'nod', version });
    await switchTo('bud');
    tick(160);
    check(translated(15), 'Handoff interrupted a protected timeline');
    tick(320);
    check(translated(-18), 'Missing directional handoff');
    check(hats.join() === '#f30123,#3102ff', 'Handoff mixed member colors or lost the partner accessory');
    tick(400);
    check(canvas.getAttribute('aria-label') === '小芽' && !translated(-18), 'Handoff did not finish');
    check(hats.join() === '#3102ff', 'Incoming accessory missing after handoff');
    // Hover must work on visible artwork even for members without pointer actions.
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let hovered = false;
    for (let y = 40; y < canvas.height * .5 && !hovered; y += 8) {
      for (let x = Math.floor(canvas.width * .25); x < canvas.width * .75; x += 8) {
        if (pixels[(y * canvas.width + x) * 4 + 3] !== 255) continue;
        emit('pet-pass-through-cursor', { x: x / canvas.width, y: y / canvas.height });
        if (canvas.closest('.scene-stage').style.opacity === '0.5') { hovered = true; break; }
      }
    }
    check(hovered, 'External artwork did not fade on hover');
    emit('pet-pass-through-cursor', { x: 0.02, y: 0.02 });
    check(canvas.closest('.scene-stage').style.opacity !== '0.5', 'Empty background faded on hover');
    emit('pet-pass-through-cursor', null);
    const idleFrames = frames;
    tick(4200);
    check(frames > idleFrames && frames < idleFrames + 24, 'Zero-action member must blink and sleep between blinks');
    const reminder = { enabled: true, minutes: 1, condition: 'interval' };
    emit('pet-preferences', { ...prefs, keyProjection: true, restReminder: reminder });
    tick(63048);
    const button = document.querySelector('#rest-reminder-acknowledge');
    check(!button.hidden, 'Zero-action member lost the rest prompt');
    emit('pet-input', { kind: 'backgroundKey', code: 'KeyA', down: true });
    check(document.querySelector('#key-projections').childElementCount > 0, 'Rest prompt locked keyboard input');
    emit('pet-input', { kind: 'backgroundKey', code: 'KeyA', down: false });
    button.click();
    check(button.hidden, 'Zero-action acknowledgement failed');
    await switchTo('leaf');
    check(translated(0) && !translated(21), 'Unregistered reverse direction must switch immediately');
    emit('pet-preferences', { ...prefs, restReminder: reminder });
    emit('pet-input', { kind: 'backgroundKey', code: 'KeyA', down: true });
    tick(60048);
    check(translated(27), 'Rest start hook missing');
    tick(3000);
    check(!button.hidden, 'Rest button missing');
    button.click();
    tick(48);
    check(button.hidden && translated(29), 'Rest acknowledgement hook missing');
    const start = now;
    emit('pet-exit');
    tick(3000);
    check(!confirmations.length, 'Long exit truncated');
    tick(2100);
    check(confirmations.length === 1 && confirmations[0] - start >= 5000, 'Exit confirmation missing');
    return frames;
  };
}

async function checkPetHost(port, baseUrl) {
  const root = path.join(REPO_ROOT, 'examples/character-packs/sprouts-starter');
  const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
  const manifest = read('manifest.json');
  const models = Object.fromEntries(manifest.members.map(m => [m.model, read(m.model)]));
  for (const model of Object.values(models)) {
    model.accessories = [{
      id: 'hat', label: '帽子', z: 'overlay', layerId: 'head',
      variants: [
        { id: 'red', label: '红', palette: { hat: '#f30123' } },
        { id: 'blue', label: '蓝', palette: { hat: '#3102ff' } },
      ],
      shapes: [{ commands: [['M', 80, 40], ['L', 120, 20], ['L', 160, 40], ['Z']], fill: 'hat' }],
    }];
  }
  manifest.handoffs[0].partnerBehavior = { target: 'head.y', keyframes: [[0, 40], [520, 0]] };
  models['characters/a.json'].scale = 1;
  manifest.members[1].actions = [];
  const action = (id, trigger, dy, duration = 240, loop = false) => ({
    id, triggers: [trigger],
    behavior: { target: 'head.y', keyframes: [[0, dy], [duration, dy]], loop },
  });
  const pointer = gesture => ({ type: 'pointer', area: 'tip', gesture });
  manifest.members[0].actions = [
    ...['nuzzle', 'cheekKiss', 'teamCode', 'teamReview', 'teamHighFive', 'aiThink', 'aiType', 'aiRaise', 'aiCelebrate', 'aiCrazy']
      .map((id, i) => ({ ...action(id, { type: 'menu' }, 40 + i), label: '同名动作' })),
    action('enter', { type: 'entrance' }, 21, 400),
    action('leave', { type: 'exit' }, 31, 5000),
    action('sway', { type: 'idle', afterMs: 3000, loop: true }, 13),
    { ...action('flick', { type: 'random', intervalMs: 1000, chance: 1, cooldownMs: 9000 }, 17), interruptible: false },
    { ...action('wave', { type: 'menu' }, 15), interruptible: false },
    action('nod', { type: 'menu' }, 19, 240, true),
    action('click', pointer('click'), 23),
    action('hold', pointer('hold'), 25),
    { id: 'drag', triggers: [pointer('drag')], behavior: { bindings: [
      { input: 'drag.dx', range: [0, 40], target: 'head.y', values: [0, 40] },
    ] } },
    action('rest', { type: 'restReminder', phase: 'start' }, 27, 4000),
    action('ack', { type: 'restReminder', phase: 'acknowledge' }, 29),
  ];
  const init = '(' + installPetMock.toString() + ')(' + JSON.stringify({ manifest, models }) + ')';
  await withPage(port, 600, 550, init, async ({ goto, evalJson }) => {
    await goto(baseUrl + '/index.html');
    await evalJson('return window.runPetChecks()');
  });
}

async function runTests(port, baseUrl) {
  const results = [];

  // 1. Browser mode: index.html + settings.html without __TAURI__
  await withPage(port, 600, 500, null, async ({ goto, evalJson }) => {
    await goto(`${baseUrl}/index.html`);
    const info = await evalJson(`
      const canvas = document.querySelector('canvas');
      return { hasCanvas: !!canvas, w: canvas?.width ?? 0, h: canvas?.height ?? 0 };
    `);
    assert(info.hasCanvas && info.w > 0 && info.h > 0, `Browser index.html canvas failed: ${JSON.stringify(info)}`);
    results.push('browser-index-preview');
  });

  await withPage(port, 440, 720, null, async ({ goto, evalJson }) => {
    await goto(`${baseUrl}/settings.html`);
    const info = await evalJson(`
      const panel = document.querySelector('#character-packs-panel');
      const importBtn = document.querySelector('#import-pack-action');
      const radios = [...document.querySelectorAll('input[name="character"]')].map((r) => r.value);
      return {
        panelHidden: panel?.hidden === true,
        panelDisplay: panel ? getComputedStyle(panel).display : null,
        importVisible: importBtn ? importBtn.offsetParent !== null : false,
        radios,
        appearanceHidden: document.querySelector('#appearance-section')?.hidden === true,
        scaleInput: Boolean(document.querySelector('#pet-scale')),
        opacityInput: Boolean(document.querySelector('#pet-opacity')),
        roomInput: Boolean(document.querySelector('#room-code')),
        statsHidden: document.querySelector('#stats')?.hidden === true,
      };
    `);
    assert(info.panelHidden && info.panelDisplay === 'none' && !info.importVisible, `Browser settings must hide pack panel: ${JSON.stringify(info)}`);
    assert(
      info.radios.length === 0 && info.appearanceHidden && !info.scaleInput && !info.opacityInput && !info.roomInput,
      `Builtin appearance/size/opacity/room controls should move to the pet menu: ${JSON.stringify(info)}`,
    );
    assert(info.statsHidden, 'Local statistics should stay hidden outside the desktop app');
    results.push('browser-settings-hides-pack-panel');
  });

  // 2. Desktop mode: settings.html — external character pack settings are hidden for now,
  //    general settings still load and save without touching the active external selection.
  const settingsMockScript = `
    window.__mockState = {
      invokes: [],
      listeners: {},
      packs: [
        {
          id: 'example.sprouts',
          name: '小芽',
          version: '1.0.0',
          author: 'Tester',
          members: [
            { id: 'leaf', name: '小叶', supportedTriggers: ['pointer'], menuActions: [], accessories: [{ id: 'hat', label: '帽子', defaultEnabled: true }] },
            { id: 'bud', name: '小豆', supportedTriggers: [], menuActions: [] },
          ],
        },
      ],
    };
    window.__TAURI__ = {
      window: {
        getCurrentWindow() {
          return {
            listen(event, cb) {
              (window.__mockState.listeners[event] ||= []).push(cb);
              return Promise.resolve(() => {});
            }
          };
        }
      },
      core: {
        async invoke(cmd, args) {
          window.__mockState.invokes.push({ cmd, args });
          if (cmd === 'set_ai_preferences' && window.__mockState.holdAiSave) {
            return new Promise((_, reject) => { window.__mockState.rejectAiSave = reject; });
          }
          if (cmd === 'get_input_stats') return window.__mockState.stats ?? { keys: 0, clicks: 0, scrolls: 0, mousePx: 0 };
          if (cmd === 'ai_status' || cmd === 'set_ai_preferences' || cmd === 'clear_ai_sessions') {
            window.__mockState.ai = args?.preferences ?? window.__mockState.ai ??
              { codex: false, claude: false, reactions: false, team: false,
                actionsOnly: false, actions: { start: 'aiThink', typing: 'aiType', command: 'aiType', testing: 'aiType',
                  attention: 'aiRaise', end: 'aiRaise', passed: 'aiCelebrate', failed: 'aiCrazy' } };
            return { preferences: window.__mockState.ai };
          }
          if (cmd === 'get_pet_settings') {
            return {
              appVersion: '0.4.2',
              musicAvailable: true,
              preferences: {
                character: '一二',
                scale: 100,
                opacity: 88,
                alwaysOnTop: true,
                keyProjection: true,
                powerSaving: false,
                devicesFacePet: true,
                keyboardLayout: '87',
                updateMode: 'manual',
                restReminder: { enabled: false, minutes: 30, condition: 'noFishing' },
                hat: 'none',
              },
              characterSelection: { packId: 'example.sprouts', memberId: 'leaf' },
              selectionVersion: 2,
              selectionFallbackReason: '上次使用的角色包已移除，已切回内置角色。',
              autostart: false,
              gameMode: false,
              overFullscreen: false,
            };
          }
          if (cmd === 'list_character_packs') return window.__mockState.packs;
          if (cmd === 'request_character_selection') throw new Error('Unexpected settings handoff');
          if (cmd === 'set_pet_preference') return null;
          return null;
        }
      }
    };
  `;

  await withPage(port, 360, 620, settingsMockScript, async ({ goto, evalJson }) => {
    await goto(`${baseUrl}/settings.html`);
    const info = await evalJson(`
      await new Promise((r) => setTimeout(r, 100));
      const panel = document.querySelector('#character-packs-panel');
      const appearance = document.querySelector('#appearance-section');
      const packStatus = document.querySelector('#pack-status');
      return {
        panelHidden: panel?.hidden === true,
        panelDisplay: getComputedStyle(panel).display,
        cards: document.querySelectorAll('.pack-card').length,
        importVisible: Boolean(document.querySelector('#import-pack-action')?.getClientRects().length),
        appearanceHidden: appearance?.hidden === true,
        appearanceToggles: document.querySelectorAll('[data-accessory-toggle]').length,
        packStatusHidden: packStatus?.hidden === true,
        listPackCalls: window.__mockState.invokes.filter((i) => i.cmd === 'list_character_packs').length,
        genericVisible: Boolean(document.querySelector('#update-mode')?.getClientRects().length)
          && Boolean(document.querySelector('#keyboard-layout')?.getClientRects().length),
        version: document.querySelector('#app-version')?.textContent ?? '',
        shareVisible: Boolean(document.querySelector('#update-section .share-head')?.getClientRects().length)
          && Boolean(document.querySelector('#share-app-action')?.getClientRects().length),
        shareLink: document.querySelector('#share-link-url')?.textContent ?? '',
      };
    `);
    assert(
      info.panelHidden && info.panelDisplay === 'none' && info.cards === 0 && !info.importVisible
        && info.appearanceHidden && info.appearanceToggles === 0 && info.packStatusHidden
        && info.listPackCalls === 0,
      `External pack settings should stay hidden for now: ${JSON.stringify(info)}`,
    );
    assert(info.genericVisible && info.version.includes('0.4.2'), `General settings should still load: ${JSON.stringify(info)}`);
    assert(
      info.shareVisible && info.shareLink === 'https://pet-companion-relay.app.workbuddy.host/download?sharecode=VCYXUQH3BT',
      `Settings share section mismatch: ${JSON.stringify(info)}`,
    );
    const ai = await evalJson(`
      const panel = document.querySelector('#ai-settings');
      const section = document.querySelector('#ai-settings-section');
      const dialog = document.querySelector('#ai-settings-dialog');
      const opener = document.querySelector('#ai-settings-open');
      const closed = !section.hidden && !dialog.open && opener.textContent.includes('AI 编程联动')
        && section.querySelector('.ai-settings-description')?.textContent.includes('docs/ai-hooks.md');
      opener.click();
      const expanded = dialog.open && dialog.matches(':modal');
      const controls = [...panel.querySelectorAll('input')];
      const bindings = document.querySelector('#ai-actions');
      const choices = [...bindings.querySelectorAll('select')];
      const off = controls.every(input => !input.checked) && bindings.hidden && controls[2].disabled;
      controls[0].click();
      await Promise.resolve();
      controls[1].click();
      await Promise.resolve();
      controls[0].click();
      await Promise.resolve();
      controls[2].click();
      await Promise.resolve();
      const only = panel.querySelector('[data-ai="actionsOnly"]');
      const valid = !bindings.hidden && !only.disabled && document.documentElement.scrollWidth <= document.documentElement.clientWidth
        && choices.every(s => [...s.options].filter(o => o.value.startsWith('ai')).every(o => o.text.startsWith('自动 · ')))
        && choices.map(s => s.value).join() === 'aiThink,aiType,aiType,aiType,aiRaise,aiRaise,aiCelebrate,aiCrazy'
        && choices.every(s => [...s.options].map(o => o.value).join() === 'none,aiThink,aiType,aiRaise,aiCelebrate,aiCrazy,tea,boba,cola,noodle,drumstick,cookie,cheekRub,stretch,whistle');
      only.click();
      await Promise.resolve();
      const attention = panel.querySelector('[data-ai-action="attention"]');
      for (const [kind, value] of [['start', 'cola'], ['passed', 'cookie']]) {
        const item = panel.querySelector('[data-ai-action="' + kind + '"]');
        item.value = value;
        item.dispatchEvent(new Event('change'));
        await Promise.resolve();
        if (window.__mockState.ai.actions[kind] !== value) return false;
      }
      attention.value = 'boba';
      attention.dispatchEvent(new Event('change'));
      await Promise.resolve();
      controls[2].click();
      await Promise.resolve();
      const saved = bindings.hidden && only.disabled && window.__mockState.ai.actionsOnly
        && window.__mockState.ai.actions.attention === 'boba';
      panel.querySelector('button').click();
      await Promise.resolve();
      document.querySelector('#ai-settings-close').click();
      return closed && expanded && !dialog.open && off && valid && saved && attention.value === 'boba' && !panel.hidden
        && !controls[0].checked && controls[1].checked && !controls[2].disabled
        && window.__mockState.invokes.at(-1).cmd === 'clear_ai_sessions';
    `);
    assert(ai, 'AI settings should default off, preserve the other tool, and support clearing');
    const aiFailure = await evalJson(`
      const state = window.__mockState;
      const opener = document.querySelector('#ai-settings-open');
      const dialog = document.querySelector('#ai-settings-dialog');
      const panel = document.querySelector('#ai-settings');
      const outside = document.querySelector('#ai-settings-section > [role=alert]');
      const inside = dialog.querySelector('[role=alert]');
      const attention = panel.querySelector('[data-ai-action="attention"]');
      const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
      // A fully visible button can leave no room for the alert beneath it.
      await nextFrame();
      opener.scrollIntoView({ block: 'end' });
      if (Math.abs(opener.getBoundingClientRect().bottom - innerHeight) > 1) return false;
      const errorVisible = () => {
        const error = outside.getBoundingClientRect();
        return error.height > 0 && error.top >= 0 && error.bottom <= innerHeight;
      };
      const closeDialog = async () => {
        const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
        document.querySelector('#ai-settings-close').click();
        if (dialog.open) throw new Error('AI settings did not close');
        await closed;
      };
      opener.click();
      panel.querySelector('[data-ai="reactions"]').click();
      await Promise.resolve();
      const save = () => {
        attention.value = 'tea';
        attention.dispatchEvent(new Event('change', { bubbles: true }));
      };
      state.holdAiSave = true;
      save();
      await closeDialog();
      state.rejectAiSave(new Error('save failed'));
      await nextFrame();
      const rolledBack = !dialog.open && !panel.disabled && attention.value === 'boba'
        && outside.textContent.includes('未能保存') && errorVisible();
      opener.scrollIntoView({ block: 'end' });
      opener.click();
      dialog.scrollTop = dialog.scrollHeight;
      await nextFrame();
      const message = inside.getBoundingClientRect();
      const bounds = dialog.getBoundingClientRect();
      const visible = inside.textContent === outside.textContent && message.height > 0
        && message.top >= bounds.top && message.bottom <= bounds.bottom;
      await closeDialog();
      if (!errorVisible()) return false;
      opener.click();
      state.holdAiSave = false;
      save();
      await nextFrame();
      document.querySelector('#ai-settings-close').click();
      return rolledBack && visible && state.ai.actions.attention === 'tea' && !inside.textContent && !outside.textContent;
    `);
    assert(aiFailure, 'A failed AI save after closing must roll back and stay visible until a successful retry');
    // Companion moves character selection into the pet menu. Verify the
    // settings window never dispatches a competing request during handoff.
    const pendingSelection = await evalJson(`
      const state = window.__mockState;
      for (const payload of [{ packId: 'builtin.yierbubu', memberId: 'bubu' }, null]) {
        for (const handler of state.listeners['pet-selection-target-changed'] ?? []) handler({payload});
      }
      return { hidden: document.querySelector('#character-packs-panel').hidden,
        radios: document.querySelectorAll('input[name="character"]').length,
        requests: state.invokes.filter(i => i.cmd === 'request_character_selection').length };
    `);
    assert(pendingSelection.hidden && !pendingSelection.radios && !pendingSelection.requests,
      'Settings interfered with the pending menu handoff');
    const powerToggle = await evalJson(`
      const input = document.querySelector('input[name="powerSaving"]');
      if (!input?.getClientRects().length || input.checked) return false;
      input.click();
      await new Promise(r => setTimeout(r, 20));
      return window.__mockState.invokes.some(({cmd, args}) =>
        cmd === 'set_pet_preference' && args.change.kind === 'powerSaving' && args.change.value === true);
    `);
    assert(powerToggle, 'Windows power saving should default to off and send the saved preference');
    const afterPref = await evalJson(`
      const select = document.querySelector('#update-mode');
      select.value = 'auto';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 80));
      return {
        prefSaves: window.__mockState.invokes.filter((i) => i.cmd === 'set_pet_preference' && i.args?.change?.kind === 'updateMode').length,
        selectionRequests: window.__mockState.invokes.filter((i) => i.cmd === 'request_character_selection').length,
        packListCalls: window.__mockState.invokes.filter((i) => i.cmd === 'list_character_packs').length,
      };
    `);
    assert(
      afterPref.prefSaves === 1 && afterPref.selectionRequests === 0 && afterPref.packListCalls === 0,
      `General preference save should not touch external pack UI/selection: ${JSON.stringify(afterPref)}`,
    );
    const shareResult = await evalJson(`
      document.querySelector('#share-app-action').click();
      await new Promise((r) => setTimeout(r, 70));
      const label = document.querySelector('#share-app-action').textContent;
      document.querySelector('#open-download-page').click();
      await new Promise((r) => setTimeout(r, 60));
      return {
        copies: window.__mockState.invokes.filter((i) => i.cmd === 'copy_text').map((i) => i.args?.text),
        openCalls: window.__mockState.invokes.filter((i) => i.cmd === 'open_download_page').length,
        label,
      };
    `);
    assert(
      shareResult.copies.at(-1) === 'https://pet-companion-relay.app.workbuddy.host/download?sharecode=VCYXUQH3BT'
        && shareResult.openCalls === 1 && shareResult.label === '已复制 ✓',
      `Settings share actions mismatch: ${JSON.stringify(shareResult)}`,
    );
    results.push('desktop-settings-pack-ui');
  });

  await withPage(port, 340, 720, settingsMockScript, async ({ cdp, goto, evalJson }) => {
    await goto(baseUrl + '/settings.html');
    const stats = await evalJson(`
      const panel = document.querySelector('#stats');
      const values = () => [...panel.querySelectorAll('output')].map(el => el.value).join('|');
      const initial = values();
      window.__mockState.stats = { keys: 12345, clicks: 2396, scrolls: 1391, mousePx: 1304000 };
      document.dispatchEvent(new Event('visibilitychange'));
      await new Promise(resolve => setTimeout(resolve, 20));
      return {
        initial, today: values(),
        visible: !panel.hidden && panel.querySelector('#stats-error').hidden,
        fits: document.documentElement.scrollWidth <= innerWidth,
      };
    `);
    assert(stats.visible && stats.fits && stats.initial === '0|0|0|0 m' && stats.today === '12,345|2,396|1,391|326 m',
      'Incorrect local input totals: ' + JSON.stringify(stats));
    for (const width of [340, 440]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 720, deviceScaleFactor: 1, mobile: false });
      const layout = await evalJson(`
        const grid = document.querySelector('.stats-today');
        const stats = document.querySelector('#stats');
        const rect = stats.getBoundingClientRect();
        return {
          columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
          fits: grid.scrollWidth <= grid.clientWidth,
          first: stats === document.querySelector('#settings-fields > section'),
          inView: rect.top >= 0 && rect.bottom <= innerHeight,
        };
      `);
      assert(layout.first && layout.inView, 'Today’s statistics should appear at the top of settings at ' + width);
      assert(layout.fits && layout.columns === (width === 340 ? 2 : 4), 'Incorrect statistics layout at ' + width);
    }
    results.push('desktop-local-input-stats');
  });

  // 3. Desktop mode: pet-menu.html (builtin 3-level + 0-action external + custom-action external + 150% font scaling)
  const menuMockScript = `
    window.__menuMock = {
      state: {
        paused: false,
        character: '一二',
        isBuiltin: true,
        theme: 'warm',
        switchLabel: '叫布布来顶班',
        selectionVersion: 1,
        aiActions: [{ id: 'aiThink', label: '托腮思考' }, { id: 'aiType', label: '专注敲键' }],
        menuActions: [],
        hat: 'none',
        hatStyle: 'wizard',
        headphones: { enabled: true, model: 'airpodsMax', color: 'purple' },
        scale: 100,
        opacity: 100,
        room: { room: 'yierbubu', nickname: '一二', autoJoin: true, joined: true, connected: true, joinedRoom: 'yierbubu', joinedNickname: '一二' },
        expandLeft: false,
        layoutSeq: 1,
      },
      fitCalls: [],
      closedActions: [],
      appliedActions: [],
      roomInvokes: [],
      copies: [],
      listeners: {},
      emit(event, payload) {
        for (const fn of (this.listeners[event] || [])) fn({ payload });
      },
    };
    window.__TAURI__ = {
      window: {
        getCurrentWindow() {
          return {
            listen(event, cb) {
              (window.__menuMock.listeners[event] ||= []).push(cb);
              return Promise.resolve(() => {});
            }
          };
        }
      },
      core: {
        async invoke(cmd, args) {
          if (cmd === 'pet_menu_state') return window.__menuMock.state;
          if (cmd === 'fit_pet_menu') {
            window.__menuMock.fitCalls.push(args);
            return window.__menuMock.state.expandLeft;
          }
          if (cmd === 'close_pet_menu') {
            window.__menuMock.closedActions.push(args);
            return null;
          }
          if (cmd === 'apply_pet_menu_action') {
            window.__menuMock.appliedActions.push(args);
            return null;
          }
          if (cmd === 'copy_text') {
            window.__menuMock.copies.push(args);
            return null;
          }
          if (cmd === 'save_companion_draft') {
            window.__menuMock.roomInvokes.push({ cmd, args });
            window.__menuMock.state.room = {
              ...window.__menuMock.state.room,
              room: args.room,
              nickname: args.nickname,
            };
            return null;
          }
          if (cmd === 'set_companion_auto_join') {
            window.__menuMock.roomInvokes.push({ cmd, args });
            window.__menuMock.state.room = {
              ...window.__menuMock.state.room,
              autoJoin: args.autoJoin,
            };
            return {};
          }
          if (cmd === 'join_companion') {
            window.__menuMock.roomInvokes.push({ cmd, args });
            window.__menuMock.state.room = {
              room: args.room,
              nickname: args.nickname,
              autoJoin: args.autoJoin,
              joined: true,
              connected: false,
              joinedRoom: args.room,
              joinedNickname: args.nickname || window.__menuMock.state.character,
            };
            return {};
          }
          if (cmd === 'leave_companion') {
            window.__menuMock.roomInvokes.push({ cmd, args });
            window.__menuMock.state.room = {
              ...window.__menuMock.state.room,
              joined: false,
              connected: true,
              joinedRoom: '',
              joinedNickname: '',
            };
            return {};
          }
          return null;
        }
      }
    };
  `;

  await withPage(port, 600, 420, menuMockScript, async ({ goto, evalJson }) => {
    await goto(`${baseUrl}/pet-menu.html`);
    const menuChecks = await evalJson(`
      await new Promise((r) => setTimeout(r, 80));
      const builtinFit = window.__menuMock.fitCalls.at(-1);
      const builtinInteractVisible = !document.querySelector('#interact-trigger').hidden;
      const builtinTheme = document.documentElement.dataset.theme;
      const builtinSwitch = document.querySelector('#switch-character').textContent;
      const partnerHelp = document.querySelector('#partner-help');
      const builtinHelpLabel = partnerHelp?.textContent;
      const builtinHelpAction = partnerHelp?.dataset.action;
      if (partnerHelp?.hidden || builtinHelpLabel !== '让布布帮忙' || builtinHelpAction !== 'partnerHelp') {
        throw new Error('Unexpected builtin partner-help button: ' + builtinHelpLabel + '/' + builtinHelpAction);
      }
      const workItems = [...document.querySelectorAll('#submenu-work [data-interact]')].map(el => el.dataset.interact);
      if (workItems.join(',') !== 'aiThink,aiType,aiRaise,aiCelebrate,aiCrazy') {
        throw new Error('Unexpected work submenu actions: ' + workItems.join(','));
      }
      const headStack = document.querySelector('#head-stack-interact');
      const partner = document.querySelector('#partner-interact');
      if (partner?.dataset.interact !== 'cheekKiss' || partner.textContent !== '亲亲') throw new Error('Missing kiss on Yier');
      if (headStack?.disabled || partner.disabled) throw new Error('Pair actions should be enabled in solo mode');
      window.__menuMock.state.teamActive = true;
      window.__menuMock.state.partnerPresent = true;
      window.__menuMock.emit('pet-team-state', true);
      await new Promise((r) => setTimeout(r, 80));
      if (partnerHelp.textContent !== '让布布先撤' || partnerHelp.dataset.action !== 'partnerLeave') {
        throw new Error('Partner help button did not flip to leave on Yier: ' + partnerHelp.textContent);
      }
      if (!headStack.disabled || !partner.disabled || headStack.getAttribute('aria-disabled') !== 'true'
        || partner.getAttribute('aria-disabled') !== 'true') {
        throw new Error('Pair actions (headStack / cheekKiss) must be disabled while partner is present');
      }
      const beforeDisabledClick = window.__menuMock.closedActions.length;
      headStack.click();
      partner.click();
      await new Promise((r) => setTimeout(r, 40));
      if (window.__menuMock.closedActions.length !== beforeDisabledClick) {
        throw new Error('Disabled pair actions must not dispatch menu clicks');
      }
      window.__menuMock.state.character = '布布';
      window.__menuMock.emit('pet-preferences', { character: '布布' });
      await new Promise((r) => setTimeout(r, 80));
      if (partner.dataset.interact !== 'nuzzle' || partner.textContent !== '贴贴') throw new Error('Missing nuzzle on Bubu');
      if (!headStack.disabled || !partner.disabled) throw new Error('Pair actions must stay disabled on Bubu while partner is present');
      if (partnerHelp.textContent !== '让一二先撤' || partnerHelp.dataset.action !== 'partnerLeave') {
        throw new Error('Partner help button did not flip to Yier leave on Bubu: ' + partnerHelp.textContent);
      }
      window.__menuMock.state.teamActive = false;
      window.__menuMock.state.partnerPresent = false;
      window.__menuMock.emit('pet-team-state', false);
      await new Promise((r) => setTimeout(r, 80));
      if (partnerHelp.textContent !== '让一二帮忙' || partnerHelp.dataset.action !== 'partnerHelp') {
        throw new Error('Partner help button did not revert on Bubu: ' + partnerHelp.textContent);
      }
      if (headStack.disabled || partner.disabled) throw new Error('Pair actions did not re-enable after partner left');
      // Pending handoff updates switch target and survives pet-preferences broadcasts.
      window.__menuMock.state = {
        ...window.__menuMock.state,
        character: '一二',
        isBuiltin: true,
        theme: 'warm',
        switchLabel: '让一二交班',
      };
      window.__menuMock.emit('pet-selection-target-changed', { packId: 'builtin.yierbubu', memberId: 'bubu' });
      await new Promise((r) => setTimeout(r, 80));
      const pendingSwitch = document.querySelector('#switch-character').textContent;
      window.__menuMock.emit('pet-preferences', { character: '一二' });
      await new Promise((r) => setTimeout(r, 80));
      const pendingSwitchAfterPrefs = document.querySelector('#switch-character').textContent;
      if (document.querySelector('#submenu-do [data-interact]')?.dataset.interact !== 'headStack') {
        throw new Error('Head stack should be first in the builtin action submenu');
      }
      const away = document.querySelector('#menu-root > #away-trigger');
      const awayMenu = document.querySelector('#submenu-away');
      if (!away || away.hidden || !awayMenu.hidden || document.querySelector('#submenu-do [data-interact="sleep"], #submenu-do [data-interact="cellExperiment"]'))
        throw new Error('Away actions should have their own menu');
      const hpPanel = document.querySelector('#submenu-headphones');
      const hpModels = [...hpPanel.querySelectorAll('[data-hp-model]')].map((b) => b.dataset.hpModel);
      const hpColors = [...hpPanel.querySelectorAll('[data-hp-color]')].map((b) => b.dataset.hpColor);
      const hpChecked = hpPanel.querySelector('[data-hp-color][aria-checked="true"]')?.dataset.hpColor;
      const scaleSlider = document.querySelector('#scale-slider');
      const scaleNumber = document.querySelector('#scale-number');
      const opacitySlider = document.querySelector('#opacity-slider');
      const opacityNumber = document.querySelector('#opacity-number');
      const scaleInitial = { min: scaleSlider.min, max: scaleSlider.max, value: scaleSlider.value, number: scaleNumber.value };
      const opacityInitial = { min: opacitySlider.min, max: opacitySlider.max, value: opacitySlider.value, number: opacityNumber.value };

      const resetMenu = async () => {
        window.dispatchEvent(new Event('focus'));
        await new Promise((r) => setTimeout(r, 100));
      };

      for (const left of [true, false]) {
        window.__menuMock.state.expandLeft = left;
        await resetMenu();
        document.querySelector('#interact-trigger').click();
        for (const category of ['eat', 'drink', 'do', 'ai']) {
          document.querySelector('[data-category=' + category + ']').click();
          await new Promise(r => setTimeout(r, 140));
          const parent = document.querySelector('#submenu-interact').getBoundingClientRect();
          const child = document.querySelector('#submenu-' + category).getBoundingClientRect();
          const gap = left ? parent.left - child.right : child.left - parent.right;
          if (!child.width || Math.abs(gap - 4) > 1) {
            throw new Error('Unexpected submenu gap: ' + category + ' left=' + left + ' gap=' + gap);
          }
        }
      }
      await resetMenu();

      document.querySelector('#interact-trigger').click();
      document.querySelector('[data-category=ai]').click();
      const aiItem = document.querySelector('#submenu-ai button');
      if (aiItem.textContent !== '托腮思考' || aiItem.closest('[hidden]')) throw new Error('Missing AI submenu');
      aiItem.click();
      const manual = window.__menuMock.closedActions.at(-1)?.action?.interactAction;
      if (manual?.actionId !== 'aiThink' || manual.selectionVersion !== 1) throw new Error('Manual AI dispatch failed');
      await resetMenu();
      const closedBeforeLive = window.__menuMock.closedActions.length;
      const applyVia = async (triggerSel, itemSel) => {
        document.querySelector(triggerSel).click();
        await new Promise((r) => setTimeout(r, 30));
        const el = document.querySelector(itemSel);
        el.click();
        await new Promise((r) => setTimeout(r, 60));
        const action = window.__menuMock.appliedActions.at(-1)?.action;
        const panelOpen = !el.closest('[role="menu"]').hidden;
        await resetMenu();
        return { action, panelOpen };
      };

      // 根菜单「帽子」「耳机」只是入口；开关放回子菜单第一行：关着只显示开关，打开才展开选项
      const hatRow = document.querySelector('#hat-trigger');
      const hatPanel = document.querySelector('#submenu-hat');
      const hatToggle = document.querySelector('#hat-toggle');
      const hatOptions = document.querySelector('#hat-options');
      const hpRow = document.querySelector('#headphones-trigger');
      const hpToggle = document.querySelector('#headphones-toggle');
      const hpOptions = document.querySelector('#headphones-options');
      const visibleCount = (root, sel) => [...root.querySelectorAll(sel)].filter((el) => el.getClientRects().length > 0).length;

      window.__menuMock.state.hat = 'none';
      window.__menuMock.state.hatStyle = 'wizard';
      window.__menuMock.emit('pet-menu-opened', null);
      await new Promise((r) => setTimeout(r, 80));
      const hatRootText = hatRow.textContent.trim();
      hatRow.click();
      await new Promise((r) => setTimeout(r, 30));
      const hatOffPanel = {
        rootText: hatRootText,
        open: !hatPanel.hidden,
        toggleRole: hatToggle.getAttribute('role'),
        toggleChecked: hatToggle.getAttribute('aria-checked'),
        switchTrack: Boolean(hatToggle.querySelector('.menu-toggle-switch')),
        optionsHidden: hatOptions.hidden,
        visibleStyles: visibleCount(hatPanel, '[data-hat]'),
        checkedStyles: hatPanel.querySelectorAll('[data-hat][aria-checked="true"]').length,
      };
      // 关着时点开关 = 恢复上次款式（魔法帽），菜单不关、子菜单不关
      hatToggle.click();
      await new Promise((r) => setTimeout(r, 60));
      const hatToggleOnApply = {
        action: window.__menuMock.appliedActions.at(-1)?.action,
        rootVisible: !document.querySelector('#menu-root').hidden,
        panelOpen: !hatPanel.hidden,
      };
      await resetMenu();

      // 戴着时：开关打勾，款式列表展开，当前款式打勾；点别的款式直接换
      window.__menuMock.state.hat = 'santa';
      window.__menuMock.emit('pet-menu-opened', null);
      await new Promise((r) => setTimeout(r, 80));
      hatRow.click();
      await new Promise((r) => setTimeout(r, 30));
      const hatOnState = {
        toggleChecked: hatToggle.getAttribute('aria-checked'),
        optionsHidden: hatOptions.hidden,
        divider: getComputedStyle(hatOptions).borderTopStyle,
        styleLabel: hatOptions.querySelector('.menu-group-label')?.textContent,
        styles: visibleCount(hatOptions, '[data-hat]'),
        santaChecked: hatOptions.querySelector('[data-hat="santa"]').getAttribute('aria-checked'),
        checkedCount: hatOptions.querySelectorAll('[data-hat][aria-checked="true"]').length,
      };
      document.querySelector('[data-hat="crown"]').click();
      await new Promise((r) => setTimeout(r, 60));
      const hatApply = {
        action: window.__menuMock.appliedActions.at(-1)?.action,
        panelOpen: !hatPanel.hidden,
      };
      // 点开关摘掉；偏好广播 hat=none 后选项收起只留开关，子菜单仍打开
      hatToggle.click();
      await new Promise((r) => setTimeout(r, 60));
      const hatToggleOffApply = {
        action: window.__menuMock.appliedActions.at(-1)?.action,
        rootVisible: !document.querySelector('#menu-root').hidden,
      };
      window.__menuMock.state.hat = 'none';
      window.__menuMock.emit('pet-menu-opened', null);
      await new Promise((r) => setTimeout(r, 80));
      const hatOffAfterToggle = {
        panelOpen: !hatPanel.hidden,
        toggleChecked: hatToggle.getAttribute('aria-checked'),
        optionsHidden: hatOptions.hidden,
        visibleStyles: visibleCount(hatPanel, '[data-hat]'),
      };
      await resetMenu();

      // 耳机同样：关着只显示开关；点开关戴上上次的型号与配色
      window.__menuMock.state.headphones = { enabled: false, model: 'beihaiBear', color: 'bear-pink' };
      window.__menuMock.emit('pet-menu-opened', null);
      await new Promise((r) => setTimeout(r, 80));
      hpRow.click();
      await new Promise((r) => setTimeout(r, 30));
      const hpOffPanel = {
        open: !hpPanel.hidden,
        toggleRole: hpToggle.getAttribute('role'),
        toggleChecked: hpToggle.getAttribute('aria-checked'),
        optionsHidden: hpOptions.hidden,
        visibleModels: visibleCount(hpOptions, '[data-hp-model]'),
        visibleColors: visibleCount(hpOptions, '[data-hp-color]'),
      };
      hpToggle.click();
      await new Promise((r) => setTimeout(r, 60));
      const hpOnApply = {
        action: window.__menuMock.appliedActions.at(-1)?.action,
        rootVisible: !document.querySelector('#menu-root').hidden,
        panelOpen: !hpPanel.hidden,
      };
      await resetMenu();

      // 戴着 Max：开关打勾、型号 + 6 色展开，当前型号 / 颜色打勾
      window.__menuMock.state.headphones = { enabled: true, model: 'airpodsMax', color: 'purple' };
      window.__menuMock.emit('pet-menu-opened', null);
      await new Promise((r) => setTimeout(r, 80));
      hpRow.click();
      await new Promise((r) => setTimeout(r, 30));
      const hpOnPanel = {
        toggleChecked: hpToggle.getAttribute('aria-checked'),
        optionsHidden: hpOptions.hidden,
        height: hpPanel.offsetHeight,
        models: visibleCount(hpOptions, '[data-hp-model]'),
        colors: visibleCount(hpOptions, '[data-hp-color]'),
        switches: hpPanel.querySelectorAll('.menu-toggle').length,
        checkedModel: hpOptions.querySelector('[data-hp-model][aria-checked="true"]')?.dataset.hpModel,
        checkedColor: hpOptions.querySelector('[data-hp-color][aria-checked="true"]')?.dataset.hpColor,
      };
      await resetMenu();
      const hpModelApply = await applyVia('#headphones-trigger', '[data-hp-model="beihaiBear"]');
      const hpColorApply = await applyVia('#headphones-trigger', '[data-hp-color="blue"]');
      hpRow.click();
      await new Promise((r) => setTimeout(r, 30));
      hpToggle.click();
      await new Promise((r) => setTimeout(r, 60));
      const hpOffApply = {
        action: window.__menuMock.appliedActions.at(-1)?.action,
        rootVisible: !document.querySelector('#menu-root').hidden,
      };
      await resetMenu();

      // 北海巨熊 4 色、BearPods 无配色占位：选项高度都与 Max 一致，切型号面板不跳
      window.__menuMock.state.headphones = { enabled: true, model: 'beihaiBear', color: 'bear-pink' };
      window.__menuMock.emit('pet-menu-opened', null);
      await new Promise((r) => setTimeout(r, 80));
      hpRow.click();
      await new Promise((r) => setTimeout(r, 30));
      const hpBearPanel = {
        height: hpPanel.offsetHeight,
        colors: visibleCount(hpOptions, '[data-hp-color]'),
        checkedModel: hpOptions.querySelector('[data-hp-model][aria-checked="true"]')?.dataset.hpModel,
        checkedColor: hpOptions.querySelector('[data-hp-color][aria-checked="true"]')?.dataset.hpColor,
      };
      await resetMenu();

      window.__menuMock.state.headphones = { enabled: true, model: 'earPods', color: '' };
      window.__menuMock.emit('pet-menu-opened', null);
      await new Promise((r) => setTimeout(r, 80));
      hpRow.click();
      await new Promise((r) => setTimeout(r, 30));
      const hpEarPanel = {
        models: visibleCount(hpOptions, '[data-hp-model]'),
        colors: visibleCount(hpOptions, '[data-hp-color]'),
        placeholder: hpOptions.querySelector('.menu-color-empty')?.textContent,
        height: hpPanel.offsetHeight,
        checkedModel: hpOptions.querySelector('[data-hp-model][aria-checked="true"]')?.dataset.hpModel,
      };
      await resetMenu();

      // 尺寸滑条 + 数字输入（80 → 120 → 越界 999 收敛到 150）
      document.querySelector('#scale-trigger').click();
      await new Promise((r) => setTimeout(r, 30));
      scaleSlider.value = '80';
      scaleSlider.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 60));
      const scaleSliderApply = window.__menuMock.appliedActions.at(-1)?.action;
      const scaleAfterSlider = { number: scaleNumber.value, open: !document.querySelector('#submenu-scale').hidden };
      scaleNumber.value = '120';
      scaleNumber.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 60));
      const scaleNumberApply = window.__menuMock.appliedActions.at(-1)?.action;
      const scaleAfterNumber = { slider: scaleSlider.value };
      scaleNumber.value = '999';
      scaleNumber.dispatchEvent(new Event('input', { bubbles: true }));
      scaleNumber.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 60));
      const scaleClampApply = window.__menuMock.appliedActions.at(-1)?.action;
      const scaleAfterClamp = { slider: scaleSlider.value, number: scaleNumber.value };
      await resetMenu();

      // 透明度滑条
      document.querySelector('#opacity-trigger').click();
      await new Promise((r) => setTimeout(r, 30));
      opacitySlider.value = '30';
      opacitySlider.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 60));
      const opacityApply = window.__menuMock.appliedActions.at(-1)?.action;
      const opacityAfterSlider = { number: opacityNumber.value, open: !document.querySelector('#submenu-opacity').hidden };
      await resetMenu();
      // 房间区（常驻根菜单顶部）：输入房间号 / 昵称自动记忆、自动加入开关、直接加入 / 退出（都不关菜单）
      const roomPanel = document.querySelector('#room-section');
      const roomCodeInput = document.querySelector('#room-code');
      const roomNickInput = document.querySelector('#room-nick');
      const roomAutoBtn = document.querySelector('#room-auto');
      const roomAction = document.querySelector('#room-action');
      const clickRoom = (button) => button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      const roomButton = () => {
        const { left, top, width, height } = roomAction.getBoundingClientRect();
        return {
          position: [left, top, width, height],
          background: getComputedStyle(roomAction).backgroundColor,
          label: roomAction.textContent, disabled: roomAction.disabled, title: roomAction.title,
          single: roomPanel.querySelectorAll('button:not([role="switch"])').length === 1,
          noStatus: !document.querySelector('#room-note') && document.querySelector('#room-error').hidden,
        };
      };
      const roomInit = {
        ...roomButton(),
        open: !roomPanel.hidden,
        inRoot: roomPanel.closest('#menu-root') !== null,
        noSubmenu: document.querySelector('#room-trigger') === null && document.querySelector('#submenu-room') === null,
        rootOpen: !document.querySelector('#menu-root').hidden,
        code: roomCodeInput.value,
        nick: roomNickInput.value,
        autoChecked: roomAutoBtn.getAttribute('aria-checked'),
        fields: roomPanel.querySelectorAll('.menu-text-input').length,
        legacySettingsButton: roomPanel.querySelector('[data-action="roomSettings"]') !== null,
      };
      const setRoomInput = (el, value) => {
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setRoomInput(roomCodeInput, 'newroom');
      await new Promise((r) => setTimeout(r, 60));
      setRoomInput(roomNickInput, '布布');
      await new Promise((r) => setTimeout(r, 60));
      const roomEditedState = {
        ...roomButton(),
        lastDraft: window.__menuMock.roomInvokes.filter((i) => i.cmd === 'save_companion_draft').at(-1),
      };
      setRoomInput(roomCodeInput, '   ');
      await new Promise((r) => setTimeout(r, 30));
      const roomEmptyJoined = roomButton();
      clickRoom(roomAction);
      await new Promise((r) => setTimeout(r, 60));
      const roomEmptyLeft = roomButton();
      setRoomInput(roomCodeInput, 'newroom');
      await new Promise((r) => setTimeout(r, 30));
      clickRoom(roomAutoBtn);
      await new Promise((r) => setTimeout(r, 40));
      const roomAutoOff = {
        checked: roomAutoBtn.getAttribute('aria-checked'),
        last: window.__menuMock.roomInvokes.filter((i) => i.cmd === 'set_companion_auto_join').at(-1),
      };
      clickRoom(roomAutoBtn);
      await new Promise((r) => setTimeout(r, 40));
      const roomAutoOn = {
        checked: roomAutoBtn.getAttribute('aria-checked'),
        last: window.__menuMock.roomInvokes.filter((i) => i.cmd === 'set_companion_auto_join').at(-1),
      };
      clickRoom(roomAction);
      await new Promise((r) => setTimeout(r, 100));
      const roomJoined = {
        ...roomButton(),
        lastJoin: window.__menuMock.roomInvokes.filter((i) => i.cmd === 'join_companion').at(-1),
        panelOpen: !roomPanel.hidden,
        code: roomCodeInput.value,
        nick: roomNickInput.value,
      };
      window.__menuMock.state.room.connected = true;
      window.__menuMock.emit('pet-menu-opened', null);
      await new Promise((r) => setTimeout(r, 90));
      const roomConnected = {
        ...roomButton(),
        autoChecked: roomAutoBtn.getAttribute('aria-checked'),
      };
      clickRoom(roomAction);
      await new Promise((r) => setTimeout(r, 100));
      const roomLeft = {
        ...roomButton(),
        lastLeave: window.__menuMock.roomInvokes.filter((i) => i.cmd === 'leave_companion').at(-1),
        panelOpen: !roomPanel.hidden,
        code: roomCodeInput.value,
        nick: roomNickInput.value,
      };
      await resetMenu();
      const liveClosedDelta = window.__menuMock.closedActions.length - closedBeforeLive;


      for (const kind of ['cellExperiment', 'sleep']) {
        await resetMenu();
        away.click();
        if (awayMenu.hidden) throw new Error('Away panel did not open');
        awayMenu.querySelector('[data-interact="' + kind + '"]').click();
        if (window.__menuMock.closedActions.at(-1)?.action?.interact !== kind)
          throw new Error('Away menu did not dispatch ' + kind);
      }
      await resetMenu();

      // Switch to 0-action external member
      window.__menuMock.state = {
        paused: false,
        character: '一二',
        isBuiltin: false,
        theme: 'cool',
        switchLabel: '叫小芽来顶班',
        selectionVersion: 5,
        menuActions: [],
        hat: 'none',
        headphones: { enabled: false, model: 'airpodsMax', color: '' },
        scale: 80,
        opacity: 90,
        room: null,
        expandLeft: false,
        layoutSeq: 2,
      };
      window.__menuMock.emit('pet-character-selection', {
        selection: { packId: 'example.zero', memberId: 'a' },
        version: 5,
      });
      await new Promise((r) => setTimeout(r, 80));
      if (!away.hidden) throw new Error('External character should hide experiment');
      const zeroInteractHidden = document.querySelector('#interact-trigger').hidden;
      const zeroPartnerHelpHidden = document.querySelector('#partner-help').hidden;
      if (!zeroPartnerHelpHidden) throw new Error('External pack must hide builtin partner-help item');
      const zeroHatHidden = document.querySelector('#hat-trigger').hidden;
      const zeroHeadphonesHidden = document.querySelector('#headphones-trigger').hidden;
      const zeroLegacySwitchesAbsent = document.querySelector('#root-hat-toggle') === null
        && document.querySelector('#root-headphones-toggle') === null;
      const zeroRoomDisabled = ['code', 'nick', 'auto', 'action'].every(id => document.querySelector('#room-' + id).disabled);
      const zeroTheme = document.documentElement.dataset.theme;
      const zeroSwitch = document.querySelector('#switch-character').textContent;
      const zeroFit = window.__menuMock.fitCalls.at(-1);

      // Fire pet-preferences while on 0-action external pack: must NOT overwrite switch label or theme
      window.__menuMock.emit('pet-preferences', { character: '布布' });
      await new Promise((r) => setTimeout(r, 40));
      const zeroSwitchAfterPrefs = document.querySelector('#switch-character').textContent;

      // Switch to external member with custom menu actions
      window.__menuMock.state = {
        paused: false,
        character: '一二',
        isBuiltin: false,
        theme: 'warm',
        switchLabel: '叫小芽来顶班',
        selectionVersion: 7,
        menuActions: [
          { id: 'wiggle', label: '抖抖叶子' },
          { id: 'stretch_leaf', label: '伸展枝条' },
        ],
        hat: 'none',
        headphones: { enabled: false, model: 'airpodsMax', color: '' },
        scale: 80,
        opacity: 90,
        room: { room: 'yierbubu', nickname: '小芽', autoJoin: false, joined: false, connected: true },
        expandLeft: false,
        layoutSeq: 3,
      };
      window.__menuMock.emit('pet-character-selection', {
        selection: { packId: 'example.sprouts', memberId: 'leaf' },
        version: 7,
      });
      await new Promise((r) => setTimeout(r, 80));
      const customInteractVisible = !document.querySelector('#interact-trigger').hidden;
      const customFit = window.__menuMock.fitCalls.at(-1);
      // Open interact submenu & click second custom action
      document.querySelector('#interact-trigger').click();
      await new Promise((r) => setTimeout(r, 40));
      const customPanelVisible = !document.querySelector('#submenu-custom-interact').hidden;
      const customItems = [...document.querySelectorAll('#submenu-custom-interact [role="menuitem"]')];
      customItems[1].click();
      await new Promise((r) => setTimeout(r, 40));
      const dispatchedAction = window.__menuMock.closedActions.at(-1);

      // Reopen a reused macOS menu window via pet-menu-layout without a window focus event:
      // must unlock closing, refresh paused state, re-fit for the new layoutSeq, and collapse open submenus.
      window.__menuMock.state = {
        paused: true,
        character: '一二',
        isBuiltin: true,
        theme: 'warm',
        switchLabel: '让布布交班',
        selectionVersion: 8,
        menuActions: [],
        expandLeft: true,
        layoutSeq: 4,
      };
      window.__menuMock.emit('pet-menu-layout', true);
      await new Promise((r) => setTimeout(r, 80));
      const reusedPauseLabel = document.querySelector('#pause').textContent;
      const reusedFitSeq = window.__menuMock.fitCalls.at(-1)?.layoutSeq;
      document.querySelector('#interact-trigger').click();
      await new Promise((r) => setTimeout(r, 40));
      const submenuBeforeRelayout = !document.querySelector('#submenu-interact').hidden;
      window.__menuMock.emit('pet-menu-layout', false);
      await new Promise((r) => setTimeout(r, 80));
      const submenuCollapsedOnRelayout = document.querySelector('#submenu-interact').hidden;
      document.querySelector('#pause').click();
      await new Promise((r) => setTimeout(r, 40));
      const reusedDispatchedAction = window.__menuMock.closedActions.at(-1);

      // Simulate 150% Windows text scaling on 3-level builtin menu and confirm layout grows & has no clipping
      document.documentElement.style.fontSize = '24px';
      window.__menuMock.state = {
        paused: false,
        character: '布布',
        isBuiltin: true,
        theme: 'cool',
        switchLabel: '叫一二来顶班',
        selectionVersion: 9,
        menuActions: [],
        hat: 'none',
        headphones: { enabled: true, model: 'airpodsMax', color: 'purple' },
        scale: 100,
        opacity: 100,
        room: { room: 'yierbubu', nickname: '一二', autoJoin: true, joined: true, connected: true },
        expandLeft: false,
        layoutSeq: 5,
      };
      window.__menuMock.emit('pet-character-selection', {
        selection: { packId: 'builtin.yierbubu', memberId: 'bubu' },
        version: 9,
      });
      await new Promise((r) => setTimeout(r, 80));
      const scaledFit = window.__menuMock.fitCalls.at(-1);
      const root = document.querySelector('#menu-root');
      const rootRect = root.getBoundingClientRect();
      const rootStyle = getComputedStyle(root);

      return {
        builtinFit,
        builtinInteractVisible,
        builtinTheme,
        builtinSwitch,
        pendingSwitch,
        pendingSwitchAfterPrefs,
        hpModels,
        hpColors,
        hpChecked,
        hatOffPanel,
        hatToggleOnApply,
        hatOnState,
        hatApply,
        hatToggleOffApply,
        hatOffAfterToggle,
        hpOffPanel,
        hpOnApply,
        hpOnPanel,
        hpModelApply,
        hpColorApply,
        hpOffApply,
        hpBearPanel,
        hpEarPanel,
        zeroLegacySwitchesAbsent,
        scaleInitial,
        opacityInitial,
        scaleSliderApply,
        scaleNumberApply,
        scaleClampApply,
        scaleAfterSlider,
        scaleAfterNumber,
        scaleAfterClamp,
        opacityApply,
        opacityAfterSlider,
        liveClosedDelta,
        roomInit,
        roomEditedState,
        roomEmptyJoined,
        roomEmptyLeft,
        roomAutoOff,
        roomAutoOn,
        roomJoined,
        roomConnected,
        roomLeft,
        zeroInteractHidden,
        zeroHatHidden,
        zeroHeadphonesHidden,
        zeroRoomDisabled,
        zeroTheme,
        zeroSwitch,
        zeroSwitchAfterPrefs,
        zeroFit,
        customInteractVisible,
        customFit,
        customPanelVisible,
        customItemLabels: customItems.map((b) => b.textContent),
        dispatchedAction,
        reusedPauseLabel,
        reusedFitSeq,
        submenuBeforeRelayout,
        submenuCollapsedOnRelayout,
        reusedDispatchedAction,
        scaledFit,
        rootOverflow: root.scrollHeight - Math.ceil(rootRect.height),
        rootScrollHeight: root.scrollHeight,
        rootScrollable: rootStyle.overflowY === 'auto' || rootStyle.overflowY === 'scroll',
      };
    `);

    assert(menuChecks.builtinInteractVisible && menuChecks.builtinTheme === 'warm', `Builtin menu check failed: ${JSON.stringify(menuChecks)}`);
    assert(menuChecks.pendingSwitch === '让一二交班' && menuChecks.pendingSwitchAfterPrefs === '让一二交班', `Pending handoff menu label failed: ${JSON.stringify(menuChecks)}`);
    assert(menuChecks.hpModels.join() === 'airpodsMax,earPods,beihaiBear', `Headphone models mismatch: ${JSON.stringify(menuChecks.hpModels)}`);
    assert(menuChecks.hpColors.join() === 'silver,midnight,starlight,blue,purple,orange' && menuChecks.hpChecked === 'purple',
      `Headphone colors mismatch: ${JSON.stringify(menuChecks)}`);
    assert(
      menuChecks.hatOffPanel?.rootText === '帽子' && menuChecks.hatOffPanel?.open === true
        && menuChecks.hatOffPanel?.toggleRole === 'menuitemcheckbox' && menuChecks.hatOffPanel?.toggleChecked === 'false'
        && menuChecks.hatOffPanel?.switchTrack && menuChecks.hatOffPanel?.optionsHidden === true
        && menuChecks.hatOffPanel?.visibleStyles === 0 && menuChecks.hatOffPanel?.checkedStyles === 0,
      `Hat off panel should show only the switch: ${JSON.stringify(menuChecks.hatOffPanel)}`,
    );
    assert(
      menuChecks.hatToggleOnApply?.action?.hat === 'wizard' && menuChecks.hatToggleOnApply?.rootVisible === true
        && menuChecks.hatToggleOnApply?.panelOpen === true,
      `Hat toggle while off should wear remembered style: ${JSON.stringify(menuChecks.hatToggleOnApply)}`,
    );
    assert(
      menuChecks.hatOnState?.toggleChecked === 'true' && menuChecks.hatOnState?.optionsHidden === false
        && menuChecks.hatOnState?.divider === 'solid' && menuChecks.hatOnState?.styleLabel === '款式'
        && menuChecks.hatOnState?.styles === 8 && menuChecks.hatOnState?.santaChecked === 'true'
        && menuChecks.hatOnState?.checkedCount === 1,
      `Hat on panel mismatch: ${JSON.stringify(menuChecks.hatOnState)}`,
    );
    assert(menuChecks.hatApply?.action?.hat === 'crown' && menuChecks.hatApply?.panelOpen === true,
      `Hat style apply mismatch: ${JSON.stringify(menuChecks.hatApply)}`);
    assert(
      menuChecks.hatToggleOffApply?.action?.hat === 'none' && menuChecks.hatToggleOffApply?.rootVisible === true,
      `Hat toggle off action mismatch: ${JSON.stringify(menuChecks.hatToggleOffApply)}`,
    );
    assert(
      menuChecks.hatOffAfterToggle?.panelOpen === true && menuChecks.hatOffAfterToggle?.toggleChecked === 'false'
        && menuChecks.hatOffAfterToggle?.optionsHidden === true && menuChecks.hatOffAfterToggle?.visibleStyles === 0,
      `Hat options should collapse after toggling off: ${JSON.stringify(menuChecks.hatOffAfterToggle)}`,
    );
    assert(
      menuChecks.hpOffPanel?.open === true && menuChecks.hpOffPanel?.toggleRole === 'menuitemcheckbox'
        && menuChecks.hpOffPanel?.toggleChecked === 'false' && menuChecks.hpOffPanel?.optionsHidden === true
        && menuChecks.hpOffPanel?.visibleModels === 0 && menuChecks.hpOffPanel?.visibleColors === 0,
      `Headphones off panel should show only the switch: ${JSON.stringify(menuChecks.hpOffPanel)}`,
    );
    assert(
      menuChecks.hpOnApply?.action?.headphones === true && menuChecks.hpOnApply?.rootVisible === true
        && menuChecks.hpOnApply?.panelOpen === true,
      `Headphones toggle while off should wear remembered pair: ${JSON.stringify(menuChecks.hpOnApply)}`,
    );
    assert(
      menuChecks.hpOnPanel?.toggleChecked === 'true' && menuChecks.hpOnPanel?.optionsHidden === false
        && menuChecks.hpOnPanel?.models === 3 && menuChecks.hpOnPanel?.colors === 6
        && menuChecks.hpOnPanel?.switches === 1 && menuChecks.hpOnPanel?.checkedModel === 'airpodsMax'
        && menuChecks.hpOnPanel?.checkedColor === 'purple',
      `Headphones on panel mismatch: ${JSON.stringify(menuChecks.hpOnPanel)}`,
    );
    assert(
      menuChecks.hpModelApply?.action?.headphoneModel === 'beihaiBear' && menuChecks.hpModelApply?.panelOpen === true
        && menuChecks.hpColorApply?.action?.headphoneColor === 'blue' && menuChecks.hpColorApply?.panelOpen === true,
      `Headphone apply mismatch: ${JSON.stringify({ m: menuChecks.hpModelApply, c: menuChecks.hpColorApply })}`,
    );
    assert(
      menuChecks.hpOffApply?.action?.headphones === false && menuChecks.hpOffApply?.rootVisible === true,
      `Headphones toggle off action mismatch: ${JSON.stringify(menuChecks.hpOffApply)}`,
    );
    assert(
      menuChecks.hpOnPanel?.height === menuChecks.hpBearPanel?.height
        && menuChecks.hpOnPanel?.height === menuChecks.hpEarPanel?.height
        && menuChecks.hpBearPanel?.colors === 4 && menuChecks.hpBearPanel?.checkedModel === 'beihaiBear'
        && menuChecks.hpBearPanel?.checkedColor === 'bear-pink'
        && menuChecks.hpEarPanel?.models === 3 && menuChecks.hpEarPanel?.colors === 0
        && menuChecks.hpEarPanel?.placeholder === '这个型号没有配色'
        && menuChecks.hpEarPanel?.checkedModel === 'earPods',
      `Headphone panel height stability / placeholder mismatch: ${JSON.stringify({ on: menuChecks.hpOnPanel, bear: menuChecks.hpBearPanel, ear: menuChecks.hpEarPanel })}`,
    );
    assert(menuChecks.scaleInitial?.min === '25' && menuChecks.scaleInitial?.max === '150' && menuChecks.scaleInitial?.number === '100',
      `Scale slider bounds mismatch: ${JSON.stringify(menuChecks.scaleInitial)}`);
    assert(menuChecks.opacityInitial?.min === '10' && menuChecks.opacityInitial?.max === '100' && menuChecks.opacityInitial?.number === '100',
      `Opacity slider bounds mismatch: ${JSON.stringify(menuChecks.opacityInitial)}`);
    assert(menuChecks.zeroLegacySwitchesAbsent === true, 'Legacy standalone root switches should be gone');
    assert(menuChecks.scaleSliderApply?.scale === 80 && menuChecks.scaleAfterSlider?.number === '80' && menuChecks.scaleAfterSlider?.open,
      `Scale slider apply mismatch: ${JSON.stringify({ a: menuChecks.scaleSliderApply, s: menuChecks.scaleAfterSlider })}`);
    assert(menuChecks.scaleNumberApply?.scale === 120 && menuChecks.scaleAfterNumber?.slider === '120',
      `Scale number apply mismatch: ${JSON.stringify({ a: menuChecks.scaleNumberApply, s: menuChecks.scaleAfterNumber })}`);
    assert(menuChecks.scaleClampApply?.scale === 150 && menuChecks.scaleAfterClamp?.slider === '150' && menuChecks.scaleAfterClamp?.number === '150',
      `Scale clamp mismatch: ${JSON.stringify({ a: menuChecks.scaleClampApply, s: menuChecks.scaleAfterClamp })}`);
    assert(menuChecks.opacityApply?.opacity === 30 && menuChecks.opacityAfterSlider?.number === '30' && menuChecks.opacityAfterSlider?.open,
      `Opacity slider apply mismatch: ${JSON.stringify({ a: menuChecks.opacityApply, s: menuChecks.opacityAfterSlider })}`);
    assert(menuChecks.roomInit.background !== menuChecks.roomLeft.background, 'Join and leave need distinct colors');
    for (const [state, label, disabled] of [
      [menuChecks.roomInit, '退出房间', false],
      [menuChecks.roomEditedState, '退出房间', false],
      [menuChecks.roomEmptyJoined, '退出房间', false],
      [menuChecks.roomEmptyLeft, '加入房间', true],
      [menuChecks.roomJoined, '退出房间', false],
      [menuChecks.roomConnected, '退出房间', false],
      [menuChecks.roomLeft, '加入房间', false],
    ]) {
      assert(state.single && state.noStatus && state.label === label && state.disabled === disabled
        && state.background === (label === '退出房间' ? menuChecks.roomInit : menuChecks.roomLeft).background
        && state.position[2] > 0 && JSON.stringify(state.position) === JSON.stringify(menuChecks.roomInit.position),
        'Unexpected room action or position: ' + JSON.stringify(state));
    }
    assert(
      menuChecks.roomInit?.open && menuChecks.roomInit?.inRoot && menuChecks.roomInit?.noSubmenu
        && menuChecks.roomInit?.rootOpen
        && menuChecks.roomInit?.code === 'yierbubu' && menuChecks.roomInit?.nick === '一二'
        && menuChecks.roomInit?.autoChecked === 'true' && menuChecks.roomInit?.fields === 2
        && menuChecks.roomInit?.legacySettingsButton === false,
      `Room panel initial state mismatch: ${JSON.stringify(menuChecks.roomInit)}`,
    );
    assert(
      menuChecks.roomEditedState?.title === '退出「yierbubu」'
        && menuChecks.roomEditedState?.lastDraft?.args?.room === 'newroom'
        && menuChecks.roomEditedState?.lastDraft?.args?.nickname === '布布',
      `Room draft auto-save mismatch: ${JSON.stringify(menuChecks.roomEditedState)}`,
    );
    assert(
      menuChecks.roomAutoOff?.checked === 'false' && menuChecks.roomAutoOff?.last?.args?.autoJoin === false
        && menuChecks.roomAutoOn?.checked === 'true' && menuChecks.roomAutoOn?.last?.args?.autoJoin === true,
      `Room auto-join toggle mismatch: ${JSON.stringify({ off: menuChecks.roomAutoOff, on: menuChecks.roomAutoOn })}`,
    );
    assert(
      menuChecks.roomJoined?.lastJoin?.args?.room === 'newroom' && menuChecks.roomJoined?.lastJoin?.args?.nickname === '布布'
        && menuChecks.roomJoined?.lastJoin?.args?.autoJoin === true
        && menuChecks.roomJoined?.panelOpen === true && menuChecks.roomJoined?.code === 'newroom'
        && menuChecks.roomJoined?.nick === '布布',
      `Room join mismatch: ${JSON.stringify(menuChecks.roomJoined)}`,
    );
    assert(
      menuChecks.roomConnected?.title === '退出「newroom」' && menuChecks.roomConnected?.autoChecked === 'true',
      `Room connected state mismatch: ${JSON.stringify(menuChecks.roomConnected)}`,
    );
    assert(
      menuChecks.roomLeft?.lastLeave?.cmd === 'leave_companion'
        && menuChecks.roomLeft?.panelOpen === true
        && menuChecks.roomLeft?.code === 'newroom' && menuChecks.roomLeft?.nick === '布布',
      `Room leave mismatch: ${JSON.stringify(menuChecks.roomLeft)}`,
    );
    assert(menuChecks.liveClosedDelta === 0, `Live adjustments (including room join/leave) should not close the menu: ${menuChecks.liveClosedDelta}`);

    assert(menuChecks.zeroInteractHidden && menuChecks.zeroTheme === 'cool' && menuChecks.zeroSwitch === '叫小芽来顶班', `0-action external menu failed: ${JSON.stringify(menuChecks)}`);
    assert(menuChecks.zeroHatHidden && menuChecks.zeroHeadphonesHidden && menuChecks.zeroRoomDisabled,
      `0-action external menu should hide builtin-only submenus: ${JSON.stringify(menuChecks)}`);
    assert(menuChecks.zeroSwitchAfterPrefs === '叫小芽来顶班', 'pet-preferences must not clobber external pack menu label');
    assert(menuChecks.zeroFit.width < menuChecks.builtinFit.width - 100, `0-action menu width should collapse to root-only: ${menuChecks.zeroFit.width} vs ${menuChecks.builtinFit.width}`);
    assert(menuChecks.customInteractVisible && menuChecks.customPanelVisible, 'Custom interact submenu should open');
    assert(
      menuChecks.customItemLabels.join(',') === '抖抖叶子,伸展枝条',
      `Custom menu items mismatch: ${JSON.stringify(menuChecks.customItemLabels)}`,
    );
    assert(
      menuChecks.dispatchedAction?.action?.interactAction?.actionId === 'stretch_leaf'
        && menuChecks.dispatchedAction?.action?.interactAction?.selectionVersion === 7,
      `Custom menu action dispatch mismatch: ${JSON.stringify(menuChecks.dispatchedAction)}`,
    );
    assert(
      menuChecks.reusedPauseLabel === '恢复键鼠响应'
        && menuChecks.reusedFitSeq === 4
        && menuChecks.submenuBeforeRelayout
        && menuChecks.submenuCollapsedOnRelayout
        && menuChecks.reusedDispatchedAction?.action === 'resume',
      `Reused pet-menu without focus check failed: ${JSON.stringify(menuChecks)}`,
    );
    assert(menuChecks.customFit.width >= menuChecks.zeroFit.width && menuChecks.customFit.width < menuChecks.builtinFit.width, 'Custom 2-level menu should stay narrower than the builtin 3-level menu');
    // At 150% the root menu is taller than this 420px test viewport: the real window is resized
    // to scaledFit.height, and until then the root scrolls instead of clipping.
    assert(
      menuChecks.scaledFit.width >= menuChecks.builtinFit.width
        && (menuChecks.rootOverflow <= 1
          || (menuChecks.rootScrollable && menuChecks.rootScrollHeight + 10 <= menuChecks.scaledFit.height + 1)),
      `150% text scaling check failed: ${JSON.stringify(menuChecks)}`,
    );
    results.push('desktop-pet-menu-dynamic-and-scaled');
  });

  await withPage(port, 600, 550, '(' + installPetMock.toString() + ')(null,false,true)', async ({ goto, evalJson }) => {
    await goto(baseUrl + '/index.html');
    await evalJson('return window.runPetChecks()');
  });
  results.push('desktop-collaboration-preferences-and-timing');
  await checkPetHost(port, baseUrl);
  results.push('desktop-main-vector-lifecycle');
  for (const mac of [false, true]) {
    await withPage(port, 600, 550, '(' + installPetMock.toString() + ')(null,' + mac + ')', async ({ goto, evalJson }) => {
      await goto(baseUrl + '/index.html');
      await evalJson('return window.runPetChecks()');
    });
    results.push(mac ? 'desktop-main-macos-exposure' : 'desktop-main-headphone-lifecycle');
  }
  const { checkCompanionUI } = await import('./companion-ui.mjs');
  await checkCompanionUI(withPage, port, baseUrl, menuMockScript);
  results.push('desktop-peer-window-upstream-features', 'desktop-companion-room-writes', 'desktop-companion-room-input');
  return results;
}

async function main() {
  const args = process.argv.slice(2);
  let browserPath = null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--browser' && args[i + 1]) browserPath = args[++i];
  }
  const resolvedBrowser = findBrowserBinary(browserPath);
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yierbubu-ui-dist-'));
  let server;
  let chrome;
  try {
    const windows = process.platform === 'win32';
    const npm = windows ? [path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')] : [];
    execFileSync(windows ? process.execPath : 'npm', [...npm, 'run', 'build', '--', '--outDir', outDir], {
      cwd: REPO_ROOT,
      stdio: 'pipe',
    });
    const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    const scripts = [...html.matchAll(/(?:href|src)="([^"]+\.js)"/g)].map(match => match[1]);
    const bytes = scripts.reduce((total, file) => total + fs.statSync(path.join(outDir, file)).size, 0);
    if (!scripts.length || bytes > 350_000) throw new Error('Unexpected startup JS size ' + bytes);
    console.log('Startup JS including preloads:', bytes, 'bytes');
    const started = await startStaticServer(outDir);
    server = started.server;
    chrome = await launchChrome(resolvedBrowser);
    const results = await runTests(chrome.port, started.baseUrl);
    console.log(`PASS desktop UI (E2/E3): ${results.length} suites passed (${results.join(', ')})`);
  } finally {
    await chrome?.close();
    server?.close();
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
