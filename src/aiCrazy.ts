import type { WornHeadphones } from './accessories';
import { bearToScene, colors, ink, type Character, type HeadHitArea } from './bearScene';
import { transitionFrame } from './aiCrazyTransition';
import { drawWithHeadphones, earPose } from './aiVectorFrame';

type Ctx = CanvasRenderingContext2D;
type Oval = [x: number, y: number, rx: number, ry: number, tilt?: number];

export interface CrazyPose {
  // Mirrored 240 × 240 GIF coordinates. The head line stops on either
  // side of the neck. Only Yier wears the band between those ends.
  head: string;
  neck: string;
  band: string;
  bow: string;
  torso: string;
  arm: string;
  armFill?: string;
  backEars: string;
  innerEars: string;
  frontEar?: string;
  yierEar?: string;
  bubuNeck?: string;
  eyes: string;
  mouth: string;
  cheeks: [Oval, Oval];
}

const poses: CrazyPose[] = [
  {
    head: 'M68 190 C40 184 27.8 174.5 27.8 158.5 C27.8 150 31.5 147 31.5 140'
      + ' C31.5 82 60 49.2 112 49.2 C172 49.2 206.1 77 206.1 133'
      + ' C206.1 166 193 187.5 168 191.8',
    neck: 'M168 191.8 C142 196.3 102 197.3 68 190',
    band: 'M51 185 C82 196.5 133 198.3 168 191.8 C145 201.3 139 201.2 116 201.2 C87 201.2 66 194 51 185Z',
    bubuNeck: 'M145 198 C154 194 161 191.6 169 191.6',
    bow: 'M97 192 C83 183 76 187 80 197 C82 204 91 204 98 200'
      + ' C106 204 118 206 117 195 C116 184 104 186 97 192Z',
    torso: 'M169 191.6 C182 191.6 188.8 197 188.8 206'
      + ' C188.8 216 180 221 163 221 Q164.7 231 164.7 244 H44 Q46 214 55 186',
    arm: 'M55.5 216 C62 236.5 86.4 232 86.4 216.6 Q86.4 209.5 81 204 M163 221 L159.4 221',
    backEars: 'M51 73 C38 70 39.5 52.5 55 50 C68 47.6 76 51 82 56 L60 76Z',
    innerEars: 'M49.3 67.7 C42 58.5 56.4 49 69.7 54.6',
    yierEar: 'M51 72 Q56 53 78 55 Q69 72 51 72Z',
    frontEar: 'M150.5 67.5 C150.5 58.8 156 55.7 164 57.5 C173.7 59.5 186 68 183.2 73'
      + ' C177.5 83.5 150.5 83.3 150.5 67.5Z',
    eyes: 'M64 139 Q70 141 74 144.5 Q69 146.8 64 147.5 M139 145 Q133 145.4 126.5 148 Q132 151.5 136.7 153.7',
    mouth: 'M88.5 157.3 C88.5 151.5 91 145 94.9 146.7 Q98.7 148.4 101.6 146.9'
      + ' C106.4 144.7 109 151 109 158 C109 166.6 106 167.6 100.7 164.7'
      + ' C95.6 161.9 88.5 170.8 88.5 157.3Z',
    cheeks: [[43.4, 161, 15.7, 16.2], [154.7, 172, 16.1, 15.9]],
  },
  {
    head: 'M72 180.7 C46 166.7 29 153 29 132.6 C29 118.6 35 107.1 44.2 102.1'
      + ' C47.4 100.4 47.7 99.2 49.7 95 C63 66.3 88 53.3 122.7 53.3'
      + ' C165.7 53.3 212.2 85.4 212.2 133.7 C212.2 172 192 195.6 161.4 200',
    neck: 'M72 180.7 Q98.5 195 136 198.1',
    band: 'M58 172.8 C81 186.3 104.5 195.5 136 198.1 L136 205 Q89 201 58 172.8Z',
    bow: 'M82 188 C71 200 76 207.4 82.4 207.4 Q88 207.4 91.1 203.4'
      + ' C94 217.3 113 214.4 105 197.4Z',
    torso: 'M161 200 Q167.7 220 167.6 244 H46.7 Q47.8 226 52.6 205'
      + ' C32 203 25.8 197.1 25.8 186.2 C25.8 173 40 170.9 59 173.5',
    arm: 'M131 208 C123 192.1 122.6 175 137.6 175 C151.4 175 157.4 189.4 161 200',
    armFill: 'M131 208 C123 192.1 122.6 175 137.6 175 C151.4 175 157.4 189.4 161 200 L161 215 L131 215Z',
    backEars: 'M88.3 59 C89.4 32 118.8 33.2 122.1 54.2 L105 65Z'
      + ' M201 101.8 C217 97.4 232 105.8 232 118.4 C232 128 224.8 132.8 211.6 132.1Z',
    innerEars: 'M94 53 Q105.1 33 116.2 49.6 M212.4 105.2 C230.3 105.3 234.1 126 216 127.5',
    eyes: 'M72.1 100.4 Q76.2 104 79.6 107.8 L69.1 108 M144.9 123.5 L131.7 123.5 Q136.5 127.7 139.9 130.8',
    mouth: 'M90 119.6 C91.1 113.6 96.8 107.4 101.7 112.8 C105.6 117.1 114.8 111.6 113.8 121.4'
      + ' C112.6 133.2 107.5 130.8 102.1 126.1 C97.4 122 88.6 127.2 90 119.6Z',
    cheeks: [[45.2, 117.4, 16.8, 12.1, -0.77], [153.5, 155.3, 16.5, 15.5, 0.31]],
  },
  {
    head: 'M53 193 C26.8 183.9 15.4 167.7 15.4 140.4 C15.4 86.8 48 54.8 103.6 54.8'
      + ' C155.5 54.8 185.7 81.4 186.4 134.4 C186.5 141.7 193 145 193 157.5'
      + ' C193 178.1 175.2 187.5 143 193.4',
    neck: 'M143 193.4 Q108 199.8 78 198.4',
    band: 'M78 198.4 C108 199.8 136.5 194.5 158.6 190.2 C137 201.8 110 206 81.8 204Z',
    bow: 'M103 195 C92.1 193.5 85.2 196.3 89.1 206.2 C92.4 214.7 101.6 212.9 106 205.2'
      + ' C119 205.6 124.2 199.4 119.7 192.9 C116.9 188.7 109.6 189.8 103 195Z',
    torso: 'M159.2 189.5 Q168 215.5 171.5 244 H49.1 L53.3 189.5',
    arm: 'M53 193 C54 178.4 59.2 170.6 70.3 170.6 C83.3 170.6 86.8 184.1 81.7 204'
      + ' M133 203 C122.8 208 118.8 213 118.8 220.6 C118.8 236.1 139.6 240.4 152.3 224.1',
    armFill: 'M53 193 C54 178.4 59.2 170.6 70.3 170.6 C83.3 170.6 86.8 184.1 81.7 204 L81.7 215 L51.4 215Z'
      + ' M133 203 C122.8 208 118.8 213 118.8 220.6 C118.8 236.1 139.6 240.4 152.3 224.1',
    backEars: 'M131 58 C137 46.5 157 43.7 164.8 54 C170.1 61 166 70.4 160.7 73.3Z'
      + ' M29.5 91 C14 87 17 58.6 33.7 58.6 C41 58.6 45.1 63.5 47.8 70.7Z',
    innerEars: 'M138.6 56 C147.1 48.5 169.1 53.6 159.8 66.4 M29.2 86.1 C18.7 82 22.7 62.3 33.6 62.3 Q41.3 62.3 43.3 71.7',
    yierEar: 'M21.5 78 C18 56 43 53.5 47.8 71 C49 82 46.4 92 37 92 Q22 92 21.5 78Z',
    eyes: 'M82 138.1 Q88 139 94.6 141.8 L84.2 146.7 M160.7 130.2 Q155 131.7 150.9 135.3 Q156 137.3 161.1 137.7',
    mouth: 'M111.9 150.6 C111.7 144.8 113.4 137.1 119.1 138.5 Q123 139.4 126.2 137.9'
      + ' C133 134.8 135.4 142 135.6 148.7 C135.8 156 128 151.4 122.3 154.2 C117 156.8 112.1 157.1 111.9 150.6Z',
    cheeks: [[66, 167.5, 16.2, 16.1], [180.4, 151.4, 12.2, 14.7, -0.33]],
  },
  {
    head: 'M73 208.9 C35 206.9 19.7 200.7 19.7 181 C19.7 176 21.8 173 21.1 167.4'
      + ' C19.6 156.7 18 145.1 18 133 C18 91.7 51 59.4 103 59.4'
      + ' C162.2 59.4 193.1 92.8 193.1 140.1 C193.1 177 178.1 193.7 138 204.1',
    neck: 'M138 204.1 Q112 210.9 73 208.9',
    band: 'M95 208.8 Q132 206.5 160.5 195.7 Q133 212.3 95 212.3Z',
    bow: 'M98 207 C99.8 225.4 118.3 228.9 118.3 217.8 Q118.3 210.7 115.6 206Z',
    torso: 'M153.6 198.6 C173 196.3 187.1 202.7 187.1 217.3 C187.1 226.1 180.8 230.3 165.6 228.6'
      + ' Q168.1 237 168.4 244 H53.5 Q55 222 59 207',
    arm: 'M71.7 208.7 C85.3 196.5 103.4 196.8 103.4 215.8 C103.4 226.8 91.6 231.6 80 233 M165.6 228.6 L159 227.9',
    backEars: 'M18.1 125 C2 123.5 6.6 94.6 31.5 90.6Z',
    innerEars: 'M15 119.7 C8.7 115.9 13.1 103.3 22.7 98.6',
    frontEar: 'M102.5 59.2 C102.5 43.1 124 46.3 138.4 60.8 C144.4 66.8 126.5 70.6 118.2 70.6'
      + ' C108.9 70.6 102.5 66.6 102.5 59.2Z',
    eyes: 'M35.4 162 L44.1 165.7 L35.3 169.1 M104.7 155.4 Q98.6 157.1 93.7 160.3 L104.6 163.7',
    mouth: 'M58.2 171.9 C58 166 58.4 163.6 63 164.1 Q67.4 164.6 71.4 163.3'
      + ' C77.4 161.4 80.2 165.1 80.2 171.9 C80.2 178.1 73.6 174.8 68.3 175.8 C62.8 176.8 58.4 178 58.2 171.9Z',
    cheeks: [[23, 184.2, 10.5, 13.8, -0.13], [128.2, 176.6, 16.2, 15.7]],
  },
];

export interface CrazyFrame {
  body: Path2D;
  draw(ctx: Ctx, earPods?: boolean): void;
  drawOverEarPods?(ctx: Ctx): void;
}

function makeFrame(pose: CrazyPose, character: Character): CrazyFrame {
  const white = character === '一二';
  const { fur, blush } = colors[character];
  const head = new Path2D(pose.head);
  // Extend just the fill under the head so the open neck has no seam.
  const torsoFill = new Path2D(pose.torso + ' L110 155Z');
  const torso = new Path2D(pose.torso);
  const back = new Path2D(pose.backEars);
  const inner = new Path2D(pose.innerEars);
  const foldedEar = pose.frontEar ? new Path2D(pose.frontEar) : null;
  const yierEar = white && pose.yierEar ? new Path2D(pose.yierEar) : null;
  const arm = new Path2D(pose.arm);
  const armFill = pose.armFill ? new Path2D(pose.armFill) : arm;
  const rim = new Path2D(head);
  const neck = white ? pose.neck : pose.bubuNeck;
  if (neck) rim.addPath(new Path2D(neck));
  const band = new Path2D(pose.band);
  const bow = new Path2D(pose.bow);
  const eyes = new Path2D(pose.eyes);
  const mouth = new Path2D(pose.mouth);
  const cheeks = new Path2D();
  for (const [x, y, rx, ry, tilt = 0] of pose.cheeks) {
    cheeks.moveTo(x + rx * Math.cos(tilt), y + rx * Math.sin(tilt));
    cheeks.ellipse(x, y, rx, ry, tilt, 0, 2 * Math.PI);
  }
  const body = new Path2D(head);
  body.addPath(torsoFill);
  body.addPath(back);
  if (foldedEar) body.addPath(foldedEar);
  if (yierEar) body.addPath(yierEar);

  return {
    body,
    draw(ctx, earPods = false) {
      ctx.save();
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.strokeStyle = ink;
      ctx.lineWidth = 3.7;
      ctx.fillStyle = ink;
      ctx.fill(back);
      ctx.stroke(back);
      if (!white) {
        ctx.strokeStyle = fur;
        ctx.stroke(inner);
        ctx.strokeStyle = ink;
      }
      ctx.fillStyle = fur;
      ctx.fill(torsoFill);
      ctx.stroke(torso);
      ctx.fill(head);
      ctx.save();
      ctx.clip(head);
      ctx.fillStyle = blush;
      ctx.fill(cheeks);
      ctx.restore();
      ctx.stroke(rim);
      if (yierEar) {
        ctx.fillStyle = ink;
        ctx.fill(yierEar);
        ctx.stroke(yierEar);
      }
      if (foldedEar && !earPods) {
        ctx.fillStyle = white ? ink : fur;
        ctx.fill(foldedEar);
        ctx.stroke(foldedEar);
      }
      if (white) {
        ctx.fillStyle = ink;
        ctx.fill(band);
        ctx.fill(bow);
      }
      if (!earPods) {
        ctx.fillStyle = fur;
        ctx.fill(arm);
        ctx.stroke(arm);
      }
      ctx.lineWidth = 4.5;
      ctx.stroke(eyes);
      ctx.fillStyle = white ? '#ff9d9d' : '#ff6f6f';
      ctx.fill(mouth);
      ctx.lineWidth = 2.9;
      ctx.stroke(mouth);
      ctx.restore();
    },
    drawOverEarPods(ctx) {
      ctx.save();
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.strokeStyle = ink;
      ctx.lineWidth = 3.7;
      // Folded ear flaps cover the earbud head while letting the wire emerge below.
      if (foldedEar) {
        ctx.fillStyle = white ? ink : fur;
        ctx.fill(foldedEar);
        ctx.stroke(foldedEar);
      }
      ctx.fillStyle = fur;
      ctx.fill(armFill);
      ctx.stroke(arm);
      ctx.restore();
    },
  };
}

const frames = new Map<Character, CrazyFrame[]>();

function getCrazyFrames(character: Character): readonly CrazyFrame[] {
  const cached = frames.get(character);
  if (cached) return cached;
  const track = poses.map(pose => makeFrame(pose, character));
  frames.set(character, track);
  return track;
}

const stepMs = 80;
// Blend into the first beat, leaving just enough time to display its
// exact pose before the second beat. Mirror that brief peak hold on the
// final beat so the exit carries momentum out of pose[3] without stalling.
const entryMs = 100;
const cycleStartMs = entryMs + 20 - stepMs;
const releaseMs = cycleStartMs + stepMs * (poses.length * 5 - 1) + 15;
export const crazyDurationMs = releaseMs + 200;

export function crazyNextFrameIn(ms: number): number {
  if (ms < entryMs) return Math.min(1000 / 60, entryMs - ms);
  if (ms < releaseMs) return Math.min(stepMs - (ms - cycleStartMs) % stepMs, releaseMs - ms);
  return Math.min(1000 / 60, crazyDurationMs - ms);
}

const toBear = new DOMMatrix().translate(121, 90).scale(0.875).translate(-114, -124);
const toScene = bearToScene.multiply(toBear);
const fromBear = toBear.inverse();
const earCenters = [
  [61, 61, 166, 68], [105, 52, 216, 116], [34, 76, 148, 60], [20, 110, 120, 60],
];

export function drawCrazy(ctx: Ctx, character: Character, ms: number, worn: WornHeadphones): HeadHitArea {
  const entering = ms < entryMs;
  const leaving = ms >= releaseMs;
  const p = entering ? ms / entryMs : leaving ? (crazyDurationMs - ms) / (crazyDurationMs - releaseMs) : 1;
  const index = entering ? 0 : leaving ? poses.length - 1 : Math.floor((ms - cycleStartMs) / stepMs) % poses.length;
  // Ease out of the final beat with nonzero launch velocity and a soft idle landing.
  const k = entering ? p : p ** 1.5;
  const frame = p === 1 ? getCrazyFrames(character)[index]
    : transitionFrame(character, poses[index], entering, p, k, fromBear);
  const nod = leaving ? -3.6 * Math.sin(Math.PI * p) * Math.sqrt(p) : 0;
  const scene = nod ? toScene.translate(0, nod) : toScene;
  const [x1, y1, x2, y2] = earCenters[index];
  const head = earPose(character,
    toBear.transformPoint({ x: x1, y: y1 + nod }),
    toBear.transformPoint({ x: x2, y: y2 + nod }), k);
  return drawWithHeadphones(ctx, character, worn, head, scene, frame.body, frame.draw, frame.drawOverEarPods);
}
