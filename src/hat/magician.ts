import {
  ink, HAT_CAMERA, planPoint, cachedGeo,
  type HatDef,
} from './geometry';

/* ───────── 魔术帽（magician） ───────── */

/**
 * 魔术帽：黑檀色高筒礼帽 + 卷边宽帽檐，酒红帽带配金扣、金线，帽口后侧探出两只白兔耳。
 * 筒身是旋转体，绕竖轴转时外轮廓不变（只改受光、帽扣和兔耳在筒面上的位置——由 planPoint 算出）；
 * 兔耳坐在顶面靠后（Z=-5），头往右转时随脑后点微微往左，和皇上帽顶饰同理。
 */
const MAG_BRIM = new Path2D(`
  M 74 43
  C 74 36.5 94 32.5 120 32.5
  C 146 32.5 166 36.5 166 43
  C 166 50 146 56 120 56
  C 94 56 74 50 74 43
  Z
`);
const MAG_BODY = new Path2D(`
  M 89 13
  C 90.5 24 92 35 93.5 43
  L 146.5 43
  C 148 35 149.5 24 151 13
  Z
`);
const MAG_TOP = new Path2D();
MAG_TOP.ellipse(120, 13, 31, 7.4, 0, 0, Math.PI * 2);
const MAG_BAND = new Path2D(`
  M 92 30.5
  C 104 35 136 35 148 30.5
  L 147.5 38
  C 136 42.5 104 42.5 92.5 38
  Z
`);
const MAG_BAND_TRIM = new Path2D(`M 92.7 37.7 C 104 41.9 136 41.9 147.3 37.6`);

interface MagicianGeo {
  brim: Path2D;
  body: Path2D;
  top: Path2D;
  band: Path2D;
  bandTrim: Path2D;
  buckle: [number, number];
  highlightX: number;
  highlightRot: number;
  ears: { x: number; y: number; rot: number }[];
}

function buildMagician(s: number): MagicianGeo {
  const [bx, by0] = planPoint(HAT_CAMERA, s, 120, 36.8, 0, 29);
  const earX = planPoint(HAT_CAMERA, s, 120, 13, 0, -5)[0];
  return {
    brim: MAG_BRIM,
    body: MAG_BODY,
    top: MAG_TOP,
    band: MAG_BAND,
    bandTrim: MAG_BAND_TRIM,
    buckle: [bx, by0 - 29 * HAT_CAMERA.rise],
    highlightX: 120 + 21 * s,
    highlightRot: -0.2 * s,
    ears: [
      { x: earX - 5.6, y: 2.0, rot: -0.16 },
      { x: earX + 5.6, y: 2.0, rot: 0.16 },
    ],
  };
}

export const magicianHat: HatDef = {
  bounds: { top: -7, bottom: 57 },
  draw(ctx: CanvasRenderingContext2D, s: number): void {
    const geo = cachedGeo('magician', s, buildMagician);
    ctx.lineJoin = 'round';
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3.0;
    // 帽檐：卷边宽檐。
    ctx.fillStyle = '#3a3449';
    ctx.fill(geo.brim);
    ctx.stroke(geo.brim);
    // 筒身：左前受光。
    ctx.fillStyle = '#2f2a3b';
    ctx.fill(geo.body);
    ctx.save();
    ctx.clip(geo.body);
    ctx.fillStyle = '#443d57';
    ctx.beginPath();
    ctx.ellipse(geo.highlightX, 26, 3.6, 14, geo.highlightRot, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.stroke(geo.body);
    // 兔耳：从帽口后侧探出，底部被顶面盖住。
    for (const ear of geo.ears) {
      ctx.lineWidth = 2.8;
      ctx.fillStyle = '#fff6ec';
      ctx.beginPath();
      ctx.ellipse(ear.x, ear.y, 3.3, 8.4, ear.rot, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#f3b0aa';
      ctx.beginPath();
      ctx.ellipse(ear.x, ear.y + 0.2, 1.5, 5.0, ear.rot, 0, Math.PI * 2);
      ctx.fill();
    }
    // 顶面
    ctx.fillStyle = '#423c53';
    ctx.fill(geo.top);
    ctx.stroke(geo.top);
    // 帽带 + 金线
    ctx.fillStyle = '#c94843';
    ctx.fill(geo.band);
    ctx.lineWidth = 2.2;
    ctx.stroke(geo.band);
    ctx.strokeStyle = '#f0b64a';
    ctx.lineWidth = 1.3;
    ctx.stroke(geo.bandTrim);
    // 金扣（在筒面正前方，随偏航由 planPoint 算位置）
    const [bx, by] = geo.buckle;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2.0;
    ctx.fillStyle = '#f2bd3f';
    ctx.beginPath();
    ctx.roundRect(bx - 4.2, by - 4.7, 8.4, 9.4, 1.6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#8f2f2c';
    ctx.beginPath();
    ctx.roundRect(bx - 1.7, by - 2.2, 3.4, 4.4, 0.8);
    ctx.fill();
  },
};
