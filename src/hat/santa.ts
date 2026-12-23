import {
  ink, Pt, PathCmd, ease01, yawPt, mirrorX, mixPt, mirrorCmds, cmdsPath, yawClosed, circlesPath, ballCluster, cachedGeo,
  type HatDef,
} from './geometry';

/* ───────── 圣诞帽 ───────── */

/** 帽身：软锥从头顶左侧立起，向右后方倒伏；正面收成左右对称的软锥，朝右时向左倒伏。 */
const SANTA_CONE_L: PathCmd[] = [
  ['M', 86, 38.5],
  ['C', 87.5, 22, 96.5, 8.5, 113, 5.8],
  ['C', 125, 3.8, 139, 4.8, 149, 11],
  ['C', 155, 15, 160, 19, 162, 24],
  ['C', 157.5, 27.5, 151.5, 27.8, 147.5, 24.8],
  ['C', 143, 21.5, 138, 19.8, 133, 19.8],
  ['C', 142, 21.8, 150, 26, 153.5, 34],
  ['C', 140, 39.5, 106, 42.5, 86, 38.5],
  ['Z'],
];
/** 翻边：一圈蓬松的白绒（一串圆球拼出的云朵轮廓），前沿中段下坠。左→右 8 球，成对 0↔7、1↔6、2↔5、3↔4。 */
const SANTA_TRIM_L: { p: Pt; r: number }[] = [
  { p: [84, 40.5], r: 6.4 }, { p: [93, 43.2], r: 6.9 }, { p: [103.5, 45.2], r: 7.1 }, { p: [115, 46.2], r: 7.3 },
  { p: [126.5, 45.6], r: 7.1 }, { p: [137, 43.6], r: 6.9 }, { p: [146.5, 40.6], r: 6.4 }, { p: [154.5, 37.2], r: 5.6 },
];
/** 帽尖内侧折下来的暗面（弯曲细条）。正面收成中心一小条并淡出。 */
const SANTA_SHADE_L: PathCmd[] = [
  ['M', 133, 19.8],
  ['C', 142, 21.8, 150, 26, 153.5, 34],
  ['C', 150.5, 30.2, 145.5, 26.4, 140, 23.9],
  ['C', 137, 22.6, 134.6, 21.2, 133, 19.8],
  ['Z'],
];

interface SantaGeo {
  cone: Path2D;
  trim: Path2D;
  pom: Path2D;
  shade: Path2D;
  shadeAlpha: number;
  highlightX: number;
  highlightRot: number;
}

function buildSanta(s: number): SantaGeo {
  const n = SANTA_TRIM_L.length;
  const trim = circlesPath(SANTA_TRIM_L.map(({ p, r }, i) => {
    const partner = SANTA_TRIM_L[n - 1 - i];
    const [x, y] = mixPt(s, p, [mirrorX(partner.p[0]), partner.p[1]]);
    const rr = r + (partner.r - r) * (s + 1) / 2;
    return { x, y, rx: rr, ry: rr * 0.96 };
  }));
  // 绒球戴在帽尖上：朝左时在右侧（倒伏的帽尖），正面收到头顶中央，朝右时在左侧。
  const [px, py] = yawPt(s, [165, 24], [120, 6.8]);
  const pom = ballCluster(px, py, [5.6, 5.4], 7, 0.2, [4.8, 4.5], [3.2, 3.1]);
  return {
    cone: yawClosed(s, SANTA_CONE_L),
    trim,
    pom,
    shade: santaShade(s),
    // 暗面淡出：|s|≤0.2 全隐，0.5 时约 0.3，|s|=1 回到 1（正面不剩帽尖的小黑点）。
    shadeAlpha: ease01(Math.max(0, Math.min(1, (Math.abs(s) - 0.2) / 0.8))),
    highlightX: 120 + 20 * s,
    highlightRot: -0.3 * s,
  };
}

/** 帽尖暗面：朝左是原画细条，朝右是镜像，中间随 |s| 收拢（alpha 同步衰减到 0）。 */
function santaShade(s: number): Path2D {
  const k = 0.25 + 0.75 * Math.abs(s);
  const src = s >= 0 ? mirrorCmds(SANTA_SHADE_L) : SANTA_SHADE_L;
  const cmds = src.map(([cmd, ...c]) => {
    const out: PathCmd = [cmd];
    for (let i = 0; i < c.length; i += 2) {
      out.push(120 + (c[i] - 120) * k, 32 + (c[i + 1] - 32) * k);
    }
    return out;
  });
  return cmdsPath(cmds);
}

export const santaHat: HatDef = {
  bounds: { top: 3, bottom: 57 },
  draw(ctx: CanvasRenderingContext2D, s: number): void {
    const geo = cachedGeo('santa', s, buildSanta);
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3.0;
    // 帽身：左前受光、折下来的内侧压暗，再描边。
    ctx.fillStyle = '#d9534f';
    ctx.fill(geo.cone);
    ctx.save();
    ctx.clip(geo.cone);
    ctx.fillStyle = '#e4675d';
    ctx.beginPath();
    ctx.ellipse(geo.highlightX, 21, 2.6, 11, geo.highlightRot, 0, Math.PI * 2);
    ctx.fill();
    if (geo.shadeAlpha > 0.01) {
      ctx.globalAlpha *= geo.shadeAlpha;
      ctx.fillStyle = '#b83c38';
      ctx.fill(geo.shade);
    }
    ctx.restore();
    ctx.stroke(geo.cone);
    // 白绒翻边：圆球拼出的云朵轮廓，双倍线宽描边再填充，只留外沿墨线。
    ctx.lineWidth = 6.0;
    ctx.stroke(geo.trim);
    ctx.fillStyle = '#fff6ec';
    ctx.fill(geo.trim);
    // 绒球
    ctx.lineWidth = 5.6;
    ctx.stroke(geo.pom);
    ctx.fillStyle = '#fff6ec';
    ctx.fill(geo.pom);
  },
};
