import {
  ink, PathCmd, yawClosed, cachedGeo,
  type HatDef,
} from './geometry';

/* ───────── 魔法帽（wizard） ───────── */

/** 五角星（外接圆半径 outer、内圆 inner，默认尖朝上）。 */
function starPath(cx: number, cy: number, outer: number, inner: number, rot = -Math.PI / 2): Path2D {
  const p = new Path2D();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = rot + (i * Math.PI) / 5;
    const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
    if (i === 0) p.moveTo(x, y); else p.lineTo(x, y);
  }
  p.closePath();
  return p;
}

/**
 * 魔法帽：深紫尖顶毡帽 + 宽帽檐，帽带上一枚金扣，锥面印金色月牙和两颗星。
 * 锥顶在 s=-1 往右后倒（原画 3/4 朝左），s=0 居中直立，s=+1 镜像；
 * 星月贴花沿锥轴移动（不是独立镜像），跟着帽身一起偏。
 */
const WIZ_BRIM_L: PathCmd[] = [
  ['M', 72, 44],
  ['C', 72, 51, 93, 57, 120, 57],
  ['C', 146, 57, 168, 51, 169, 43],
  ['C', 170, 36, 148, 31, 121, 31],
  ['C', 95, 31, 73, 36, 72, 44],
  ['Z'],
];
/**
 * 锥身左右各三段（顶点数/段数与镜像成对：左底→左腰→尖→右腰→右底→左底）。
 * 段数不对称的话，yawClosed 的逐段配对会把「尖」配到对侧腰上，正面 s=0 就被压扁成菱形。
 */
const WIZ_CONE_L: PathCmd[] = [
  ['M', 93, 44],
  ['C', 95, 28, 102, 23, 109, 14],
  ['C', 114, 7, 115, 0, 126, -3],
  ['C', 133, -5, 141, -4, 146, -2],
  ['C', 150, 0, 141, 3, 139, 6],
  ['C', 136, 11, 140, 15, 143, 21],
  ['C', 147, 27, 149, 35, 148, 44],
  ['C', 139, 47, 102, 48, 93, 44],
  ['Z'],
];
const WIZ_CONE_FRONT: PathCmd[] = [
  ['M', 93, 44],
  ['C', 94, 33, 98, 24, 103, 16],
  ['C', 106, 11, 111, 5, 115, 1],
  ['C', 117, -1, 118, -2, 120, -2],
  ['C', 122, -2, 123, -1, 125, 1],
  ['C', 129, 5, 134, 11, 137, 16],
  ['C', 142, 24, 146, 33, 147, 44],
  ['C', 138, 47, 102, 47, 93, 44],
  ['Z'],
];
const WIZ_BAND_L: PathCmd[] = [
  ['M', 94, 40],
  ['C', 104, 46, 138, 46, 148, 38],
  ['L', 149, 32],
  ['C', 137, 39, 105, 39, 94, 35],
  ['Z'],
];

/** 锥轴在高度 y 处的 x（s=-1 图案偏右，s=0 居中，s=+1 镜像）。 */
function wizardAxisX(y: number, s: number): number {
  const t = Math.max(0, Math.min(1, (44 - y) / 47));
  return 120 - 13 * s * t;
}

interface WizardGeo {
  brim: Path2D;
  cone: Path2D;
  band: Path2D;
  moon: Path2D;
  stars: Path2D;
  buckle: [number, number];
  highlightX: number;
  highlightY: number;
  highlightRot: number;
}

function buildWizard(s: number): WizardGeo {
  const mx = wizardAxisX(23, s) - 2;
  const moon = new Path2D();
  moon.arc(mx, 23, 7.1, -Math.PI / 2, 0.15, true);
  moon.quadraticCurveTo(mx - 2, 26, mx, 15.9);
  moon.closePath();
  const stars = new Path2D();
  stars.addPath(starPath(mx + 9.5, 20, 3.4, 1.7, -0.25));
  stars.addPath(starPath(mx - 10.5, 29, 2.6, 1.2));

  return {
    brim: yawClosed(s, WIZ_BRIM_L),
    cone: yawClosed(s, WIZ_CONE_L, WIZ_CONE_FRONT),
    band: yawClosed(s, WIZ_BAND_L),
    moon,
    stars,
    buckle: [wizardAxisX(37, s), 39.6],
    highlightX: 108 - 4 * s,
    highlightY: 22,
    highlightRot: 0.43 - 0.12 * s,
  };
}

export const wizardHat: HatDef = {
  bounds: { top: -6, bottom: 58 },
  draw(ctx: CanvasRenderingContext2D, s: number): void {
    const geo = cachedGeo('wizard', s, buildWizard);
    ctx.lineJoin = 'round';
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3.0;
    // 帽檐：宽毡檐，深紫。
    ctx.fillStyle = '#4f427d';
    ctx.fill(geo.brim);
    ctx.stroke(geo.brim);
    // 帽锥：左前受光，再描边。
    ctx.fillStyle = '#68549f';
    ctx.fill(geo.cone);
    ctx.save();
    ctx.clip(geo.cone);
    ctx.fillStyle = '#8871c2';
    ctx.beginPath();
    ctx.ellipse(geo.highlightX, geo.highlightY, 2.0, 7, geo.highlightRot, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.stroke(geo.cone);
    // 帽带
    ctx.fillStyle = '#332a54';
    ctx.fill(geo.band);
    ctx.lineWidth = 2.2;
    ctx.stroke(geo.band);
    // 月牙 + 两颗星（金，贴花跟着锥轴走）
    ctx.fillStyle = '#ffd566';
    ctx.fill(geo.moon);
    ctx.fill(geo.stars);
    // 帽带金扣
    const [bx, by] = geo.buckle;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2.0;
    ctx.fillStyle = '#ffd566';
    ctx.beginPath();
    ctx.roundRect(bx - 3.3, by - 3.3, 6.6, 6.6, 1.3);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#332a54';
    ctx.beginPath();
    ctx.roundRect(bx - 1.4, by - 1.4, 2.8, 2.8, 0.5);
    ctx.fill();
  },
};
