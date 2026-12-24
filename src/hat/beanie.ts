import {
  ink, PathCmd, yawClosed, ballCluster, cachedGeo,
  type HatDef,
} from './geometry';

/* ───────── 毛绒帽 ───────── */

interface BeanieGeo {
  dome: Path2D;
  fold: Path2D;
  pom: Path2D;
  domeRibs: { bx: number; cx: number; tx: number }[];
}
const BEANIE_FOLD_RIBS = [88, 96, 105, 115, 125, 135, 144, 152];

/** 针织半球帽身：贴球形头顶，朝左时顶部略偏左（原画），朝右时镜像。 */
const BEANIE_DOME_L: PathCmd[] = [
  ['M', 85.5, 38.5],
  ['C', 84, 23, 96, 9.5, 116, 9],
  ['C', 135.5, 8.5, 150, 21, 154, 36],
  ['C', 143, 41.5, 95, 42.5, 85.5, 38.5],
  ['Z'],
];
/** 翻边：绕头一圈的厚罗纹，前沿中间下坠（俯视），朝左时左端略低（近侧）。 */
const BEANIE_FOLD_L: PathCmd[] = [
  ['M', 83.5, 36.5],
  ['C', 92, 42.5, 142, 41.5, 156.5, 34.5],
  ['C', 159.5, 36, 160, 40.5, 158, 44],
  ['C', 156.5, 46.5, 155, 48, 152.5, 49],
  ['C', 142, 53.5, 96, 54, 85, 48.8],
  ['C', 82.5, 46.8, 81.5, 43, 82, 39.5],
  ['C', 82.3, 38, 82.8, 37, 83.5, 36.5],
  ['Z'],
];

function buildBeanie(s: number): BeanieGeo {
  const dome = yawClosed(s, BEANIE_DOME_L);
  const fold = yawClosed(s, BEANIE_FOLD_L);
  /** 绒球：一圈小圆拼出蓬松轮廓（先按双倍线宽描边再填充，只留外沿墨线）；朝左时略偏左。 */
  const pcx = 120 + 2.5 * s;
  const pom = ballCluster(pcx, 5.6, [5.2, 5.0], 6, 0.35, [4.3, 3.9], [3.0, 2.9]);
  // 帽身罗纹：底、腰、顶三条轴线的 x 随 yaw 平移（原画 117 / 117 / 116，正面 120）。
  const cBase = 120 + 3 * s, cCtrl = 120 + 3 * s, cTop = 120 + 4 * s;
  const domeRibs = [-24, -12, 0, 12, 24].map((x) => ({
    bx: cBase + x, cx: cCtrl + x * 1.05, tx: cTop + x * 0.34,
  }));
  return { dome, fold, pom, domeRibs };
}

export const beanieHat: HatDef = {
  bounds: { top: -2, bottom: 54 },
  extraScale: { scale: 1.15, pivotY: 52 },
  draw(ctx: CanvasRenderingContext2D, s: number): void {
    const geo = cachedGeo('beanie', s, buildBeanie);
    // 针织帽身：红色，顺头型画几道罗纹（裁剪在帽身里）；翻边压住下缘。
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3.0;
    ctx.fillStyle = '#d9534f';
    ctx.fill(geo.dome);
    ctx.save();
    ctx.clip(geo.dome);
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#b5413c';
    ctx.lineWidth = 1.5;
    for (const { bx, cx, tx } of geo.domeRibs) {
      ctx.beginPath();
      ctx.moveTo(bx, 43);
      ctx.quadraticCurveTo(cx, 24, tx, 7);
      ctx.stroke();
    }
    // 左侧罗纹受光，短针脚沿着帽身弧线排列。
    ctx.strokeStyle = '#f4846c';
    ctx.lineWidth = 1.8;
    for (let i = 0; i < 2; i++) {
      const { bx, cx, tx } = geo.domeRibs[i];
      const x = (bx + 2 * cx + tx) / 4;
      ctx.beginPath();
      ctx.moveTo(x + 1, 27);
      ctx.lineTo(x + 2, 24);
      ctx.moveTo(x + 3, 21);
      ctx.lineTo(x + 5, 18);
      ctx.stroke();
    }
    ctx.restore();
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3.0;
    ctx.stroke(geo.dome);
    // 翻边：厚罗纹圈
    ctx.fillStyle = '#bf403b';
    ctx.fill(geo.fold);
    ctx.save();
    ctx.clip(geo.fold);
    ctx.strokeStyle = '#a2342f';
    ctx.lineWidth = 1.5;
    for (const x of BEANIE_FOLD_RIBS) {
      ctx.beginPath();
      const offset = (x - 120) / 32;
      ctx.moveTo(x - offset, 36);
      ctx.quadraticCurveTo(x + offset, 43, x - offset, 54);
      ctx.stroke();
    }
    ctx.restore();
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3.0;
    ctx.stroke(geo.fold);
    // 绒球
    ctx.lineWidth = 5.6;
    ctx.stroke(geo.pom);
    ctx.fillStyle = '#fff6ec';
    ctx.fill(geo.pom);
  },
};
