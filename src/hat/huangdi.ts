import {
  ink, HAT_CX, planPlate, type Plate, HAT_CAMERA, planPoint, planRect, plateHalfWidth, Strand, beadRow, BeadRowStyle, drawBeadRow, cachedGeo,
  type HatDef,
} from './geometry';

/** 表情包那顶：投影半宽 33.5（总宽 67）。 */
const HD_PLATE_W = plateHalfWidth(33.5);

/** 配色：照表情包的红色小冕冠——板顶亮红、断面与冠武下沿深红，
 *  顶饰黄熊与金珠同一色系（珠略深一档，不和顶饰糊在一起）。
 *  纯红在黑褐色描边（ink）里才跳得出来，所以红选偏暖的珊瑚红。 */
const redPalette = {
  crown: '#face57',
  /** 綖板顶面：亮一档的珊瑚红（受光面）。 */
  board: '#d8564b',
  /** 冠武下沿 / 底边：深红。 */
  boardRim: '#a83f38',
  /** 冠武筒身：比板顶暗半档。 */
  band: '#bf4a40',
  /** 金珠：比顶饰黄深一档。 */
  bead: '#f2bd3f',
};

/* ───────── 皇上帽（huangdi） ───────── */

/**
 * 坐标是「帽子局部」：x=118 正对脸的中线，y 向下。
 * 自上而下：小熊顶 → 綖板（红色薄板）→ 短冠武 → 前后垂旒。
 *
 * 比例（raw，经 HAT_SCALE × extra × hatMatrix 落到熊坐标，×1.416）：
 *   小熊   6.5 .. 27.4   宽 24（≈ 板宽的 0.36），坐在板面靠后
 *   綖板   16 .. 35      平面 48.1×96.2 的长方形，投影后总宽 67、前后缘错位 ±10
 *   冠武   25.5 .. 42    宽 34、露出板下约 7.5，上端被板压住，下端深红收边
 *   旒     38 .. 53.5    前 5 串挂板前缘、后 8 串挂后缘，每串 1 颗金珠
 * 板宽 : 冠武宽 ≈ 1.97；整体宽 67（≈ 耳距的 0.90）。
 */
/** 小熊顶饰：圆头 + 贴头小耳朵，纯黄剪影不画五官（照表情包），坐在板面靠后。 */
const TOPPER_W = 12;
const TOPPER_BOTTOM = 23.6;
const TOPPER_TOP = 9.6;

function huangdiTopperPath(tx: number, dy: number): Path2D {
  const bottom = TOPPER_BOTTOM + dy, top = TOPPER_TOP + dy;
  const path = new Path2D(`
    M ${tx - TOPPER_W} ${bottom}
    C ${tx - TOPPER_W - 1.2} ${top + 5} ${tx - TOPPER_W * 0.62} ${top} ${tx} ${top}
    C ${tx + TOPPER_W * 0.62} ${top} ${tx + TOPPER_W + 1.2} ${top + 5} ${tx + TOPPER_W} ${bottom}
    C ${tx + TOPPER_W * 0.62} ${bottom + 2.2} ${tx - TOPPER_W * 0.62} ${bottom + 2.2} ${tx - TOPPER_W} ${bottom}
    Z
  `);
  for (const dx of [-9.1, 9.1]) {
    const ear = new Path2D();
    ear.ellipse(tx + dx, top + 1.2, 3.7, 3.6, 0, 0, Math.PI * 2);
    path.addPath(ear);
  }
  return path;
}

const PLATE_CY = 25.5;

/** 冠武：短红筒，上端被板压住，下沿一道深红收边，底露圆弧。筒身左右对称，不随 yaw 变。 */
const CROWN_HALF = 17;
const CROWN_TOP_Y = 25.5;
const CROWN_BOTTOM_Y = 37.3;
const CROWN_RY = 3.4;
const socket = new Path2D(`
  M ${HAT_CX - CROWN_HALF} ${CROWN_TOP_Y}
  L ${HAT_CX + CROWN_HALF} ${CROWN_TOP_Y}
  L ${HAT_CX + CROWN_HALF} ${CROWN_BOTTOM_Y}
  C ${HAT_CX + CROWN_HALF} ${CROWN_BOTTOM_Y + CROWN_RY} ${HAT_CX + CROWN_HALF * 0.55} ${CROWN_BOTTOM_Y + CROWN_RY * 1.3} ${HAT_CX} ${CROWN_BOTTOM_Y + CROWN_RY * 1.3}
  C ${HAT_CX - CROWN_HALF * 0.55} ${CROWN_BOTTOM_Y + CROWN_RY * 1.3} ${HAT_CX - CROWN_HALF} ${CROWN_BOTTOM_Y + CROWN_RY} ${HAT_CX - CROWN_HALF} ${CROWN_BOTTOM_Y}
  Z
`);

/**
 * 金珠垂旒：前 5 串、后 8 串，每串 1 颗金珠，分别挂在长方形板的前缘与后缘。
 * 每串等长 14，珠底随板缘一起倾斜（板转头时近侧低）；后旒先画，被冠武/板遮住、只露外侧几串。
 * 后旒的 u 必须关于 0.5 成镜像对（u ↔ 1-u）：朝左露右侧 0.7/0.825/0.95，朝右镜像露左侧 0.3/0.175/0.05。
 */
const BEAD_R = 2.7;
const HD_FRONT_U = [0.1, 0.3, 0.5, 0.7, 0.9];
const HD_BACK_U = [0.05, 0.175, 0.3, 0.425, 0.575, 0.7, 0.825, 0.95];
const HD_STRAND_LEN = 14;
const HD_BEADS: BeadRowStyle = {
  lineWidth: 1.15, beadR: BEAD_R, beadColor: redPalette.bead, beadCount: 1, beadFirst: 0, beadGap: 0, highlight: true,
};

interface HuangdiGeo { board: Plate; front: Strand[]; back: Strand[]; topper: Path2D; topperX: number }

function buildHuangdi(s: number): HuangdiGeo {
  const q = planRect(s, HAT_CX, PLATE_CY, HD_PLATE_W);
  const thickness = 3.2;
  const board = planPlate(q, thickness);
  const front = beadRow(q.fl, q.fr, HD_FRONT_U, thickness, HD_STRAND_LEN);
  const back = beadRow(q.bl, q.br, HD_BACK_U, 1.4, HD_STRAND_LEN);
  // 顶饰坐在板面靠后 1/5 处（沿长轴，Z=-0.4·半宽）：位置整体由投影给，板转它跟着转。
  const [topperX, topperY] = planPoint(HAT_CAMERA, s, HAT_CX, PLATE_CY, 0, -0.4 * HD_PLATE_W);
  const seatY = PLATE_CY - 0.4 * HD_PLATE_W * HAT_CAMERA.rise;
  return { board, front, back, topperX, topper: huangdiTopperPath(topperX, topperY - seatY) };
}

export const huangdiHat: HatDef = {
  bounds: { top: 6, bottom: 56 },
  extraScale: { scale: 1.18, pivotY: 50 },
  draw(ctx: CanvasRenderingContext2D, s: number, drop: number): void {
    const geo = cachedGeo('huangdi', s, buildHuangdi);
    ctx.translate(0, -3);
    ctx.lineJoin = 'round';
    ctx.strokeStyle = ink;
    // 0. 后旒：挂在冠武后面，先画（被冠武、板盖住的部分自然藏起来）。
    drawBeadRow(ctx, geo.back, HD_BEADS, drop);

    // 1. 冠武：红筒，下沿一道深红。
    ctx.lineWidth = 2.8;
    ctx.fillStyle = redPalette.band;
    ctx.fill(socket);
    ctx.save();
    ctx.clip(socket);
    ctx.fillStyle = redPalette.boardRim;
    ctx.fillRect(HAT_CX - CROWN_HALF - 2, CROWN_BOTTOM_Y, CROWN_HALF * 2 + 4, 24);
    ctx.restore();
    ctx.stroke(socket);

    // 2. 板侧与板面共用同一份偏航投影。
    ctx.lineWidth = 2.4;
    ctx.fillStyle = redPalette.boardRim;
    ctx.fill(geo.board.body);
    ctx.stroke(geo.board.body);
    ctx.fillStyle = redPalette.board;
    ctx.fill(geo.board.top);
    ctx.lineWidth = 1.9;
    ctx.stroke(geo.board.top);

    // 3. 前旒：5 串，每串一颗金珠，挂在板前缘。
    drawBeadRow(ctx, geo.front, HD_BEADS, drop);

    // 4. 小熊顶饰：坐在綖板后半，最后画（盖在板上）。表情包里它是纯黄剪影，不画五官。
    ctx.fillStyle = redPalette.crown;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2.8;
    ctx.stroke(geo.topper);
    ctx.fill(geo.topper);
    ctx.save();
    ctx.clip(geo.topper);
    ctx.fillStyle = '#eba33d';
    ctx.fillRect(geo.topperX - 14, 22, 28, 4);
    ctx.fillStyle = '#fff0a0';
    ctx.beginPath();
    ctx.ellipse(geo.topperX - 5, 14, 2.8, 1.4, -0.48, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  },
};
