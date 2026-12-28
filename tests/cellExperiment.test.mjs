import test from 'node:test';
import assert from 'node:assert/strict';
import { notePoint, experimentPose, experimentEnterMs, experimentExitMs, experimentCycleMs } from '../src/actions/cellExperiment/motion.ts';

const at = t => experimentPose(experimentEnterMs + t);

test('实验台进出场，长时间离开后仍保持实验姿势', () => {
  assert.equal(experimentPose(0).amount, 0);
  for (const elapsed of [experimentEnterMs, 8 * 3600000 + 5350, 490000]) {
    assert.equal(experimentPose(elapsed).amount, 1);
    const exit = experimentPose(elapsed, experimentExitMs);
    for (const key of ['table', 'bench', 'amount', 'focus', 'write', 'dx', 'dy', 'tilt', 'squash', 'wink', 'blink', 'gazeX', 'gazeY']) assert.equal(Math.abs(exit[key]), 0, key);
  }
});

test('先上台面再伸爪，任意时刻取消都能平滑收回', () => {
  for (let t = 0; t <= experimentEnterMs; t += 50) {
    let previous = experimentPose(t);
    for (let exit = 0; exit <= experimentExitMs; exit += 20) {
      const pose = experimentPose(t, exit);
      assert.ok(pose.table >= pose.bench && pose.bench >= pose.amount);
      assert.ok(pose.keyboard + pose.bench <= 1);
      assert.ok(pose.keyboard >= previous.keyboard);
      for (const layer of ['table', 'bench', 'amount']) {
        const change = previous[layer] - pose[layer];
        assert.ok(change >= 0 && change < 0.1, layer + ' 退场跳变 ' + t);
      }
      previous = pose;
    }
    assert.equal(previous.keyboard, 1);
    assert.equal(previous.table, 0);
  }
});

test('只在观察和记录之间切换，左爪始终扶稳底座，换动作和循环时无跳变', () => {
  const rest = at(0).left;
  let previous = at(0);
  let quiet = 0;
  for (let t = 0; t <= experimentCycleMs + 500; t += 20) {
    const pose = at(t);
    assert.deepEqual(pose.left, rest);
    assert.ok(Math.hypot(pose.right.x - previous.right.x, pose.right.y - previous.right.y) < 2, '右爪跳变 ' + t);
    assert.ok(Math.hypot(pose.dx - previous.dx, pose.dy - previous.dy) < 1, '头部跳变 ' + t);
    assert.ok(Math.abs(pose.tilt) <= 0.04);
    quiet = Math.max(pose.focus, pose.write) < 0.1 ? quiet + 20 : 0;
    assert.ok(quiet <= 450, '停顿过长 ' + t);
    previous = pose;
  }
});

test('每次观察后只写一行，先转移视线再落笔，笔尖沿笔迹移动', () => {
  for (const [row, start] of [0, experimentCycleMs / 2].entries()) {
    const focus = at(start + 1600);
    assert.equal(focus.focus, 1);
    assert.equal(focus.wink, 1);
    assert.equal(focus.write, 0);
    const glance = at(start + 3100);
    assert.ok(glance.gazeY > 0 && glance.write === 0);
    assert.ok(at(start + 3600).pen.y < at(start + 4100).pen.y);
    for (let t = 4100; t <= 6050; t += 50) {
      const { pen } = at(start + t);
      assert.equal(row ? pen.first : pen.second, row);
      const point = notePoint(row, row ? pen.second : pen.first);
      assert.ok(Math.hypot(pen.x - point.x, pen.y - point.y) < 0.001);
    }
    assert.equal(at(start + 6050).pen[row ? 'second' : 'first'], 1);
  }
  // 两轮起落笔时机相同，行内的快慢不同。
  assert.notEqual(at(4950).pen.first, at(experimentCycleMs / 2 + 4950).pen.second);
  for (const key of ['pen', 'left', 'right', 'dx', 'dy', 'tilt', 'squash', 'gazeX', 'gazeY']) assert.deepEqual(at(0)[key], at(experimentCycleMs)[key]);
});

test('角色视角从左往右、从上往下写，视线和右爪跟随笔尖', () => {
  const lines = [0, experimentCycleMs / 2].map(start => {
    const first = at(start + 4100);
    let previous = first;
    const ys = [];
    for (let t = 4100; t <= 6050; t += 10) {
      const pose = at(start + t);
      // 角色和观察者相向，画面横纵坐标均与纸面相反。
      assert.ok(pose.pen.x > 53 && pose.pen.x < 86, '笔尖应落在角色右页');
      assert.ok(pose.pen.x <= previous.pen.x);
      assert.ok(pose.right.x <= previous.right.x);
      ys.push(pose.pen.y);
      previous = pose;
    }
    assert.ok(first.pen.x - previous.pen.x >= 19);
    assert.ok(first.gazeX > previous.gazeX && first.dx > previous.dx);
    return ys;
  });
  assert.ok(Math.min(...lines[0]) > Math.max(...lines[1]));
});

test('观察、转腕和书写时笔杆始终贴在爪侧', () => {
  for (let t = 0; t < experimentCycleMs; t += 20) {
    const { pen, right } = at(t);
    const dx = pen.x - right.x;
    const dy = pen.y - right.y;
    const side = dy * Math.sin(pen.angle) - dx * Math.cos(pen.angle);
    const grip = dx * Math.sin(pen.angle) + dy * Math.cos(pen.angle);
    assert.ok(side >= 4 && side <= 7);
    assert.ok(Math.abs(grip - 17) < 0.001);
  }
});
