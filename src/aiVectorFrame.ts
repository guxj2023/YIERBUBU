import { EARPODS_MODEL_ID, type WornHeadphones } from './accessories';
import { bearToScene, type Character, type HeadHitArea } from './bearScene';
import { clipAboveKeyboard, mix } from './drawUtils';
import { drawWornEarPods } from './earPods';
import { drawHeadphoneBand, drawHeadphoneCups } from './overEarHeadphones';

type Ctx = CanvasRenderingContext2D;

export interface VectorFrame {
  hit: Path2D;
  lx: number;
  ly: number;
  rx: number;
  ry: number;
  draw(ctx: Ctx, earPods?: boolean): void;
  drawOverEarPods?(ctx: Ctx): void;
}

export function oval(x: number, y: number, rx: number, ry = rx, tilt = 0) {
  const path = new Path2D();
  path.ellipse(x, y, rx, ry, tilt, 0, Math.PI * 2);
  path.closePath();
  return path;
}

export function restingEars(character: Character) {
  return {
    leftEar: character === '一二' ? { x: 67, y: 41 } : { x: 66, y: 40 },
    rightEar: { x: 173, y: 40 },
  };
}

// Map resting ears to the current pose. Rigid headbands keep their size.
export function earPose(character: Character, a: DOMPoint, b: DOMPoint, progress = 1) {
  const { leftEar: left, rightEar: right } = restingEars(character);
  const angle = Math.atan2(b.y - a.y, b.x - a.x) - Math.atan2(right.y - left.y, right.x - left.x);
  const span = Math.hypot(b.x - a.x, b.y - a.y) / Math.hypot(right.x - left.x, right.y - left.y);
  const cx = (left.x + right.x) / 2, cy = (left.y + right.y) / 2;
  const pivot = new DOMMatrix()
    .translateSelf(mix(cx, (a.x + b.x) / 2, progress), mix(cy, (a.y + b.y) / 2, progress))
    .rotateSelf(progress * angle * 180 / Math.PI);
  return {
    scaled: pivot.scale(mix(1, span, progress)).translateSelf(-cx, -cy),
    rigid: pivot.translateSelf(-cx, -cy),
  };
}

export function drawWithHeadphones(
  ctx: Ctx, character: Character, worn: WornHeadphones,
  pose: ReturnType<typeof earPose>, sceneMatrix: DOMMatrix, path: Path2D,
  drawBody: (ctx: Ctx, earPods: boolean) => void,
  drawOverEarPods?: (ctx: Ctx) => void,
): HeadHitArea {
  const earPods = worn === EARPODS_MODEL_ID;
  const headInBear = earPods ? pose.scaled : pose.rigid;
  const device = worn && !earPods ? bearToScene.multiply(headInBear) : null;
  const canvas = ctx.getTransform();
  ctx.save();
  clipAboveKeyboard(ctx);
  if (device && worn && worn !== EARPODS_MODEL_ID) {
    ctx.save();
    ctx.transform(device.a, device.b, device.c, device.d, device.e, device.f);
    drawHeadphoneBand(ctx, worn, 0, 0, canvas);
    ctx.restore();
  }
  ctx.save();
  ctx.transform(sceneMatrix.a, sceneMatrix.b, sceneMatrix.c, sceneMatrix.d, sceneMatrix.e, sceneMatrix.f);
  drawBody(ctx, earPods);
  ctx.restore();
  if (earPods) {
    drawWornEarPods(ctx, bearToScene, headInBear, restingEars(character));
    if (drawOverEarPods) {
      ctx.save();
      ctx.transform(sceneMatrix.a, sceneMatrix.b, sceneMatrix.c, sceneMatrix.d, sceneMatrix.e, sceneMatrix.f);
      drawOverEarPods(ctx);
      ctx.restore();
    }
  } else if (device && worn) {
    ctx.transform(device.a, device.b, device.c, device.d, device.e, device.f);
    drawHeadphoneCups(ctx, worn);
  }
  ctx.restore();
  return {
    path, transform: canvas.multiply(sceneMatrix),
    hatSpace: { transform: canvas.multiply(bearToScene).multiplySelf(pose.scaled) },
  };
}

export function drawVectorFrame(ctx: Ctx, character: Character, worn: WornHeadphones,
  frame: VectorFrame, toBear: DOMMatrix, toScene: DOMMatrix): HeadHitArea {
  const pose = earPose(character,
    toBear.transformPoint({ x: frame.lx, y: frame.ly }),
    toBear.transformPoint({ x: frame.rx, y: frame.ry }));
  return drawWithHeadphones(ctx, character, worn, pose, toScene, frame.hit, frame.draw, frame.drawOverEarPods);
}
