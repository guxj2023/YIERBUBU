import { ballCluster, cachedGeo, HAT_CAMERA, ink, pivot, planPoint, type HatDef } from './geometry';

// 不等大的绒边连成整片，两端收窄，中段顺着额头下弯。
const trim = new Path2D(`
  M 80 37
  C 80 31 87 28 93 32
  Q 100 30 106 35
  Q 113 33 119 36
  Q 129 33 134 35
  Q 140 31 147 32
  C 153 28 161 31 161 37
  C 165 44 158 49 152 48
  Q 145 53 138 51
  Q 131 56 123 53
  C 117 57 108 55 104 52
  Q 95 54 90 49
  C 81 50 75 44 80 37 Z
`);
const pom = ballCluster(0, 0, [6.8, 6.5], 7, 0.2, [5.6, 5.4], [4, 3.9]);

function buildSanta(s: number) {
  // 折叠的帽尖搭在右前方。缝口、折痕和翻边都随脸偏航，绒球单独受重力影响。
  const project = (x: number, y: number, depth: number) =>
    planPoint(HAT_CAMERA, s, 120, y - depth * HAT_CAMERA.rise, x - 120, depth);
  const [x, y] = project(163, 28, 32);
  const [fold, foldY] = project(135, 17, 32);
  const [peak] = project(126, 0, 16);
  const [rimX, rimY] = project(120, 42, 14);
  const [rightX, rightY] = project(160, 42, 14);
  const rimAngle = Math.atan2(rightY - rimY, rightX - rimX);
  const light = project(103, 16, 19);
  const cone = new Path2D(`
    M 85 40
    C 87 17 100 0 ${peak} 0
    C ${x - 17} 0 ${x - 3} 9 ${x + 2} ${y}
    Q ${x} ${y + 5} ${x - 5} ${y + 2}
    Q ${x - 8} 32 155 40
    Q 120 50 85 40 Z
  `);
  const shadow = new Path2D(`
    M ${fold - 12} ${foldY - 2}
    Q ${x - 15} 12 ${x} ${y + 5}
    L 157 40 Q ${fold + 10} 23 ${fold - 12} ${foldY - 2} Z
  `);
  const crease = new Path2D(`M ${fold} ${foldY} Q ${x - 13} ${foldY} ${x - 3} ${y + 3}`);
  return { cone, shadow, crease, x, y, rimX, rimY, rimAngle, light };
}

export const santaHat: HatDef = {
  bounds: { top: -2, bottom: 58 },
  draw(ctx, s, drop) {
    const { cone, shadow, crease, x, y, rimX, rimY, rimAngle, light } = cachedGeo('santa', s, buildSanta);
    ctx.lineJoin = 'round';
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3;
    ctx.fillStyle = '#df5143';
    ctx.fill(cone);
    ctx.save();
    ctx.clip(cone);
    ctx.fillStyle = '#b93736';
    ctx.fill(shadow);
    ctx.lineCap = 'round';
    ctx.lineWidth = 2;
    ctx.stroke(crease);
    ctx.fillStyle = '#fa7960';
    ctx.beginPath();
    ctx.ellipse(...light, 3, 10, 0.76, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.stroke(cone);

    ctx.save();
    ctx.translate(rimX - 120, rimY - 42);
    pivot(ctx, 120, 42, rimAngle);
    ctx.fillStyle = '#fff6e5';
    ctx.fill(trim);
    ctx.stroke(trim);
    ctx.restore();

    ctx.translate(x, y);
    ctx.rotate(drop * 0.72);
    ctx.translate(0, 7);
    ctx.lineWidth = 5.6;
    ctx.stroke(pom);
    ctx.fillStyle = '#fff6e5';
    ctx.fill(pom);
  },
};
