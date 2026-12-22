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
function installPetMock(pack) {
  const handlers = {};
  let ready;
  const startup = new Promise(resolve => { ready = resolve; });
  let version = 1;
  const packId = pack?.manifest.id ?? 'builtin.yierbubu';
  const prefs = {
    character: '一二', devicesFacePet: false, keyProjection: !pack, opacity: 100, powerSaving: false,
    accessories: pack ? {
      [packId + ':leaf:hat']: { enabled: true, variant: 'red' },
      [packId + ':bud:hat']: { enabled: true, variant: 'blue' },
    } : { 'builtin:airpodsMax': { enabled: true } },
  };
  const selection = memberId => ({ packId, memberId });
  const emit = (name, payload) => handlers[name]({ payload });
  const confirmations = [];
  const monitors = [];
  const animCalls = [];
  window.__TAURI__ = {
    window: { getCurrentWindow: () => ({ listen: async (key, handler) => { handlers[key] = handler; } }) },
    core: { async invoke(command, args) {
      if (command === 'set_music_monitor') monitors.push(args);
      if (command === 'send_companion_anim') animCalls.push(args);
      if (command === 'get_pet_settings') {
        await startup;
        return { preferences: prefs, sceneTop: 50, musicAvailable: true, inputEnabled: true, characterSelection: selection(pack ? 'leaf' : 'yier'), selectionVersion: version };
      }
      if (command === 'load_character_pack') return pack;
      if (command === 'set_character_selection') {
        if (args.requestSeq !== version) throw new Error('Bad request sequence');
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
      emit('pet-activate-selection', { requestSeq: version, selection: selection(memberId) });
      await settle();
    };
    if (!pack) {
      // Force a daytime phone idle and skip random short actions.
      Date.prototype.getHours = () => 12;
      Math.random = () => 0.9;
      ready();
      await settle();
      const label = () => canvas.getAttribute('aria-label');
      const wearing = member => check(label() === member + '戴着耳机坐在键盘和鼠标前', 'Expected headphones, got ' + label());
      const checkPhoneIdle = (member, headphoneStroke) => {
        emit('pet-input', { kind: 'activity' });
        tick(118000);
        wearing(member);
        music(true);
        tick(1999);
        check(label() === member + '正在听歌', 'Missing rhythm before phone idle');
        const stroke = ctx.stroke;
        const wornFrames = new Set();
        ctx.stroke = function (...args) {
          if (this.strokeStyle === headphoneStroke) wornFrames.add(frames);
          return stroke.apply(this, args);
        };
        const first = frames;
        tick(1);
        check(label().includes('玩手机'), 'Music changed phone idle deadline, got ' + label());
        music(false);
        tick(5000);
        check(label().includes('玩手机'), 'Phone idle stopped early');
        emit('pet-input', { kind: 'activity' });
        tick(700);
        ctx.stroke = stroke;
        check(frames > first && wornFrames.size === frames - first, 'Headphones disappeared during phone idle or exit');
        wearing(member);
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
      // A compatible action can start while putting on headphones. Its timer must survive.
      tick(3100);
      check(label().includes('戴上耳机'), 'Startup did not begin putting on headphones');
      emit('pet-interact', 'tea');
      tick(2000);
      check(label().includes('喝热茶'), 'Compatible action did not start');
      tick(6000);
      wearing('一二');

      const current = () => monitors.at(-1);
      check(current()?.enabled, 'Wearing headphones should start the media monitor');
      const music = (playing, generation = current().generation) => emit('pet-music', [generation, playing]);
      const dancing = () => check(label() === '一二正在听歌', 'Expected music, got ' + label());
      music(true);
      tick(650);
      wearing('一二');
      music(false);
      tick(300);
      wearing('一二');
      music(true);
      tick(900);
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
      check(label().includes('摘下耳机'), 'Switch skipped take-off');
      await switchTo('yier');
      tick(9000);
      wearing('一二');

      // Hold MetaLeft across a character-switch headphone take-off (which blocks input
      // without clearing held keys) and send reset mid-transition.
      emit('pet-input', { kind: 'backgroundKey', code: 'MetaLeft', down: true });
      tick(32);
      await switchTo('bubu');
      tick(300);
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
      tick(9000);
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
        Math.random = () => 0.49; // Pass the shared roll and pick headStack in [8/17, 10/17).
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
      emit('pet-input', { kind: 'backgroundKey', code: 'KeyA', down: true });
      check(document.querySelector('#key-projections').childElementCount > 0, 'Head stack kept keyboard locked');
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
      for (const powerSaving of [false, true, false]) {
        emit('pet-preferences', { ...prefs, powerSaving });
        const start = frames;
        tick(2000);
        check(Math.abs(frames - start - (powerSaving ? 16 : 30)) <= 1, 'Incorrect sleep cadence');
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

// Peer window (?peer=1): remote state frames drive everything. Only the
// desktop IPC, clock and canvas are simulated; observe the real production
// canvas for music sway, headphone model switches and head stack.
function installPeerMock() {
  const calls = [];
  window.__TAURI__ = {
    window: {
      getCurrentWindow: () => ({
        label: 'peer-remote1',
        listen: async () => () => {},
      }),
    },
    core: { async invoke(command) {
      calls.push(command);
      if (command === 'get_pet_settings') {
        return {
          preferences: {
            character: '一二', devicesFacePet: false, keyProjection: false, opacity: 100, powerSaving: false,
            accessories: { 'builtin:airpodsMax': { enabled: false } },
          },
          sceneTop: 50, musicAvailable: true, inputEnabled: true,
        };
      }
      if (command === 'get_companion') return { peers: [] };
      return undefined;
    } },
  };
  /** 两段 peer 测试共用的模拟环境：可控时钟、整屏清除时重置的绘制记录、状态入口。 */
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
      check, tick, settle, notes: 0, matrices: [],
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
      return stroke.apply(this, args);
    };
    return h;
  }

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
    check(!calls.includes('set_music_monitor'), 'Peer window must not toggle the main music monitor');
    check(!calls.includes('set_companion_headphones') && !calls.includes('set_companion_music'),
      'Peer window must not publish local state');

    // Music stops -> sway fades out and the label returns to wearing.
    state({ headphones: { on: true, color: 'bear-pink', model: 'beihaiBear' }, music: false });
    await settle();
    tick(1200);
    wearing();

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

async function checkPeerWindow(port, baseUrl) {
  const init = '(' + installPeerMock.toString() + ')()';
  await withPage(port, 600, 550, init, async ({ goto, evalJson }) => {
    await goto(baseUrl + '/index.html?peer=1');
    await evalJson('return window.runPeerChecks()');
  });
  await withPage(port, 600, 550, init, async ({ goto, evalJson }) => {
    await goto(baseUrl + '/index.html?peer=1');
    await evalJson('return window.runJoinMusicChecks()');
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
      };
    `);
    assert(info.panelHidden && info.panelDisplay === 'none' && !info.importVisible, `Browser settings must hide pack panel: ${JSON.stringify(info)}`);
    assert(
      info.radios.length === 0 && info.appearanceHidden && !info.scaleInput && !info.opacityInput && !info.roomInput,
      `Builtin appearance/size/opacity/room controls should move to the pet menu: ${JSON.stringify(info)}`,
    );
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
          if (cmd === 'request_character_selection') {
            return { status: 'dispatched', requestSeq: 11 };
          }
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
            return false;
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
      if (document.querySelector('#submenu-do [data-interact]')?.dataset.interact !== 'headStack') {
        throw new Error('Head stack should be first in the builtin action submenu');
      }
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
      const roomNote = document.querySelector('#room-note').textContent;
      const roomLeaveHidden = document.querySelector('#room-leave').hidden;

      const resetMenu = async () => {
        window.dispatchEvent(new Event('focus'));
        await new Promise((r) => setTimeout(r, 100));
      };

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
      const roomJoinBtn = document.querySelector('#room-join');
      const roomLeaveBtn = document.querySelector('#room-leave');
      const roomInit = {
        open: !roomPanel.hidden,
        inRoot: roomPanel.closest('#menu-root') !== null,
        noSubmenu: document.querySelector('#room-trigger') === null && document.querySelector('#submenu-room') === null,
        rootOpen: !document.querySelector('#menu-root').hidden,
        note: document.querySelector('#room-note').textContent,
        noteState: document.querySelector('#room-note').dataset.state,
        code: roomCodeInput.value,
        nick: roomNickInput.value,
        autoChecked: roomAutoBtn.getAttribute('aria-checked'),
        joinHidden: roomJoinBtn.hidden,
        leaveHidden: roomLeaveBtn.hidden,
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
        note: document.querySelector('#room-note').textContent,
        joinLabel: roomJoinBtn.textContent,
        joinHidden: roomJoinBtn.hidden,
        leaveHidden: roomLeaveBtn.hidden,
        lastDraft: window.__menuMock.roomInvokes.filter((i) => i.cmd === 'save_companion_draft').at(-1),
      };
      setRoomInput(roomCodeInput, '   ');
      await new Promise((r) => setTimeout(r, 30));
      const roomEmptyDisabled = roomJoinBtn.disabled;
      setRoomInput(roomCodeInput, 'newroom');
      await new Promise((r) => setTimeout(r, 30));
      roomAutoBtn.click();
      await new Promise((r) => setTimeout(r, 40));
      const roomAutoOff = {
        checked: roomAutoBtn.getAttribute('aria-checked'),
        last: window.__menuMock.roomInvokes.filter((i) => i.cmd === 'set_companion_auto_join').at(-1),
      };
      roomAutoBtn.click();
      await new Promise((r) => setTimeout(r, 40));
      const roomAutoOn = {
        checked: roomAutoBtn.getAttribute('aria-checked'),
        last: window.__menuMock.roomInvokes.filter((i) => i.cmd === 'set_companion_auto_join').at(-1),
      };
      roomJoinBtn.click();
      await new Promise((r) => setTimeout(r, 100));
      const roomJoined = {
        lastJoin: window.__menuMock.roomInvokes.filter((i) => i.cmd === 'join_companion').at(-1),
        note: document.querySelector('#room-note').textContent,
        noteState: document.querySelector('#room-note').dataset.state,
        joinHidden: roomJoinBtn.hidden,
        leaveHidden: roomLeaveBtn.hidden,
        panelOpen: !roomPanel.hidden,
        code: roomCodeInput.value,
        nick: roomNickInput.value,
      };
      window.__menuMock.state.room.connected = true;
      window.__menuMock.emit('pet-menu-opened', null);
      await new Promise((r) => setTimeout(r, 90));
      const roomConnected = {
        note: document.querySelector('#room-note').textContent,
        noteState: document.querySelector('#room-note').dataset.state,
        autoChecked: roomAutoBtn.getAttribute('aria-checked'),
      };
      roomLeaveBtn.click();
      await new Promise((r) => setTimeout(r, 100));
      const roomLeft = {
        lastLeave: window.__menuMock.roomInvokes.filter((i) => i.cmd === 'leave_companion').at(-1),
        note: document.querySelector('#room-note').textContent,
        joinLabel: roomJoinBtn.textContent,
        joinHidden: roomJoinBtn.hidden,
        joinDisabled: roomJoinBtn.disabled,
        leaveHidden: roomLeaveBtn.hidden,
        panelOpen: !roomPanel.hidden,
        code: roomCodeInput.value,
        nick: roomNickInput.value,
      };
      await resetMenu();
      const liveClosedDelta = window.__menuMock.closedActions.length - closedBeforeLive;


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
      const zeroInteractHidden = document.querySelector('#interact-trigger').hidden;
      const zeroHatHidden = document.querySelector('#hat-trigger').hidden;
      const zeroHeadphonesHidden = document.querySelector('#headphones-trigger').hidden;
      const zeroLegacySwitchesAbsent = document.querySelector('#root-hat-toggle') === null
        && document.querySelector('#root-headphones-toggle') === null;
      const zeroRoomNote = document.querySelector('#room-note').textContent;
      const zeroRoomLeaveHidden = document.querySelector('#room-leave').hidden;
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

      // Simulate 150% Windows text scaling on 3-level builtin menu and confirm layout grows & has no clipping
      document.documentElement.style.fontSize = '24px';
      window.__menuMock.state = {
        paused: false,
        character: '布布',
        isBuiltin: true,
        theme: 'cool',
        switchLabel: '叫一二来顶班',
        selectionVersion: 8,
        menuActions: [],
        hat: 'none',
        headphones: { enabled: true, model: 'airpodsMax', color: 'purple' },
        scale: 100,
        opacity: 100,
        room: { room: 'yierbubu', nickname: '一二', autoJoin: true, joined: true, connected: true },
        expandLeft: false,
        layoutSeq: 4,
      };
      window.__menuMock.emit('pet-character-selection', {
        selection: { packId: 'builtin.yierbubu', memberId: 'bubu' },
        version: 8,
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
        roomNote,
        roomLeaveHidden,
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
        roomEmptyDisabled,
        roomAutoOff,
        roomAutoOn,
        roomJoined,
        roomConnected,
        roomLeft,
        zeroInteractHidden,
        zeroHatHidden,
        zeroHeadphonesHidden,
        zeroRoomNote,
        zeroRoomLeaveHidden,
        zeroTheme,
        zeroSwitch,
        zeroSwitchAfterPrefs,
        zeroFit,
        customInteractVisible,
        customFit,
        customPanelVisible,
        customItemLabels: customItems.map((b) => b.textContent),
        dispatchedAction,
        scaledFit,
        rootOverflow: root.scrollHeight - Math.ceil(rootRect.height),
        rootScrollHeight: root.scrollHeight,
        rootScrollable: rootStyle.overflowY === 'auto' || rootStyle.overflowY === 'scroll',
      };
    `);

    assert(menuChecks.builtinInteractVisible && menuChecks.builtinTheme === 'warm', `Builtin menu check failed: ${JSON.stringify(menuChecks)}`);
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
    assert(menuChecks.roomNote === '已加入「yierbubu」' && menuChecks.roomLeaveHidden === false,
      `Room menu state mismatch: ${JSON.stringify(menuChecks)}`);
    assert(menuChecks.zeroLegacySwitchesAbsent === true, 'Legacy standalone root switches should be gone');
    assert(menuChecks.scaleSliderApply?.scale === 80 && menuChecks.scaleAfterSlider?.number === '80' && menuChecks.scaleAfterSlider?.open,
      `Scale slider apply mismatch: ${JSON.stringify({ a: menuChecks.scaleSliderApply, s: menuChecks.scaleAfterSlider })}`);
    assert(menuChecks.scaleNumberApply?.scale === 120 && menuChecks.scaleAfterNumber?.slider === '120',
      `Scale number apply mismatch: ${JSON.stringify({ a: menuChecks.scaleNumberApply, s: menuChecks.scaleAfterNumber })}`);
    assert(menuChecks.scaleClampApply?.scale === 150 && menuChecks.scaleAfterClamp?.slider === '150' && menuChecks.scaleAfterClamp?.number === '150',
      `Scale clamp mismatch: ${JSON.stringify({ a: menuChecks.scaleClampApply, s: menuChecks.scaleAfterClamp })}`);
    assert(menuChecks.opacityApply?.opacity === 30 && menuChecks.opacityAfterSlider?.number === '30' && menuChecks.opacityAfterSlider?.open,
      `Opacity slider apply mismatch: ${JSON.stringify({ a: menuChecks.opacityApply, s: menuChecks.opacityAfterSlider })}`);
    assert(
      menuChecks.roomInit?.open && menuChecks.roomInit?.inRoot && menuChecks.roomInit?.noSubmenu
        && menuChecks.roomInit?.rootOpen && menuChecks.roomInit?.note === '已加入「yierbubu」' && menuChecks.roomInit?.noteState === 'joined'
        && menuChecks.roomInit?.code === 'yierbubu' && menuChecks.roomInit?.nick === '一二'
        && menuChecks.roomInit?.autoChecked === 'true' && menuChecks.roomInit?.joinHidden === true
        && menuChecks.roomInit?.leaveHidden === false && menuChecks.roomInit?.fields === 2
        && menuChecks.roomInit?.legacySettingsButton === false,
      `Room panel initial state mismatch: ${JSON.stringify(menuChecks.roomInit)}`,
    );
    assert(
      menuChecks.roomEditedState?.note === '已加入「yierbubu」'
        && menuChecks.roomEditedState?.joinLabel === '重新加入' && menuChecks.roomEditedState?.joinHidden === false
        && menuChecks.roomEditedState?.leaveHidden === false
        && menuChecks.roomEditedState?.lastDraft?.args?.room === 'newroom'
        && menuChecks.roomEditedState?.lastDraft?.args?.nickname === '布布',
      `Room draft auto-save mismatch: ${JSON.stringify(menuChecks.roomEditedState)}`,
    );
    assert(menuChecks.roomEmptyDisabled === true, 'Join button should disable when the room code is empty');
    assert(
      menuChecks.roomAutoOff?.checked === 'false' && menuChecks.roomAutoOff?.last?.args?.autoJoin === false
        && menuChecks.roomAutoOn?.checked === 'true' && menuChecks.roomAutoOn?.last?.args?.autoJoin === true,
      `Room auto-join toggle mismatch: ${JSON.stringify({ off: menuChecks.roomAutoOff, on: menuChecks.roomAutoOn })}`,
    );
    assert(
      menuChecks.roomJoined?.lastJoin?.args?.room === 'newroom' && menuChecks.roomJoined?.lastJoin?.args?.nickname === '布布'
        && menuChecks.roomJoined?.lastJoin?.args?.autoJoin === true
        && menuChecks.roomJoined?.note === '正在加入「newroom」…' && menuChecks.roomJoined?.noteState === 'joining'
        && menuChecks.roomJoined?.joinHidden === true && menuChecks.roomJoined?.leaveHidden === false
        && menuChecks.roomJoined?.panelOpen === true && menuChecks.roomJoined?.code === 'newroom'
        && menuChecks.roomJoined?.nick === '布布',
      `Room join mismatch: ${JSON.stringify(menuChecks.roomJoined)}`,
    );
    assert(
      menuChecks.roomConnected?.note === '已加入「newroom」' && menuChecks.roomConnected?.noteState === 'joined'
        && menuChecks.roomConnected?.autoChecked === 'true',
      `Room connected state mismatch: ${JSON.stringify(menuChecks.roomConnected)}`,
    );
    assert(
      menuChecks.roomLeft?.lastLeave?.cmd === 'leave_companion'
        && menuChecks.roomLeft?.note === '在线，未加入房间' && menuChecks.roomLeft?.joinLabel === '加入房间'
        && menuChecks.roomLeft?.joinHidden === false && menuChecks.roomLeft?.joinDisabled === false
        && menuChecks.roomLeft?.leaveHidden === true && menuChecks.roomLeft?.panelOpen === true
        && menuChecks.roomLeft?.code === 'newroom' && menuChecks.roomLeft?.nick === '布布',
      `Room leave mismatch: ${JSON.stringify(menuChecks.roomLeft)}`,
    );
    assert(menuChecks.liveClosedDelta === 0, `Live adjustments (including room join/leave) should not close the menu: ${menuChecks.liveClosedDelta}`);

    assert(menuChecks.zeroInteractHidden && menuChecks.zeroTheme === 'cool' && menuChecks.zeroSwitch === '叫小芽来顶班', `0-action external menu failed: ${JSON.stringify(menuChecks)}`);
    assert(menuChecks.zeroHatHidden && menuChecks.zeroHeadphonesHidden && menuChecks.zeroRoomNote === '中继未启动' && menuChecks.zeroRoomLeaveHidden,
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

  await checkPetHost(port, baseUrl);
  results.push('desktop-main-vector-lifecycle');
  await withPage(port, 600, 550, '(' + installPetMock.toString() + ')(null)', async ({ goto, evalJson }) => {
    await goto(baseUrl + '/index.html');
    await evalJson('return window.runPetChecks()');
  });
  results.push('desktop-main-headphone-lifecycle');
  await checkPeerWindow(port, baseUrl);
  results.push('desktop-peer-window-upstream-features');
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
