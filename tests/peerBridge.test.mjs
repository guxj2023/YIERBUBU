import test from 'node:test';
import assert from 'node:assert/strict';
import { createPeerBridge } from '../src/companion/peerBridge.ts';

function scene(events) {
  return {
    state: frame => events.push(frame.name),
    anim: frame => events.push(frame.kind),
    idle: elapsed => events.push(elapsed),
    prefs: prefs => events.push(prefs.name),
    touch: (...args) => events.push(args),
    menu: kind => events.push(kind),
    recordActivity() {},
    canPress: () => true,
    press: (...args) => events.push(args),
    release: source => events.push(source),
    moveMouse: (...args) => events.push(args),
    setMouseButton: (...args) => events.push(args),
    scrollWheel: () => events.push('wheel'),
  };
}

test('peer events wait for the scene and drain once in arrival order', () => {
  const events = [];
  const { api, ready } = createPeerBridge();
  api.onPrefs({ name: 'prefs' });
  api.onState({ name: 'state' });
  api.onAnim({ kind: 'entrance' });
  api.onIdle({ elapsedMs: 0 });
  assert.deepEqual(events, []);
  ready(scene(events));
  api.playTouchFromMenu('headStack');
  api.onTouch({ target: 'other', kind: 'rub', on: true });
  api.onTouch({ target: 'self', kind: 'rub', x: 2, y: 3, on: true });
  assert.deepEqual(events, ['prefs', 'state', 'entrance', 0, 'headStack', ['head', 2, 3, true]]);
});

test('manual actions suppress presses but always release held keys and buttons', () => {
  const events = [];
  const { api, ready } = createPeerBridge();
  const target = scene(events);
  ready(target);
  const send = op => api.onOp({op});
  ['按 KeyA', '按下左键', '移动鼠标 +4,-2', '滚轮'].forEach(send);
  target.canPress = () => false;
  ['按 KeyB', '按下右键', '滚轮', '松开 KeyA', '松开左键'].forEach(send);
  assert.deepEqual(events, [['peer:按 KeyA', 'KeyA'], ['left', true], [4, -2], 'wheel', 'peer:按 KeyA', ['left', false]]);
});
