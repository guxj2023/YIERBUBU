import {
  ink, pivot, HAT_CX, ptStr, HAT_CAMERA, planPoint, planRect, plateHalfWidth, Strand, beadRow, BeadRowStyle, drawBeadRow, cachedGeo,
  type HatDef,
} from './geometry';

/** 实物那顶：投影半宽 30.4（乘 extra 1.3 后和表情包同宽）。 */
const MIAN_PLATE_W = plateHalfWidth(30.4);

/* ───────── 帝王帽（mian） ───────── */

/** 配色：实物九旒冕是「玄表纁里」——黑是识别色，红只出现在板底和朱缨上。
 *  纯黑在深色桌面上会糊成一团，所以黑用略偏紫的墨色。
 *  三档明度必须拉开：板是顶面（受光、最亮）、筒是侧面（背光、最暗）、断面是红。 */
const mianPalette = {
  /** 綖板顶面（玄表）：受光面，最亮的一档紫黑。 */
  board: '#514c60',
  /** 綖板前缘断面（纁里露出的那条）：暗红。 */
  boardEdge: '#cc5143',
  /** 冠武筒身：背光面，最暗，衬出板是压在它上面的。 */
  band: '#342e40',
};

/**
 * 帝王帽（mian）的几何。坐标是「帽子局部」：x=118 正对脸的中线，y 向下。
 * 自上而下：綖板（玄黑顶面 + 纁红前缘断面）→ 冠武 → 板前垂旒。顶面素净，不放任何顶饰。
 * 綖板和表情包是同一块「俯视长方形（长:宽=2:1）」，共用 planRect 的偏航/俯角；
 * 这里只多一圈 7 厚的断面和微微前凸的前缘弧（「前圆后方」），尺寸按 extra 1.3 配平。
 *   綖板   11 .. 36      投影后总宽 60.8（×1.3 后 ≈ 表情包的 67×1.18），断面 7
 *   冠武   29 .. 51.2    宽 32.8、只露出板下约 13（短冠，上端被板压住，下端露圆弧底），黑漆金边
 *   旒     37.6 .. 59    前后各 5 串 × 5 颗，垂到冠武底沿下
 *   玉衡/玄紞/充耳       玉衡两端从板侧探出（黄玉帽），黑丝绳等长垂到耳旁，系黄玉充耳
 */
const MIAN_PLATE_CY = 20.2;
const MIAN_SECTION = 7;
/** 前缘弧中点比两端低多少（raw）。 */
const MIAN_FRONT_BOW = 2.4;

/** 冠武：皂纱黑漆圆筒，上端被綖板压住，下端露出圆弧底。左右对称，不随 yaw 变。 */
const MIAN_CROWN_HALF = 16.4;
const MIAN_CROWN_TOP_Y = 29;
const MIAN_CROWN_BOTTOM_Y = 46;
const MIAN_CROWN_RY = 4.0;
const mianSocket = new Path2D(`
  M ${HAT_CX - MIAN_CROWN_HALF} ${MIAN_CROWN_TOP_Y}
  C ${HAT_CX - MIAN_CROWN_HALF} ${MIAN_CROWN_TOP_Y + MIAN_CROWN_RY} ${HAT_CX - MIAN_CROWN_HALF * 0.55} ${MIAN_CROWN_TOP_Y + MIAN_CROWN_RY * 1.3} ${HAT_CX} ${MIAN_CROWN_TOP_Y + MIAN_CROWN_RY * 1.3}
  C ${HAT_CX + MIAN_CROWN_HALF * 0.55} ${MIAN_CROWN_TOP_Y + MIAN_CROWN_RY * 1.3} ${HAT_CX + MIAN_CROWN_HALF} ${MIAN_CROWN_TOP_Y + MIAN_CROWN_RY} ${HAT_CX + MIAN_CROWN_HALF} ${MIAN_CROWN_TOP_Y}
  L ${HAT_CX + MIAN_CROWN_HALF} ${MIAN_CROWN_BOTTOM_Y}
  C ${HAT_CX + MIAN_CROWN_HALF} ${MIAN_CROWN_BOTTOM_Y + MIAN_CROWN_RY} ${HAT_CX + MIAN_CROWN_HALF * 0.55} ${MIAN_CROWN_BOTTOM_Y + MIAN_CROWN_RY * 1.3} ${HAT_CX} ${MIAN_CROWN_BOTTOM_Y + MIAN_CROWN_RY * 1.3}
  C ${HAT_CX - MIAN_CROWN_HALF * 0.55} ${MIAN_CROWN_BOTTOM_Y + MIAN_CROWN_RY * 1.3} ${HAT_CX - MIAN_CROWN_HALF} ${MIAN_CROWN_BOTTOM_Y + MIAN_CROWN_RY} ${HAT_CX - MIAN_CROWN_HALF} ${MIAN_CROWN_BOTTOM_Y}
  Z
`);

/** 冠武下沿的金边（贴底弧内侧的金线）。 */
const mianHem = new Path2D(`
  M ${HAT_CX - MIAN_CROWN_HALF} ${MIAN_CROWN_BOTTOM_Y - 1.9}
  C ${HAT_CX - MIAN_CROWN_HALF} ${MIAN_CROWN_BOTTOM_Y + MIAN_CROWN_RY - 1.9} ${HAT_CX - MIAN_CROWN_HALF * 0.55} ${MIAN_CROWN_BOTTOM_Y + MIAN_CROWN_RY * 1.3 - 1.9} ${HAT_CX} ${MIAN_CROWN_BOTTOM_Y + MIAN_CROWN_RY * 1.3 - 1.9}
  C ${HAT_CX + MIAN_CROWN_HALF * 0.55} ${MIAN_CROWN_BOTTOM_Y + MIAN_CROWN_RY * 1.3 - 1.9} ${HAT_CX + MIAN_CROWN_HALF} ${MIAN_CROWN_BOTTOM_Y + MIAN_CROWN_RY - 1.9} ${HAT_CX + MIAN_CROWN_HALF} ${MIAN_CROWN_BOTTOM_Y - 1.9}
`);

// 两排共用串距和垂长，后排用背光色，避免与前排、耳机争抢轮廓。
const JADE = ['#ffd369', '#fff1d9', '#68c7ad', '#ef7862', '#a5aed7'];
const BACK_JADE = ['#c39958', '#dfcdb8', '#619e92', '#bd6559', '#8689a9'];
const MIAN_LIU_U = [0.12, 0.31, 0.5, 0.69, 0.88];
const MIAN_BEADS: BeadRowStyle = {
  lineWidth: 0.9, beadR: 1.78, beadColor: (_, b) => JADE[b],
  beadCount: JADE.length, beadFirst: 2.6, beadGap: 4.35,
};
const BACK_BEADS: BeadRowStyle = {
  ...MIAN_BEADS, lineWidth: 0.8, beadR: 1.55, beadColor: (_, b) => BACK_JADE[b],
};
const MIAN_BEAD_LEN = MIAN_BEADS.beadFirst + (JADE.length - 1) * MIAN_BEADS.beadGap;

interface MianGeo {
  shape: Path2D;
  top: Path2D;
  liu: Strand[];
  back: Strand[];
  /** 玄紞 + 充耳：从板侧（玉衡两端）垂到耳旁的丝绳与黄玉坠。 */
  dan: { x: number; y0: number; y1: number }[];
}

function buildMian(s: number): MianGeo {
  const q = planRect(s, HAT_CX, MIAN_PLATE_CY, MIAN_PLATE_W);
  const sec = MIAN_SECTION;
  const ctrlY = q.frontY + MIAN_FRONT_BOW;
  // 外轮廓 = 顶面 + 前缘断面（断面只露在板正面那一截），玄黑顶面随后盖上去。
  const shape = new Path2D(`
    M ${ptStr(q.bl)}
    L ${ptStr(q.br)}
    L ${ptStr(q.fr)}
    L ${q.fr[0]} ${q.fr[1] + sec}
    Q ${q.midX} ${ctrlY + sec} ${q.fl[0]} ${q.fl[1] + sec}
    L ${ptStr(q.fl)}
    Z
  `);
  const top = new Path2D(`
    M ${ptStr(q.bl)}
    L ${ptStr(q.br)}
    L ${ptStr(q.fr)}
    Q ${q.midX} ${ctrlY} ${ptStr(q.fl)}
    Z
  `);
  const liu = beadRow(q.fl, q.fr, MIAN_LIU_U, sec - 0.6, MIAN_BEAD_LEN, MIAN_FRONT_BOW);
  const back = beadRow(q.bl, q.br, MIAN_LIU_U, 1.4, MIAN_BEAD_LEN);
  // 玉衡横贯冠武两侧、两端在板侧下方；玄紞从两端孔垂直垂下（等长），末端系黄玉充耳。
  const dan = [-1, 1].map((side) => {
    const [x, y] = planPoint(HAT_CAMERA, s, HAT_CX, MIAN_PLATE_CY, side * (MIAN_PLATE_W + 5 + 7 * Math.abs(s)), 0);
    const y0 = y + sec - 0.6;
    return { x, y0, y1: y0 + 14 };
  });
  return { shape, top, liu, back, dan };
}

export const mianHat: HatDef = {
  bounds: { top: 8, bottom: 56 },
  extraScale: { scale: 1.3, pivotY: 50 },
  draw(ctx: CanvasRenderingContext2D, s: number, drop: number): void {
    const geo = cachedGeo('mian', s, buildMian);
    ctx.translate(0, -3);
    ctx.lineJoin = 'round';
    // 后旒在冠武和綖板之后，转头时只从远侧露出。
    ctx.strokeStyle = ink;
    drawBeadRow(ctx, geo.back, BACK_BEADS, drop);
    // 1. 冠武：竹篾胎黑漆圆筒，镶金边；底弧内侧一道金线。
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3.6;
    ctx.fillStyle = mianPalette.band;
    ctx.fill(mianSocket);
    ctx.save();
    ctx.clip(mianSocket);
    ctx.strokeStyle = '#d9a441';
    ctx.lineWidth = 1.6;
    ctx.stroke(mianHem);
    ctx.restore();
    ctx.stroke(mianSocket);
    // 1b. 玄紞（黑丝绳）+ 充耳（黄玉坠）：从板侧下方挂到耳旁，等长垂落；先画，再被板/前旒压住上端。
    const [left, right] = geo.dan;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(left.x, left.y0);
    ctx.lineTo(right.x, right.y0);
    ctx.stroke();
    for (const { x, y0, y1 } of geo.dan) {
      ctx.save();
      pivot(ctx, x, y0, drop);
      ctx.strokeStyle = '#2f2622';
      ctx.lineWidth = 1.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x, y0);
      ctx.lineTo(x, y1);
      ctx.stroke();
      ctx.fillStyle = '#aebf85';
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.ellipse(x, y0 + 0.4, 1.9, 1.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#d8d19a';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(x, y1 + 2.8, 2.3, 3.2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#f3eec6';
      ctx.beginPath();
      ctx.ellipse(x - 0.7, y1 + 1.9, 0.7, 0.9, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.strokeStyle = ink;
    ctx.lineCap = 'butt';
    ctx.lineWidth = 3.6;

    // 2. 綖板：整块先按断面纁红填 + 描外轮廓，顶面玄黑再盖上去。
    ctx.fillStyle = mianPalette.boardEdge;
    ctx.fill(geo.shape);
    ctx.fillStyle = mianPalette.board;
    ctx.fill(geo.top);
    ctx.stroke(geo.shape);
    ctx.lineWidth = 0.95;
    ctx.strokeStyle = '#f0c26c';
    ctx.stroke(geo.top);
    // 3. 前旒：五色玉珠串，从断面下沿垂下（旒的功能就是「目不斜视」）。
    ctx.strokeStyle = ink;
    drawBeadRow(ctx, geo.liu, MIAN_BEADS, drop);
  },
};
