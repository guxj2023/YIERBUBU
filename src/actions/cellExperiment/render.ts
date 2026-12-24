import { drawChubbyBearArm } from '../../drawUtils';
import { notePoint, type ExperimentPose } from './motion';

const ink = '#48241c';
const cream = '#fff9e9';
const teal = '#b7dfdf';
const slate = '#74615c';
const gold = '#feca8c';

function shape(ctx: CanvasRenderingContext2D, fill: string, width = 2.4) {
  ctx.fillStyle = fill;
  ctx.fill();
  if (width) {
    ctx.strokeStyle = ink;
    ctx.lineWidth = width;
    ctx.stroke();
  }
}

function box(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill: string, width = 2.4) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  shape(ctx, fill, width);
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string, width = 0) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  shape(ctx, fill, width);
}

// 独立的实验台在角色身前、爪子和道具之后。桌沿与桌面共用透视轮廓。
const countertop = new Path2D(`
  M 7 159 Q 9 155 15 155 H 220 Q 226 155 228 159
  L 241 196 Q 243 203 236 203 H -2 Q -9 203 -7 196 Z
`);

export function drawLabBench(ctx: CanvasRenderingContext2D, amount: number, body: DOMMatrix, cool: boolean) {
  if (!amount) return;
  ctx.save();
  ctx.transform(body.a, body.b, body.c, body.d, body.e, body.f);
  ctx.globalAlpha *= amount;
  ctx.translate(234, 0);
  ctx.scale(-1, 1);
  box(ctx, -7, 194, 248, 21, 6, cool ? '#929292' : '#edc584', 3);
  ctx.fillStyle = cool ? '#cccccc' : '#f7e7da';
  ctx.strokeStyle = ink;
  ctx.lineWidth = 3;
  ctx.fill(countertop);
  ctx.stroke(countertop);
  box(ctx, 3, 196, 226, 2, 1, '#fbfffa', 0);
  // 台面上的接触阴影。
  ctx.fillStyle = cool ? '#ababab' : '#e7d7ca';
  for (const [x, y, w] of [[45, 183, 45], [140, 189, 40], [207, 183, 23]]) {
    ctx.beginPath();
    ctx.ellipse(x, y, w, 5, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // 彩色试管架。
  for (const [i, color] of ['#efb1c0', '#b7dfdf', '#feca8c'].entries()) {
    const x = 192 + 13 * i, y = 147 - (i % 2) * 5;
    box(ctx, x, y, 10, 177 - y, 5, '#f6ffff', 2);
    box(ctx, x + 1.5, y + 10, 7, 165 - y, 3, color, 0);
    box(ctx, x - 1, y - 1, 12, 5, 2, color, 1.7);
  }
  box(ctx, 187, 162, 46, 6, 2, '#ffcd79', 2);
  for (const x of [189, 225]) box(ctx, x, 168, 5, 11, 1, cream, 2);
  box(ctx, 186, 177, 47, 6, 2, '#efa86a', 2);
  ctx.restore();
}

export function drawExperimentProps(ctx: CanvasRenderingContext2D, p: ExperimentPose, body: DOMMatrix) {
  const { amount, pen } = p;
  if (!amount) return;
  ctx.save();
  ctx.transform(body.a, body.b, body.c, body.d, body.e, body.f);
  ctx.globalAlpha *= amount;
  ctx.save();
  ctx.translate(pen.x, pen.y);
  ctx.rotate(-pen.angle);
  // 笔杆在脸前，握住的中段被爪子挡住。
  box(ctx, -3, -42, 6, 16, 2, gold, 2);
  box(ctx, -3, -44, 6, 6, 2, '#efb1c0', 2);
  box(ctx, -3, -10, 6, 8, 1, gold, 2);
  dot(ctx, 0, -1, 2, ink);
  ctx.restore();

  ctx.translate(177, 119);
  ctx.scale(-1.15, 1.25);
  ctx.translate(-69, -114);
  // 弧形支架、底座、载物台和倾斜镜筒。
  ctx.beginPath();
  ctx.moveTo(43, 161);
  ctx.bezierCurveTo(8, 134, 30, 111, 52, 119);
  ctx.lineTo(50, 129);
  ctx.bezierCurveTo(33, 125, 29, 143, 56, 156);
  ctx.closePath();
  shape(ctx, cream, 3);
  box(ctx, 23, 156, 58, 10, 5, teal, 3);
  box(ctx, 37, 143, 35, 6, 2, slate);
  box(ctx, 49, 140, 19, 3, 1.5, '#a6eced', 1.2);
  ctx.save();
  ctx.translate(52, 123);
  ctx.rotate(0.93);
  box(ctx, -5, 6, 10, 13, 2, slate);
  box(ctx, -8, -14, 16, 25, 4, cream, 3);
  box(ctx, -6, -42, 12, 29, 2, teal);
  box(ctx, -10, -45, 20, 7, 3, slate);
  ctx.restore();
  dot(ctx, 42, 123, 8, gold, 2.6);
  dot(ctx, 40, 121, 2, cream);
  ctx.restore();
}

// 和喝茶一样，手臂用一条圆润的轮廓，肩根藏在下巴后面。
export function drawExperiment(ctx: CanvasRenderingContext2D, p: ExperimentPose, fur: string) {
  if (!p.amount) return;
  ctx.save();
  ctx.globalAlpha *= p.amount;
  ctx.lineCap = ctx.lineJoin = 'round';
  const { left, right } = p;
  // 记录本覆盖桌边，笔尖始终落在纸上。
  box(ctx, 54, 166, 75, 24, 5, '#ce7d50');
  box(ctx, 56, 164, 71, 22, 4, cream);
  box(ctx, 90, 165, 2, 20, 1, '#dfba94', 0);
  for (let i = 0; i < 3; i++) box(ctx, 62, 169 + i * 5, 22 - 3 * i, 1.6, 1, '#9c867c', 0);

  ctx.save();
  ctx.globalAlpha *= p.pen.ink;
  ctx.strokeStyle = slate;
  ctx.lineWidth = 1.5;
  for (const [row, progress] of [p.pen.first, p.pen.second].entries()) {
    if (!progress) continue;
    ctx.beginPath();
    const steps = Math.ceil(progress * 32);
    for (let i = 0; i <= steps; i++) {
      const point = notePoint(row, i * progress / steps);
      ctx.lineTo(point.x, point.y);
    }
    ctx.stroke();
  }
  ctx.restore();

  ctx.save();
  ctx.translate(left.x - 15, left.y + 5 - 5 * p.dish);
  ctx.rotate(-0.12 * p.dish);
  box(ctx, -15, -5, 30, 13, 5, teal);
  ctx.beginPath();
  ctx.ellipse(0, -3, 15, 6, 0, 0, Math.PI * 2);
  shape(ctx, '#dcfaf4');
  dot(ctx, -7, -4, 2.5, '#ef808a');
  dot(ctx, 2, -2, 2.5, '#bf91df');
  dot(ctx, 8, -5, 2, '#ffb060');
  ctx.restore();
  drawChubbyBearArm(ctx, fur, 151, 137, left.x, left.y, 9.6, 4, 2);
  drawChubbyBearArm(ctx, fur, 76 + 8 * p.write, 137, right.x, right.y, 9.4, -4, 2);
  ctx.restore();
}
