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
  M 89 17
  C 90.5 24 92 35 93.5 43
  L 146.5 43
  C 148 35 149.5 24 151 17
  Z
`);
const MAG_TOP = new Path2D();
MAG_TOP.ellipse(120, 17, 31, 7.4, 0, 0, Math.PI * 2);
const MAG_BAND = new Path2D(`
  M 92 30.5
  C 104 35 136 35 148 30.5
  L 147.5 38
  C 136 42.5 104 42.5 92.5 38
  Z
`);
const MAG_BAND_TRIM = new Path2D(`M 92.7 37.7 C 104 41.9 136 41.9 147.3 37.6`);

// 兔耳共用帽口锚点。一只直立，另一只耳尖向外翻折。
const ears = new Path2D(`
  M -9 14 C -18 -10 -5 -15 -3 8 L -3 14 Z
  M 2 14 C 1 3 5 -3 11 -2 C 20 -1 20 9 14 8
  Q 11 8 10 5 L 9 14 Z
`);
const innerEars = new Path2D(`
  M -8 12 C -14 -5 -7 -6 -6 12 Z
  M 5 12 Q 4 4 9 2 Q 7 7 7 12 Z
`);
const earFold = new Path2D('M 10 5 Q 9 3 10 2');

interface MagicianGeo {
  brim: Path2D;
  body: Path2D;
  top: Path2D;
  band: Path2D;
  bandTrim: Path2D;
  buckle: [number, number];
  highlightX: number;
  highlightRot: number;
  earX: number;
}

function buildMagician(s: number): MagicianGeo {
  const [bx, by0] = planPoint(HAT_CAMERA, s, 120, 36.8, 0, 29);
  const earX = planPoint(HAT_CAMERA, s, 120, 17, 0, -5)[0];
  return {
    brim: MAG_BRIM,
    body: MAG_BODY,
    top: MAG_TOP,
    band: MAG_BAND,
    bandTrim: MAG_BAND_TRIM,
    buckle: [bx, by0 - 29 * HAT_CAMERA.rise],
    highlightX: 120 + 21 * s,
    highlightRot: -0.2 * s,
    earX,
  };
}

export const magicianHat: HatDef = {
  bounds: { top: -8, bottom: 57 },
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
    ctx.fillStyle = '#39344c';
    ctx.fill(geo.body);
    ctx.save();
    ctx.clip(geo.body);
    ctx.fillStyle = '#554e6d';
    ctx.beginPath();
    ctx.ellipse(geo.highlightX, 26, 3.6, 14, geo.highlightRot, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.stroke(geo.body);
    // 兔耳：从帽口后侧探出，底部被顶面盖住。
    ctx.save();
    ctx.translate(geo.earX, 0);
    ctx.lineWidth = 2.6;
    ctx.fillStyle = '#fff6ec';
    ctx.fill(ears);
    ctx.stroke(ears);
    ctx.fillStyle = '#f3b0aa';
    ctx.fill(innerEars);
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.5;
    ctx.stroke(earFold);
    ctx.restore();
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
