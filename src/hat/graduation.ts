import {
  ink, Pt, PathCmd, fmt, ptStr, cmdsPath, yawClosed, HatCamera, HAT_CAMERA, planPoint, planRect, planPlate, cachedGeo,
  type HatDef,
} from './geometry';

/* ───────── 学士帽 ───────── */

/**
 * 帽板：一块 6.5 raw 厚的方板（顶面深灰蓝、露出的断面深色）。
 * 顶面与断面的轮廓都由 planPlate 从同一块俯视方板投影出来。
 */
const GRAD_RIM = 6.5;
/**
 * 学士帽板是**方形板斜戴**（俯视是转 45° 的正方形：一个角朝前，不是 2:1 长方形）。
 * 和别的帽子共用同一台相机（偏航 12°、rise .1977、无 roll），只改 aspect=1 + 平面内 spin=45°：
 * 纯刚体绕竖直轴转动——s=0 是左右对称菱形，转头时前角左右摆、两侧角一升一降（近侧低）。
 */
const GRAD_CAMERA: HatCamera = { ...HAT_CAMERA, aspect: 1, spin: Math.PI / 4 };
const GRAD_PLATE = { cx: 120, cy: 24.675, w: 39 };
/** 帽箍：贴着头顶的半球帽圈，上端藏在板下。 */
const GRAD_BASE_L: PathCmd[] = [
  ['M', 95, 30], ['L', 145, 30], ['L', 144, 39.5],
  ['C', 143.5, 45.5, 137, 48.6, 120, 48.6],
  ['C', 103, 48.6, 96.5, 45.5, 96, 39.5],
  ['Z'],
];
/**
 * 帽钮在板心；流苏是「挂在板上的一个固定点」：
 *   · 板面段从钮到右前缘的挂点，控制点在俯视平面里随板一起做刚体偏航（先按 s=-1 原画反解出平面坐标）；
 *   · 挂点 E(s) 取方板右前边（fr→br）的 88.6% 处，s=-1 正好落在原画的 (166.5, 27.9)；
 *   · 越板边后的绳与穗只受重力：x 跟 E(s).x 竖直垂下，整串随 E(s).y 升降，不再左右镜像扫过板面。
 */
const GRAD_BUTTON = { x: 120, y: 24.2 };
/** 板面段控制点 + 挂点前最后一点（平面 X,Z；s=-1 投影回原画 (136,27.8)(150,27.6)(158,25.2)）。 */
const GRAD_CORD_TOP_PLAN: readonly Pt[] = [
  [21.9709, -4.8097], [28.7474, -17.1021], [22.9234, -30.4232],
];
const GRAD_ATTACH_U = 0.8861281664;
/** 挂点在俯视平面里的固定坐标（方板右前边 fr→br 的 88.6%）。 */
const GRAD_ATTACH_PLAN: Pt = [GRAD_PLATE.w, GRAD_PLATE.w * (1 - 2 * GRAD_ATTACH_U)];
const GRAD_ATTACH_REST = planPoint(
  GRAD_CAMERA, -1, GRAD_PLATE.cx, GRAD_PLATE.cy, GRAD_ATTACH_PLAN[0], GRAD_ATTACH_PLAN[1],
);
const GRAD_KNOT_L: Pt = [166.5, 54];
/** 挂点到结心的竖直垂长（原画 54 - 27.9）。 */
const GRAD_HANG_LEN = GRAD_KNOT_L[1] - GRAD_ATTACH_REST[1];
const GRAD_FRINGE_L: PathCmd[] = [
  ['M', 163.6, 56.4], ['L', 164.4, 66.6], ['Q', 166.5, 69.2, 168.6, 66.6], ['L', 169.4, 56.4], ['Z'],
];
const GRAD_THREADS_L: [Pt, Pt][] = [
  [[165.2, 59], [165.6, 66.5]], [[167.6, 59], [167.5, 66.5]],
];

interface GradGeo {
  base: Path2D;
  boardShape: Path2D;
  boardTop: Path2D;
  shadeX: number;
  cord: Path2D;
  knot: [number, number];
  fringe: Path2D;
  threads: [number, number, number, number][];
}

function buildGraduation(s: number): GradGeo {
  const q = planRect(s, GRAD_PLATE.cx, GRAD_PLATE.cy, GRAD_PLATE.w, GRAD_CAMERA);
  const plate = planPlate(q, GRAD_RIM);
  // 挂点固定在方板俯视平面坐标里，和板面段一起走同一台相机：s=-1 是原画 (166.5,27.9)。
  const [ex, ey] = planPoint(
    GRAD_CAMERA, s, GRAD_PLATE.cx, GRAD_PLATE.cy, GRAD_ATTACH_PLAN[0], GRAD_ATTACH_PLAN[1],
  );
  const knotY = ey + GRAD_HANG_LEN;
  const dx = ex - GRAD_ATTACH_REST[0];
  const dy = knotY - GRAD_KNOT_L[1];
  const shift = (cmds: readonly PathCmd[]): PathCmd[] => cmds.map(([cmd, ...c]) => {
    const out: PathCmd = [cmd];
    for (let i = 0; i < c.length; i += 2) out.push(c[i] + dx, c[i + 1] + dy);
    return out;
  });
  const threads: [number, number, number, number][] = GRAD_THREADS_L.map(([a, b]) => [
    a[0] + dx, a[1] + dy, b[0] + dx, b[1] + dy,
  ]);
  const [c1, c2, p] = GRAD_CORD_TOP_PLAN.map(([X, Z]) =>
    planPoint(GRAD_CAMERA, s, GRAD_PLATE.cx, GRAD_PLATE.cy, X, Z));
  // 板面段（钮→挂点前）随板刚体偏航；越边后（挂点附近→结）竖直垂下，长度固定。
  const cord = new Path2D(
    `M ${GRAD_BUTTON.x} ${GRAD_BUTTON.y} C ${ptStr(c1)} ${ptStr(c2)} ${ptStr(p)}` +
    ` C ${fmt(ex - 2.5)} ${fmt(ey + 0.6)} ${fmt(ex)} ${fmt(ey + 10.1)} ${fmt(ex)} ${fmt(knotY - 2)}`,
  );
  return {
    base: yawClosed(s, GRAD_BASE_L),
    boardShape: plate.body,
    boardTop: plate.top,
    // 帽箍的背光暗面（宽 30）：朝左 3/4 压右侧，正面居中（105..135），朝右 3/4 压左侧。
    shadeX: 105 - 28 * s,
    cord,
    knot: [ex, knotY],
    fringe: cmdsPath(shift(GRAD_FRINGE_L)),
    threads,
  };
}

export const graduationHat: HatDef = {
  bounds: { top: 13, bottom: 70 },
  draw(ctx: CanvasRenderingContext2D, s: number): void {
    const geo = cachedGeo('graduation', s, buildGraduation);
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3.0;
    // 帽箍（先画，板压在上头）：背光侧暗一档。
    ctx.fillStyle = '#30303b';
    ctx.fill(geo.base);
    ctx.save();
    ctx.clip(geo.base);
    ctx.fillStyle = '#25252e';
    ctx.fillRect(geo.shadeX, 0, 30, 64);
    ctx.restore();
    ctx.stroke(geo.base);
    // 帽板：先铺深色板厚轮廓，再把顶面盖上去。
    ctx.fillStyle = '#25252e';
    ctx.fill(geo.boardShape);
    ctx.fillStyle = '#3b3b48';
    ctx.fill(geo.boardTop);
    ctx.stroke(geo.boardShape);
    // 帽钮 + 流苏：绳从钮搭到板缘再垂下，末端打结、垂穗。
    ctx.fillStyle = '#4a4a58';
    ctx.beginPath();
    ctx.arc(GRAD_BUTTON.x, GRAD_BUTTON.y, 2.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.lineCap = 'round';
    ctx.strokeStyle = ink;
    ctx.lineWidth = 4.6;
    ctx.stroke(geo.cord);
    ctx.strokeStyle = '#e8b64c';
    ctx.lineWidth = 2.2;
    ctx.stroke(geo.cord);
    ctx.lineCap = 'butt';
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2.4;
    ctx.fillStyle = '#e8b64c';
    ctx.fill(geo.fringe);
    ctx.stroke(geo.fringe);
    ctx.beginPath();
    for (const [ax, ay, bx, by] of geo.threads) {
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
    }
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(geo.knot[0], geo.knot[1], 3.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  },
};
