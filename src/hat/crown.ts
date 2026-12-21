import {
  ink, Pt, PathCmd, mirrorX, mixPt, yawClosed, cachedGeo,
  type HatDef,
} from './geometry';

/* ───────── 皇冠 ───────── */

/**
 * 冠体：筒身绕头一圈，四个尖角按圆柱透视画——左右外侧两角略收、略低，
 * 尖角之间是向下的弧谷。
 */
const CROWN_BODY_L: PathCmd[] = [
  ['M', 85.5, 34.5],
  ['Q', 85, 21.5, 88.5, 10.8],
  ['Q', 89.8, 8.2, 91.6, 10.9],
  ['Q', 95.2, 18.3, 99.2, 26],
  ['Q', 104.6, 20, 108.6, 6.5],
  ['Q', 109.8, 3.8, 111.3, 6.6],
  ['Q', 115.6, 16, 120, 21.8],
  ['Q', 125, 15.2, 131.4, 5.2],
  ['Q', 132.8, 2.7, 134.3, 5.3],
  ['Q', 138.5, 15.8, 141.5, 26],
  ['Q', 146.2, 18.3, 150.5, 10.9],
  ['Q', 152.2, 8.4, 153.3, 10.9],
  ['Q', 155.6, 21.5, 154.5, 34.5],
  ['Z'],
];
/** 冠带：绕头一圈的箍，上下边都随俯视下坠；朝左时整体左低右高（原画）。 */
const CROWN_BAND_L: PathCmd[] = [
  ['M', 85, 33.5],
  ['C', 95, 38.3, 144, 37.8, 155, 31.8],
  ['L', 155.2, 37.5],
  ['C', 155.3, 42.5, 152, 46.3, 147, 47.2],
  ['C', 133, 49.3, 103, 49.5, 91.5, 47.6],
  ['C', 87, 46.8, 84.7, 43, 85, 38],
  ['Z'],
];
/** 宝石沿冠带弧线排（左右对称，y 随 x 成抛物线）。 */
const crownJewels = [92.5, 106, 120, 134, 147.5].map((x) => ({ x, y: 43.3 - 0.0055 * (x - 120) ** 2 }));
/** 尖角上的金珠（原画四点，左右成对：0↔3、1↔2）。 */
const CROWN_PEARLS_L: Pt[] = [[90.3, 9.0], [109.9, 5.3], [133, 4.5], [152.2, 9.7]];

interface CrownGeo {
  body: Path2D;
  band: Path2D;
  pearls: [number, number][];
  highlightX: number;
  highlightRot: number;
  bandLightX: number;
  bandLightRot: number;
}

function buildCrown(s: number): CrownGeo {
  const n = CROWN_PEARLS_L.length;
  return {
    body: yawClosed(s, CROWN_BODY_L),
    band: yawClosed(s, CROWN_BAND_L),
    pearls: CROWN_PEARLS_L.map((L, i) => {
      const partner = CROWN_PEARLS_L[n - 1 - i];
      return mixPt(s, L, [mirrorX(partner[0]), partner[1]]);
    }),
    // 受光面在左上（朝左 3/4）；转正面时居中，朝右时补到右边。
    highlightX: 120 + 23 * s,
    highlightRot: -0.2 * s,
    bandLightX: 120 + 3 * s,
    bandLightRot: 0.03 * s,
  };
}

export const crownHat: HatDef = {
  bounds: { top: 0, bottom: 50 },
  draw(ctx: CanvasRenderingContext2D, s: number): void {
    const geo = cachedGeo('crown', s, buildCrown);
    // 冠体：金黄，右后侧压暗、左侧留一道受光；尖角带金珠，冠带压在下缘。
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3.0;
    const gold = ctx.createLinearGradient(86, 0, 156, 0);
    gold.addColorStop(0, '#f6c856');
    gold.addColorStop(0.45, '#f2c14e');
    gold.addColorStop(0.72, '#e3ae45');
    gold.addColorStop(1, '#cf9a3c');
    ctx.fillStyle = gold;
    ctx.fill(geo.body);
    ctx.save();
    ctx.clip(geo.body);
    ctx.fillStyle = '#ffe07a';
    ctx.beginPath();
    ctx.ellipse(geo.highlightX, 21, 2.8, 9, geo.highlightRot, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.stroke(geo.body);
    for (const [x, y] of geo.pearls) {
      ctx.fillStyle = '#fdf3d0';
      ctx.beginPath();
      ctx.arc(x, y, 3.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    // 冠带：上沿亮一档，宝石按弧线排。
    ctx.fillStyle = '#d9a441';
    ctx.fill(geo.band);
    ctx.save();
    ctx.clip(geo.band);
    ctx.fillStyle = '#f4c65c';
    ctx.beginPath();
    ctx.ellipse(geo.bandLightX, 34.2, 28, 2.0, geo.bandLightRot, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.stroke(geo.band);
    for (const { x, y } of crownJewels) {
      ctx.fillStyle = x === 120 ? '#e0524a' : '#fdf3d0';
      ctx.beginPath();
      ctx.arc(x, y, x === 120 ? 3.6 : 3.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  },
};
