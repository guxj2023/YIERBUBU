// 只依赖已播放时长，重连时可直接取姿势，不需要重放之前的循环。
export const experimentEnterMs = 2200;
export const experimentExitMs = 1600;
export const experimentCycleMs = 15000;
const ease = (n: number) => {
  const t = Math.min(1, Math.max(0, n));
  return t * t * (3 - 2 * t);
};

// 笔尖与纸上笔迹共用同一条曲线。
export function notePoint(row: number, progress: number) {
  return { x: 100 + 19 * progress, y: 173 + 7 * row + Math.sin(progress * 22) };
}

export function experimentPose(elapsed: number, exit = 0) {
  const t = Math.max(0, elapsed - experimentEnterMs) % experimentCycleMs;
  const amount = ease((elapsed - 550) / 1450) * (1 - ease(exit / experimentExitMs));
  const phase = (start: number, end: number, ramp = 750) =>
    ease((t - start) / ramp) * ease((end - t) / ramp) * amount;

  // 抬头时就开始拿笔，记录收尾时另一只爪子接着举起培养皿。
  const focus = phase(0, 5900, 950);
  const write = phase(5350, 10200);
  const dish = phase(9650, experimentCycleMs, 1100);
  const breath = Math.sin(elapsed / 740);
  // 每行写完先抬笔，再回到下一行的起点。
  const first = ease((t - 6100) / 1350);
  const next = ease((t - 7450) / 550);
  const second = ease((t - 8000) / 1350);
  const point = notePoint(next, first - next + second);
  const lift = 4 * next * (1 - next);
  const angle = 1.45 - 0.87 * write;
  const tipX = 98 + write * (point.x - 98);
  const tipY = 178 + write * (point.y - 178 - 6 * lift);
  const ink = 1 - ease((t - 13000) / 2000);
  return {
    elapsed, amount, focus, write, dish,
    dx: 11 * focus - 2 * dish - 3 * write,
    dy: 2 * focus + 2 * write + amount * (breath - 5),
    blink: amount * Math.max(0, 1 - Math.abs(elapsed % 4200 - 3000) / 180),
    // 左爪一直扶着底座，只有取培养皿时才离开。右爪的笔尖与爪心共用轨迹。
    left: { x: 161 - 25 * dish, y: 174 - 11 * dish },
    pen: { x: tipX, y: tipY, angle, first, second, ink },
    right: {
      x: tipX - 18 * Math.sin(angle),
      y: tipY - 18 * Math.cos(angle),
    },
  };
}
export type ExperimentPose = ReturnType<typeof experimentPose>;
