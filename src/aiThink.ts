import type { WornHeadphones } from './accessories';
import {
  bearToScene, bubuHeadSegments, colors, ink, outlineWidth, sideHeadSegments,
  type Character, type HeadHitArea,
} from './bearScene';
import { clamp, mix, smoothStep } from './drawUtils';
import { drawWithHeadphones, oval } from './aiVectorFrame';

type Ctx = CanvasRenderingContext2D;

interface ThinkingFrame {
  readonly body: Path2D;
  readonly earShift: DOMMatrix;
  draw(ctx: Ctx): void;
}

// Convert the resting artwork to the same 240 × 240 space as the GIF.
const scale = 0.88;
const toBear = new DOMMatrix().translate(121, 86).scale(scale).translate(-144, -92);
const toScene = bearToScene.multiply(toBear);
const idleX = (x: number) => 144 + (x - 121) / scale;
const idleY = (y: number) => 92 + (y - 86) / scale;

// Mirrored 240 × 240 reference. The paw keeps tapping while the eyes close
// and the head lifts (frames 17–20) or settles back down (frames 36–38).
const taps = [
  0, 1, 2, 1, 0, 1, 2, 1, 0, 1, 2, 1, 0, 1, 2, 1,
  0, 0, 1,
  2, 1, 0, 1, 2, 1, 0, 1, 2, 1, 0, 1, 2, 1, 0, 1,
  1, 2, 1,
];
const enterMs = 480;
const stepMs = 90;
const exitMs = 460;
const releaseMs = enterMs + stepMs * taps.length;
export const thinkingDurationMs = releaseMs + exitMs;

export function thinkingNextFrameIn(ms: number): number {
  // Keep the GIF on its own clock, with smooth motion only at either end.
  if (ms < enterMs) return Math.min(1000 / 60, enterMs - ms);
  if (ms < releaseMs) return stepMs - (ms - enterMs) % stepMs;
  return Math.min(1000 / 60, thinkingDurationMs - ms);
}

export function drawThinking(ctx: Ctx, character: Character, ms: number, worn: WornHeadphones): HeadHitArea {
  const entering = ms < enterMs;
  const p = entering ? ms / enterMs : Math.min(1, (thinkingDurationMs - ms) / exitMs);

  const frame = !entering && ms < releaseMs
    ? getThinkingFrames(character)[Math.floor((ms - enterMs) / stepMs)]
    : makeFrame(character, entering ? 0 : 1, entering ? 0 : 1, p, entering);

  // A small lift clears the chin before the paw makes or breaks contact.
  const nod = p === 1 ? 0 : -2.6 * Math.sin(Math.PI * p) ** 2;
  const placement = nod ? toBear.translate(0, nod) : toBear;
  const scene = nod ? bearToScene.multiply(placement) : toScene;
  const head = placement.multiply(frame.earShift);
  return drawWithHeadphones(ctx, character, worn, { scaled: head, rigid: head }, scene, frame.body, frame.draw);
}

const tracks = new Map<Character, ThinkingFrame[]>();

function getThinkingFrames(character: Character): readonly ThinkingFrame[] {
  const cached = tracks.get(character);
  if (cached) return cached;
  const poses = new Map<number, ThinkingFrame>();
  const frames = taps.map((tap, i) => {
    const lift = Math.max(0, Math.min(i - 15, 4, taps.length - i));
    const key = lift * 3 + tap;
    if (!poses.has(key)) poses.set(key, makeFrame(character, lift, tap));
    return poses.get(key)!;
  });
  tracks.set(character, frames);
  return frames;
}

// Match the two upper arcs to the four cubics of the resting head without
// changing the GIF curve. Splitting at the midpoint preserves both tangents.
function splitArc(x: number, y: number, a: number, b: number, c: number, d: number, u: number, v: number) {
  return [
    [(x + a) / 2, (y + b) / 2, (x + 2 * a + c) / 4, (y + 2 * b + d) / 4,
      (x + 3 * a + 3 * c + u) / 8, (y + 3 * b + 3 * d + v) / 8],
    [(a + 2 * c + u) / 4, (b + 2 * d + v) / 4, (c + u) / 2, (d + v) / 2, u, v],
  ];
}

function headShape(white: boolean, t: number, weight: number) {
  const dx = 2 * t, dy = -1.5 * t;
  const left = [61.6 + dx, 49 + dy, 95 + dx, 19.7 + dy, 145 + dx, 19.7 + dy] as const;
  const right = [195 + dx, 19.7 + dy, 230 + dx, 53.5 + dy, 230 + dx, 100 + dy] as const;
  const target = [
    [99.5, 158.5 - t],
    [73 + dx, 153.6 - t, 57.5 + dx, 144 + dy, 62 + dx, 122 + dy],
    [63.35 + dx, 115.4 + dy, 61.6 + dx, 109 + dy, 61.6 + dx, 100 + dy],
    left, right,
    [230 + dx, 126 + dy, 220 + dx, 146 + dy, 197.5 + t, 154.4 - t],
    [182.5 + t, 160 - t, 169 + t, 162.5 - t, 154 + t, 162.5 - t],
    [132, 162.5 - t, 113, 161 - t, 99.5, 158.5 - t],
  ];
  if (weight < 1) {
    const idle = (white ? sideHeadSegments : bubuHeadSegments).slice();
    const [a, b, c, d, u, v] = idle[2];
    idle.splice(2, 1, ...splitArc(idle[1][4], idle[1][5], a, b, c, d, u, v));
    target.splice(3, 2, ...splitArc(61.6 + dx, 100 + dy, ...left), ...splitArc(left[4], left[5], ...right));
    for (const [i, segment] of target.entries()) {
      target[i] = segment.map((v, j) => mix((j % 2 ? idleY : idleX)(idle[i][j]), v, weight));
    }
  }
  const outline = new Path2D();
  outline.moveTo(target[0][0], target[0][1]);
  const chin = target.length - 2;
  const curve = (path: Path2D, [a, b, c, d, x, y]: readonly number[]) => path.bezierCurveTo(a, b, c, d, x, y);
  for (let i = 1; i < chin; i++) curve(outline, target[i]);
  const head = new Path2D(outline);
  curve(head, target[chin]);
  curve(head, target[chin + 1]);
  head.closePath();
  return { head, outline };
}

// The ribbon sits behind the chin. Its two loops tuck behind the rising paw.
function ribbon(t: number, weight: number) {
  const x = (a: number, b: number) => mix(idleX(a), b, weight);
  const y = (a: number, b: number) => mix(idleY(a), b - t, weight);
  const band = new Path2D();
  band.moveTo(x(74, 98), y(145, 157));
  band.quadraticCurveTo(x(118, 143), y(157, 163), x(167, 198), y(145, 153.5));
  band.quadraticCurveTo(x(154, 185), y(154, 168.8), x(126, 146), y(156, 166.4));
  band.bezierCurveTo(x(130, 146), y(161, 169), x(127, 144), y(168, 171), x(121, 142), y(168, 171));
  band.bezierCurveTo(x(117, 140), y(168, 171), x(114, 139), y(165, 170), x(113, 138), y(162, 169));
  band.bezierCurveTo(x(111, 137), y(168, 171), x(105, 134), y(170, 172), x(102, 133), y(165, 169));
  band.quadraticCurveTo(x(99, 132), y(161, 168), x(102, 133), y(156, 166));
  band.quadraticCurveTo(x(83, 106), y(153, 167.3), x(74, 98), y(145, 157));
  band.closePath();
  return band;
}

// Each arm releases about its own shoulder. The quarter swing starts at
// rest and reaches its highest speed as the paw passes behind the keys.
function swingArm(ctx: Ctx, x: number, y: number, progress: number, direction: 1 | -1): void {
  const angle = Math.PI / 2 * (1 - Math.cos(clamp(progress) * Math.PI / 2));
  ctx.translate(x, y);
  ctx.rotate(direction * angle);
  ctx.translate(-x, -y);
}

function makeFrame(character: Character, lift: number, tap: number, p = 1, entering = true): ThinkingFrame {
  const white = character === '一二';
  const { fur, blush } = colors[character];
  const t = lift / 4;
  const dx = 2 * t;
  const k = smoothStep(p);
  const gaze = smoothStep(entering ? p / 0.8 : (p - 0.12) / 0.88);
  const xAt = (a: number, b: number) => mix(idleX(a), b, k);
  const yAt = (a: number, b: number) => mix(idleY(a), b, k);
  const size = (a: number, b: number) => mix(a / scale, b, k);
  const lx = xAt(white ? 67 : 66, 83.4 + 2.5 * t);
  const ly = yAt(white ? 41 : 40, 39.7 - 6 * t);
  const leftTilt = -0.32 * (1 - k), rightTilt = 0.35 * (1 - k);
  const earStroke = size(white ? outlineWidth : 3, white ? 3.7 : 3.5);
  const leftEar = oval(lx, ly, size(white ? 13.4 : 14.5, 15.6), size(white ? 14 : 15, 15.3), leftTilt);
  const leftInner = oval(lx, ly + (1 - k) / scale, size(9.5, 11.5), size(10, 11.3), leftTilt);
  const ex = xAt(173, 205.4 + 3 * t), ey = yAt(40, 39.7 - 6 * t);
  const rx = size(white ? 14.8 : 14.5, 15.6), ry = size(white ? 14.3 : 15, 15.3);
  const rightEar = oval(ex, ey, rx, ry, rightTilt);
  const rim = new Path2D();
  rim.ellipse(ex, ey, rx, ry, rightTilt, Math.PI + mix(0.065, 0.21, k), 2 * Math.PI + mix(0.59, 1.28, k));
  // The cheek covers more of the near ear at rest. Move the cut across
  // the inner oval along the cheek tangent as the head turns.
  const inner = new Path2D();
  inner.ellipse(ex, ey + (1 - k) / scale, size(9.5, 11.45), size(10, 11.15), rightTilt,
    Math.PI + mix(0.106, 0.14, k), 2 * Math.PI + mix(0.56, 1.39, k));
  inner.bezierCurveTo(ex + size(1.6, -1.1), ey + size(3.8, 11.53),
    ex + size(-3.3, -11.78), ey + size(-0.3, 1.45), ex + size(-8.48, -11.34), ey + size(-3.22, -1.56));
  inner.closePath();
  const { head, outline } = headShape(white, t, k);
  const band = white ? ribbon(t, k) : null;
  const joinX = 154 + t, joinY = (white ? 164.4 : 162.5) - t;

  const torso = new Path2D();
  torso.moveTo(xAt(157, 197.5 + t), yAt(145, 154.4 - t));
  torso.bezierCurveTo(xAt(167, 206), yAt(150, 170), xAt(172, 212), yAt(165, 186), xAt(171, 212), yAt(177, 199));
  torso.bezierCurveTo(212, 216, 201, 219.5, 184, 220);
  torso.bezierCurveTo(154, 221, 125, 221.4, 96, 219.8);
  torso.bezierCurveTo(82.5, 219, 79, 205, xAt(73.28, 89), yAt(192.98, 196));
  torso.bezierCurveTo(xAt(66.34, 94), yAt(189, 191.5), xAt(61, 92.5), yAt(148, 179), xAt(73, 99.5), yAt(141, 158.5 - t));
  const body = new Path2D(head);
  body.addPath(torso);
  body.addPath(leftEar);
  body.addPath(rightEar);
  const cheeks = oval(xAt(56.5, 72.8 + 4 * t), yAt(128, 138.5 - 7 * t), size(14.2, 16.5), size(14.8, 16.5), -0.19 * (1 - k));
  cheeks.addPath(oval(xAt(155.5, 183.5 + 3 * t), yAt(130.5, 140.7 - 7.6 * t), size(14.7, 16.5), size(14.6, 16.5)));
  const x = mix(idleX(111), 127.5 + lift, gaze), y = mix(idleY(109), 119.1 - 9.8 * t, gaze);
  const brows = new Path2D();
  const eyes = new Path2D();
  const lids = new Path2D();
  for (const side of [-1, 1]) {
    const cx = x + side * mix(26.5 / scale, 30, gaze), cy = y + side * mix(0.5 / scale, 0.34, gaze);
    brows.moveTo(x + side * 28.6, y - 18.6);
    brows.lineTo(x + side * 23.4, y - 16.1);
    if (lift === 2) {
      lids.moveTo(cx - 6.5, cy);
      lids.lineTo(cx + 6.5, cy);
    } else {
      const radius = white ? 7.9 : 7.7;
      const height = lift === 1 || lift === 3 ? 6.1 : radius;
      eyes.addPath(oval(cx, cy, size(7 + side * 0.1, radius), size(7.2, height)));
    }
  }
  const mouth = new Path2D();
  const m = (a: number, b: number) => mix(a / scale, b, gaze);
  mouth.moveTo(x - m(8, 6.35), y + m(4, 2.1));
  mouth.bezierCurveTo(x - m(7, 5.8), y + m(8, 5.4), x - m(2, 1.8), y + m(8, 5.5), x, y + m(4, 3));
  mouth.bezierCurveTo(x + m(2, 1.8), y + m(8, 5.5), x + m(7, 5.8), y + m(8, 5.4), x + m(8, 6.35), y + m(4, 2.1));

  // The short stroke beside the wrist is the top of the left forearm.
  // Draw its rounded end behind the right paw so it can emerge independently.
  const leftArm = new Path2D();
  leftArm.moveTo(white ? 122.8 : 120.7, 168.4 - t);
  leftArm.lineTo(131 + dx, 168.4 - t);
  leftArm.bezierCurveTo(139 + dx, 168.4 - t, 146 + t, 177 - t, 144 + t, 183 - t);
  leftArm.bezierCurveTo(141.6, 190.2 - t, 134, 191.8 - t, 125, 191.8 - t);

  const paw = new Path2D();
  const finger = 124.7 + 2.35 * tap + t;
  paw.moveTo(148.5 + t, 184.6 - t);
  paw.bezierCurveTo(133 + dx, 181.5 - t, 128.4 + dx, 174 - t, 128.4 + dx, 165 - t);
  paw.bezierCurveTo(128.4 + dx, 162 - t, finger, 161.5 - t, finger, 158 - t);
  paw.bezierCurveTo(finger, 155.75 - t, finger + 1.45, 154.5 - t, finger + 3.6, 154.5 - t);
  paw.bezierCurveTo(finger + 5.2, 154.5 - t, 136.7 + t, 156 - t, 138.3 + t, 156 - t);
  paw.bezierCurveTo(140.7 + t, 156 - t, 140.6 + t, 152.8 - t, 144.3 + t, 152.8 - t);
  paw.bezierCurveTo(147 + t, 152.8 - t, 148.6 + t, 154.5 - t, 148.6 + t, 157 - t);
  paw.bezierCurveTo(148.6 + t, 160.4 - t, 149 + t, joinY, joinX, joinY);
  if (!white) paw.lineTo(157.5 + t, joinY);
  const earShift = new DOMMatrix().translate(ex, ey).scale(1 / scale).translate(-173, -40);
  return {
    body,
    earShift,
    draw(ctx) {
      ctx.save();
      ctx.lineWidth = earStroke;
      ctx.strokeStyle = ink;
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.fillStyle = white ? ink : fur;
      ctx.fill(leftEar);
      ctx.stroke(leftEar);
      ctx.fillStyle = ink;
      if (!white) ctx.fill(leftInner);
      ctx.fillStyle = fur;
      ctx.lineWidth = size(outlineWidth, white ? 3.7 : 3.5);
      ctx.fill(torso);
      ctx.stroke(torso);
      if (band) {
        ctx.fillStyle = ink;
        ctx.fill(band);
        ctx.fillStyle = fur;
      }
      ctx.fill(head);
      ctx.save();
      ctx.clip(head);
      ctx.fillStyle = blush;
      ctx.fill(cheeks);
      ctx.restore();
      ctx.stroke(white ? head : outline);
      ctx.fillStyle = white ? ink : fur;
      ctx.fill(rightEar);
      ctx.save();
      ctx.lineWidth = earStroke;
      ctx.stroke(white ? rightEar : rim);
      ctx.restore();
      ctx.fillStyle = ink;
      if (!white) ctx.fill(inner);
      ctx.stroke(lids);
      ctx.fill(eyes);
      ctx.save();
      ctx.globalAlpha *= smoothStep((gaze - 0.12) / 0.78);
      ctx.stroke(brows);
      ctx.restore();
      ctx.save();
      if (entering) {
        const lower = 1 - smoothStep(p / 0.74);
        const drop = 10 * (1 - smoothStep(p / 0.29)) + 8 * (1 - smoothStep(p / 0.86));
        ctx.translate(130 - 23 * lower, 180 + drop);
        ctx.rotate(-0.24 * lower);
        ctx.translate(-130, -180);
      } else {
        swingArm(ctx, 104, 170, (1 - p - 0.29) / 0.68, 1);
      }
      ctx.fillStyle = fur;
      ctx.fill(leftArm);
      ctx.stroke(leftArm);
      ctx.restore();

      ctx.save();
      if (entering) {
        // Curl the wrist as the paw approaches the chin.
        const reach = smoothStep((p - 0.12) / 0.74);
        const bend = Math.sin(Math.PI * reach);
        ctx.translate(144 + 13 * (1 - reach) - 5 * bend, 183 + 34 * (1 - reach) - 3 * bend);
        ctx.rotate(0.45 * (1 - reach) - 0.12 * bend);
        ctx.translate(-144, -183);
      } else {
        swingArm(ctx, 190, 157, (1 - p - 0.16) / 0.82, -1);
      }
      ctx.fillStyle = fur;
      ctx.fill(paw);
      ctx.stroke(paw);
      ctx.restore();
      ctx.lineWidth = size(2.9, white ? 3.1 : 2.8);
      ctx.stroke(mouth);
      ctx.restore();
    },
  };
}
