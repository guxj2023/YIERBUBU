import test from 'node:test';
import assert from 'node:assert/strict';
import { createMenuSliders } from '../src/companion/menuSliders.ts';

test('拖动时保留每项最后一个值，等待前一个窗口操作结束', async t => {
  const inputs = new Map();
  const previous = globalThis.document;
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  globalThis.document = {
    querySelector(selector) {
      const el = Object.assign(new EventTarget(), {
        min: '10', max: '150', value: '', style: { setProperty() {} },
      });
      inputs.set(selector, el);
      return el;
    },
  };
  const state = {scale: 80, opacity: 100};
  const sent = [];
  let resume;
  const blocked = new Promise(resolve => { resume = resolve; });
  const render = createMenuSliders(() => state, async action => {
    sent.push(action);
    if (sent.length === 1) await blocked;
  });
  render(state);
  const change = (id, value) => {
    const el = inputs.get(id);
    el.value = String(value);
    el.dispatchEvent(new Event('input'));
  };
  change('#scale-slider', 90);
  change('#opacity-number', 55);
  change('#scale-slider', 95);
  change('#opacity-number', 60);
  change('#scale-slider', 105);
  assert.deepEqual(sent, [{scale: 90}]);
  assert.deepEqual(state, {scale: 105, opacity: 60});
  assert.equal(inputs.get('#scale-number').value, '105');
  resume();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [{scale: 90}, {opacity: 60}, {scale: 105}]);
});
