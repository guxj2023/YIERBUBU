/**
 * 帽子。纯叠加层，不参与角色骨架。
 *
 * 坐标系和脸一样：头部局部坐标，中心约 (120, 84)，头顶 y≈25，耳朵中心 y=40
 * 半径 16.5，左耳 x=69、右耳 x=175。调用方传 headHitArea.transform
 * （它已经是「头部局部 → 画布像素」的完整矩阵），帽子就跟头一起动。
 *
 * 传入定位信息时使用画布像素坐标，省略时沿用当前头部局部坐标。
 *
 * 帽子的 yaw 是连续的 [-1, 1]：
 *   -1  朝左 3/4（原画，熊的默认朝向：左角压低、右角抬高）
 *    0  正面（左右对称、板放平、垂旒分到两边）
 *   +1  朝右 3/4（原画的镜像）
 * 熊的脸朝右时有多种幅度（打字转头是 head morph 连续变化，facing 还有 center/right），
 * 帽子不再只做「翻/不翻」的二元切换：每个 yaw 档位都按同一套 3/4 透视几何现场生成，
 * 按 1/32 步长缓存 Path2D，稳态不产生新路径。
 *
 * 两顶冕冠：
 *   huangdi  皇上帽 —— 表情包里的红色小冕冠（无五官黄熊顶饰 + 红 2:1 长方形綖板 + 短红冠武 + 前 5 串/后 8 串金珠旒）
 *   mian     帝王帽 —— 取意明代九旒冕（玄表纁里的窄长綖板、无顶饰 + 黑漆金边冠武 + 前后各 5 串 × 5 颗五色玉珠，
 *                      配玉衡、玄紞、充耳）
 *
 * 几何分两层，新增帽子按件归位：
 *   1) 投影层（HatCamera / planRect / planPlate / beadRow / drawBeadRow / circlesPath / ballCluster）
 *      刚体和平面件都用它：冕冠 2:1 长方形綖板（共用 HAT_CAMERA）、学士帽 45° 斜戴方板
 *      （覆盖相机 GRAD_CAMERA）、前后垂旒、绒球与云朵翻边。
 *      **板上的固定件（顶饰、流苏挂点、垂旒）一律从俯视平面坐标用 planPoint/planRect 投影**，
 *      不能直接用 yawPath 做左右镜像插值——那会让头往右转、挂件反往左扫。
 *   2) 软布轮廓（冠武、毛线帽身/翻边、皇冠筒身、圣诞帽与魔法帽的锥身）
 *      没有严格刚体透视可拟合，保留各家手绘锚点 + yawClosed / revMirrorClosed 插值，
 *      但共用同一个 yaw 参数、同样的 s=-1 原画 / s=0 对称 / s=+1 镜像约定，以及同一份 1/32 缓存。
 *      圣诞帽按同一台相机投影右前方的折叠帽尖，绒球沿缝口下垂，转头时不跨过中线。
 */

import { hangingAngle, HAT_PIVOT_X, HAT_PIVOT_Y, HAT_SCALE, type HatId, type HatDef } from './geometry';
import { huangdiHat } from './huangdi';
import { mianHat } from './mian';
import { beanieHat } from './beanie';
import { crownHat } from './crown';
import { graduationHat } from './graduation';
import { santaHat } from './santa';
import { wizardHat } from './wizard';
import { magicianHat } from './magician';

export { isHat } from './geometry';
export type { HatId } from './geometry';

/**
 * 熊局部坐标里头部的包围盒（含耳朵）。帽子的坐标就是按它画的，
 * 所以它也是把帽子映射到别的坐标系时的基准。
 */
const REFERENCE_HEAD: HeadBox = { cx: 118, w: 146, top: 23.4 };

interface HeadBox {
  cx: number;
  w: number;
  /** 顶边 y。帽子坐在头顶，所以用它对齐，不用中心。 */
  top: number;
}

const boxCache = new WeakMap<Path2D, HeadBox>();

/**
 * 量一个 Path2D 的包围盒。Path2D 没有 bbox API，栅格化一次量，结果按路径对象缓存。
 *
 * 揉脸每帧都新建一个 Path2D（头型跟着爪子变形），按对象缓存等于每帧回读一次
 * 整张画布 —— 只在揉脸那两秒里发生，可以接受。
 * 不能加时间节流：节流会让「没缓存的新路径」复用别的路径的框，帽子直接飞走。
 */
function pathBox(path: Path2D): HeadBox {
  const cached = boxCache.get(path);
  if (cached) return cached;
  const S = 0.5;
  const size = 640;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  if (!g) return REFERENCE_HEAD;
  g.scale(S, S);
  g.fill(path);
  const data = g.getImageData(0, 0, size, size).data;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (data[(y * size + x) * 4 + 3] > 16) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (!Number.isFinite(x0)) return REFERENCE_HEAD;
  const box: HeadBox = {
    cx: (x0 + x1) / 2 / S,
    w: (x1 - x0) / S,
    top: y0 / S,
  };
  boxCache.set(path, box);
  return box;
}

export interface HatSpace {
  readonly transform: DOMMatrix;
  /** 已按双耳定位时省略。只有轮廓的动作需要按头顶和宽度对齐。 */
  readonly path?: Path2D;
}

function hatMatrix({ transform: anchor, path: headPath }: HatSpace): DOMMatrix {
  if (!headPath) return anchor;
  const box = pathBox(headPath);
  // 对齐「顶边 + 中心 x」，缩放只看宽度。
  //
  // 不用包围盒中心、也不用高度：揉脸时脸颊被爪子推出去，包围盒的下沿和中心都会
  // 跟着跑，帽子就会被拽着往下掉。帽子是坐在头顶的，头下半截变形不该带动它。
  const scale = box.w / REFERENCE_HEAD.w;
  return anchor.multiply(new DOMMatrix()
    .translateSelf(box.cx, box.top)
    .scaleSelf(scale, scale)
    .translateSelf(-REFERENCE_HEAD.cx, -REFERENCE_HEAD.top));
}

/**
 * 下面这些手绘锚点的帽子共用同一套「3/4 朝左 + 镜头略俯视」的画法：
 *   · 镜头在头顶上方，所以绕头的圆环（帽箍、翻边）前沿中段下坠、两端翘起，
 *     并且左端（近侧）比右端（远侧）略低一点（朝左的 3/4）。
 *   · 宽度都压过耳朵内沿（耳内侧 85.5 / 158.5），耳朵从两侧露出来。
 *   · 描边统一 ink、raw 线宽 3.0（乘 HAT_SCALE 1.2 = 3.6，和身体描边同粗）。
 *   · 对称帽型给出 yaw=-1（原画）、yaw=0（正面，左右对称）、yaw=+1（原画镜像）三个锚。
 */

/** 每种帽子的登记：边界、单独放大（乘在 HAT_SCALE 上）、绘制函数（内部自己取缓存的几何）。 */
const HAT_DEFS: Record<HatId, HatDef> = {
  none: { bounds: { top: 0, bottom: 0 }, draw() {} },
  huangdi: huangdiHat,
  mian: mianHat,
  beanie: beanieHat,
  crown: crownHat,
  graduation: graduationHat,
  santa: santaHat,
  wizard: wizardHat,
  magician: magicianHat,
};

export function drawHat(
  ctx: CanvasRenderingContext2D,
  hat: HatId,
  yaw = -1,
  space?: HatSpace,
): void {
  if (hat === 'none') return;
  const anchor = space && hatMatrix(space);
  if (anchor && !hatVisible(anchor, hat, ctx.canvas.height)) return;
  const s = yaw < -1 ? -1 : yaw > 1 ? 1 : yaw;
  ctx.save();
  if (anchor) ctx.setTransform(anchor);
  // 整体定位：以两耳中点为轴缩放平移，调这里不改各帽子的路径。
  ctx.translate(HAT_PIVOT_X, HAT_PIVOT_Y);
  ctx.scale(HAT_SCALE, HAT_SCALE);
  ctx.translate(-HAT_PIVOT_X, -HAT_PIVOT_Y);
  // 个别帽子再放大一次，锚在它自己的下沿。
  const extra = HAT_DEFS[hat].extraScale;
  if (extra) {
    ctx.translate(HAT_PIVOT_X, extra.pivotY);
    ctx.scale(extra.scale, extra.scale);
    ctx.translate(-HAT_PIVOT_X, -extra.pivotY);
  }
  HAT_DEFS[hat].draw(ctx, s, hangingAngle(anchor ?? ctx.getTransform()));
  ctx.restore();
}

/** 帽子某个边界点换算到头部局部坐标（含整体缩放和平移）。 */
function hatEdgeY(hat: HatId, edge: 'top' | 'bottom'): number {
  const def = HAT_DEFS[hat];
  const y = def.bounds[edge];
  const pivot = HAT_PIVOT_Y;
  const scaled = pivot + (y - pivot) * HAT_SCALE;
  // 单独放大的帽子要和 drawHat 里那一步对齐，否则「露出多少」的判断会偏。
  const extra = def.extraScale;
  return extra ? extra.pivotY + (scaled - extra.pivotY) * extra.scale : scaled;
}

// 帽子露出不足一半时隐藏。
function hatVisible(anchor: DOMMatrix, hat: HatId, height: number): boolean {
  const top = anchor.transformPoint({ x: HAT_PIVOT_X, y: hatEdgeY(hat, 'top') }).y;
  const bottom = anchor.transformPoint({ x: HAT_PIVOT_X, y: hatEdgeY(hat, 'bottom') }).y;
  return bottom <= top || Math.min(bottom, height) - Math.max(top, 0) >= (bottom - top) / 2;
}
