import {
  ink, ptStr, yawClosed, HAT_CAMERA, planPoint, planRect, planPlate, cachedGeo,
  type HatDef, type PathCmd,
} from './geometry';

// 方板斜戴，略增俯角，让板面和厚度在小尺寸下仍然分明。
const camera = { ...HAT_CAMERA, rise: 0.265, aspect: 1, spin: Math.PI / 4 };
const base: PathCmd[] = [
  ['M', 95, 30], ['L', 145, 30], ['L', 144, 39.5],
  ['C', 143.5, 45.5, 137, 48.6, 120, 48.6],
  ['C', 103, 48.6, 96.5, 45.5, 96, 39.5], ['Z'],
];
const fringe = new Path2D('M -2 25 Q -3 31 -6 36 Q -5 38 -2 37 Q 0 40 2 37 Q 5 38 6 36 Q 3 31 2 25 Z');
const thread = new Path2D('M -0.8 30 Q -1 33 -2 36 M 0.8 30 Q 1 33 2 36');
const rope = new Path2D('M 0 0 C 2.5 6 -1 14 0 23');

function buildGraduation(s: number) {
  const w = 36;
  const plate = planPlate(planRect(s, 120, 23, w, camera), 6);
  const project = (x: number, z: number) => planPoint(camera, s, 120, 23, x, z);
  const hook = project(w, -0.72 * w);
  const cord = new Path2D('M 120 23 C ' + ptStr(project(22, -5)) + ' ' +
    ptStr(project(30, -22)) + ' ' + ptStr(hook));
  return { base: yawClosed(s, base), plate, cord, hook };
}

export const graduationHat: HatDef = {
  bounds: { top: 7, bottom: 68 },
  draw(ctx, s, drop) {
    const { base, plate, cord, hook } = cachedGeo('graduation', s, buildGraduation);
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3;
    ctx.fillStyle = '#36344c';
    ctx.fill(base);
    ctx.stroke(base);
    ctx.fillStyle = '#302c40';
    ctx.fill(plate.body);
    ctx.stroke(plate.body);
    ctx.fillStyle = '#55556e';
    ctx.fill(plate.top);
    ctx.stroke(plate.top);

    // 板上绳随帽板转，板外的穗子以同一个投影挂点为原点。
    for (const [color, width] of [[ink, 4.4], ['#ffca54', 2.2]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke(cord);
      ctx.save();
      ctx.translate(...hook);
      ctx.rotate(drop);
      ctx.stroke(rope);
      ctx.restore();
    }
    ctx.strokeStyle = ink;
    ctx.fillStyle = '#ffca54';
    ctx.beginPath();
    ctx.arc(120, 23, 3.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.translate(...hook);
    ctx.rotate(drop);
    ctx.fill(fringe);
    ctx.stroke(fringe);
    ctx.beginPath();
    ctx.arc(0, 24, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = '#ef9950';
    ctx.fill();
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.stroke(thread);
  },
};
