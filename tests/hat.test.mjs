import test from 'node:test';
import assert from 'node:assert/strict';
import { hangingAngle } from '../src/hat/geometry.ts';

test('帽饰在左右倾斜、缩放和镜像后仍沿屏幕竖直下垂', () => {
  for (const roll of [-0.32, -0.2, 0, 0.2, 0.32]) {
    for (const scale of [-2, 0.7, 1.2]) {
      const a = scale * Math.cos(roll);
      const b = scale * Math.sin(roll);
      const c = -1.5 * Math.sin(roll);
      const d = 1.5 * Math.cos(roll);
      const drop = hangingAngle({ a, c, d });
      const x = -Math.sin(drop), y = Math.cos(drop);
      // 非等比缩放会放大局部所需的角度，超过限幅时保留少量倾斜。
      if (Math.abs(c / a) > Math.tan(0.55)) {
        assert.equal(drop, Math.sign(c / a) * 0.55);
      } else {
        assert.ok(Math.abs(a * x + c * y) < 1e-8);
      }
      assert.ok(b * x + d * y > 0);
    }
  }
});

test('极端倾斜时限制挂饰摆幅，倒立时不翻转', () => {
  assert.equal(hangingAngle({ a: 0.01, c: 1, d: 0.01 }), 0.55);
  assert.equal(hangingAngle({ a: -1, c: 0, d: -1 }), 0);
});
