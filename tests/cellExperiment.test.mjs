import test from 'node:test';
import assert from 'node:assert/strict';
import { notePoint, experimentPose, experimentEnterMs, experimentExitMs, experimentCycleMs } from '../src/actions/cellExperiment/motion.ts';

test('实验台进出场，长时间离开后仍保持实验姿势', () => {
  assert.equal(experimentPose(0).amount, 0);
  for (const elapsed of [experimentEnterMs, 490000, 8 * 3600000]) {
    assert.equal(experimentPose(elapsed).amount, 1);
    assert.equal(experimentPose(elapsed, experimentExitMs).amount, 0);
  }
});

test('观察与记录期间左爪固定，只有看培养皿时离开底座', () => {
  const at = t => experimentPose(experimentEnterMs + t);
  const rest = at(0).left;
  assert.equal(at(3000).focus, 1);
  assert.equal(at(7500).write, 1);
  assert.equal(at(12000).dish, 1);
  assert.ok(at(12000).left.x < rest.x && at(12000).left.y < rest.y);
  let previous = at(0);
  let quiet = 0;
  for (let t = 0; t <= experimentCycleMs + 500; t += 20) {
    const pose = at(t);
    if (!pose.dish) assert.deepEqual(pose.left, rest);
    for (const side of ['left', 'right']) {
      const { x, y } = pose[side];
      assert.ok(Math.hypot(x - previous[side].x, y - previous[side].y) < 2, side + ' 跳变 ' + t);
    }
    quiet = Math.max(pose.focus, pose.write, pose.dish) < 0.1 ? quiet + 20 : 0;
    assert.ok(quiet <= 450, '停顿过长 ' + t);
    previous = pose;
  }
});

test('笔尖沿笔迹移动，换行时抬笔，循环结束后道具回到原位', () => {
  const at = t => experimentPose(experimentEnterMs + t);
  for (const [row, start] of [6100, 8000].entries()) {
    for (let t = start; t <= start + 1350; t += 50) {
      const { pen, right } = at(t);
      const point = notePoint(row, row === 0 ? pen.first : pen.second);
      assert.ok(Math.hypot(pen.x - point.x, pen.y - point.y) < 0.001);
      assert.ok(Math.abs(Math.hypot(right.x - pen.x, right.y - pen.y) - 18) < 0.001);
    }
  }
  assert.ok(at(7725).pen.y < at(7450).pen.y);
  for (const key of ['pen', 'left', 'right']) assert.deepEqual(at(0)[key], at(experimentCycleMs)[key]);
});
