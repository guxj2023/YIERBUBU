// 只依赖已播放时长，重连时可直接取姿势，不需要重放之前的循环。
export const experimentEnterMs = 2200;
export const experimentExitMs = 1600;
const rowMs = 7500;
export const experimentCycleMs = 2 * rowMs;
const ease = (n: number) => {
  const t = Math.min(1, Math.max(0, n));
  return t * t * (3 - 2 * t);
};

// 角色面向屏幕外，纸面坐标转 180°。笔尖和笔迹都从画面右下起笔。
export function notePoint(row: number, progress: number) {
  const stroke = progress * Math.PI * (row ? 9 : 8);
  return {
    x: 82 - 20 * progress + 0.42 * Math.sin(stroke),
    y: 183 - 7 * row - 1.15 * Math.sin(stroke) - 0.45 * Math.sin(1.5 * stroke),
  };
}

export function experimentPose(elapsed: number, exit = 0) {
  const cycle = Math.max(0, elapsed - experimentEnterMs) % experimentCycleMs;
  const row = cycle < rowMs ? 0 : 1;
  const t = cycle % rowMs;
  // 台面先遮住键盘，镜架和本子就位后再伸爪。中途取消从当前进度收回。
  const stage = ease(elapsed / 1950) * (1 - ease(exit / experimentExitMs));
  const table = ease(stage / 0.44);
  const keyboard = 1 - ease((stage - 0.24) / 0.2);
  const bench = ease((stage - 0.4) / 0.31);
  const amount = ease((stage - 0.49) / 0.51);
  const phase = (start: number, full: number, release: number, end: number) =>
    ease((t - start) / (full - start)) * ease((end - t) / (end - release));

  // 眼睛先换目标，再抬头离开目镜，最后才转腕落笔。写完反过来收笔。
  const focus = phase(0, 820, 2820, 3820);
  const look = phase(0, 460, 2590, 3120);
  const read = phase(2620, 3420, 6060, 6830);
  const bend = phase(3000, 3960, 6320, 7170);
  const write = phase(3160, 4050, 6200, rowMs);
  const breath = Math.sin(t * 4 * Math.PI / rowMs);
  const rise = phase(2680, 3210, 3280, 3900) + phase(6260, 6820, 6880, rowMs);

  // 两组笔画之间稍顿。视线先行，头只跟随大方向，不跟着每一笔抖。
  const progress = row
    ? 0.62 * ease((t - 4100) / 1030) + 0.38 * ease((t - 5250) / 780)
    : 0.42 * ease((t - 4100) / 780) + 0.58 * ease((t - 5000) / 1030);
  const follow = ease((t - 4270) / 1900);
  const point = notePoint(row, progress);
  const lift = 4 * write * (1 - write);
  const ready = phase(2340, 2970, 3090, 3690);
  const angle = 0.90 - 0.14 * ready - write * (0.47 + 0.17 * progress - 0.020 * Math.sin(progress * Math.PI * 4));
  const tipX = 91 + write * (point.x - 91) + 2 * lift + 2 * ready;
  const tipY = 179 + write * (point.y - 179) - 7 * lift - 2 * ready - 9 * (1 - amount);
  return {
    elapsed, keyboard, table, bench, benchY: 10 * (1 - bench), amount,
    focus: amount * focus, write: amount * write,
    dx: amount * (12 * focus - (5 + 4 * follow) * bend),
    dy: amount * (-5 + 1.4 * breath + 1.5 * focus + 3.5 * bend - 2 * rise),
    tilt: amount * (0.033 * focus - (0.017 + 0.022 * follow) * bend),
    squash: amount * (0.012 * focus + 0.016 * bend - 0.009 * rise + 0.004 * breath),
    gazeX: amount * (3 * look + read * (-2 - 5 * ease((t - 3870) / 1910))),
    gazeY: amount * ((8 - row) * read - look),
    wink: amount * phase(390, 680, 3070, 3250),
    blink: amount * (phase(2940, 3070, 3110, 3250) + phase(6370, 6500, 6540, 6680)),
    left: { x: 161, y: 174 },
    pen: {
      x: tipX, y: tipY, angle,
      first: row ? 1 : progress, second: row ? progress : 0,
      ink: 1 - ease((cycle - 13800) / 1200),
    },
    // 在笔尖坐标系里，爪心位于笔杆右侧，随转腕一起旋转。
    right: {
      x: tipX - 17 * Math.sin(angle) + 5 * Math.cos(angle),
      y: tipY - 17 * Math.cos(angle) - 5 * Math.sin(angle),
    },
  };
}
export type ExperimentPose = ReturnType<typeof experimentPose>;
