/**
 * 帽子几何公共层：yaw 参数化工具、投影相机与平面基元、排珠、圆形簇与几何缓存。
 * 各顶帽子的绘制在自己的文件里，index.ts 汇总成 HAT_DEFS 登记表。
 */
export type HatId = 'none' | 'huangdi' | 'mian' | 'beanie' | 'crown' | 'graduation' | 'santa' | 'wizard' | 'magician';

/** 白名单。对端发来的 hat 先过这里，不认识就当没戴。 */
export const HATS: readonly HatId[] = ['none', 'huangdi', 'mian', 'beanie', 'crown', 'graduation', 'santa', 'wizard', 'magician'] as const;

export function isHat(value: unknown): value is HatId {
  return typeof value === 'string' && (HATS as readonly string[]).includes(value);
}

/** 统一描边色。 */
export const ink = '#50342a';

/** 帽子整体的落位与大小。两耳中点是轴，改这三个数就能把帽子挪到合适位置。 */
export const HAT_PIVOT_X = 120;
export const HAT_PIVOT_Y = 40;
export const HAT_SCALE = 1.2;

/** 单顶帽子的登记项：边界、单独放大（乘在 HAT_SCALE 上）、绘制函数。 */
export interface HatDef {
  bounds: { top: number; bottom: number };
  /** 单独放大一档，锚在 pivotY（帽筒下沿）。 */
  extraScale?: { scale: number; pivotY: number };
  /** s 是钳到 [-1, 1] 的 yaw；几何自己按 yaw 档位取缓存。 */
  draw(ctx: CanvasRenderingContext2D, s: number): void;
}

/* ───────── yaw 的参数化工具 ───────── */

export type Pt = readonly [number, number];
/** 路径命令：['M'|'L'|'Q'|'C'|'Z', ...坐标]。 */
export type PathCmd = [cmd: string, ...coords: number[]];

export const HAT_CX = 118;
export const fmt = (v: number): string => v.toFixed(2);
export const ptStr = (p: ArrayLike<number>): string => `${fmt(p[0])} ${fmt(p[1])}`;
export const ease01 = (t: number): number => t * t * (3 - 2 * t);

/** 三段插值：s=-1 → L（朝左 3/4 原画）、s=0 → F（正面）、s=+1 → R。两端导数为 0，过正面不折角。 */
export function yaw3(s: number, L: number, F: number, R: number): number {
  return s < 0 ? L + (F - L) * ease01(1 + s) : F + (R - F) * ease01(s);
}

/** 点的三段 yaw 插值；R 缺省取 L 关于帽子中线（HAT_PIVOT_X）的镜像。 */
export function yawPt(s: number, L: Pt, F: Pt, R?: Pt): [number, number] {
  const rx = R ? R[0] : 2 * HAT_PIVOT_X - L[0];
  const ry = R ? R[1] : L[1];
  return [yaw3(s, L[0], F[0], rx), yaw3(s, L[1], F[1], ry)];
}

export const mirrorX = (x: number): number => 2 * HAT_PIVOT_X - x;

/** 逐点 L→R 线性插值（配对好的点用：L 在朝左原画的位置，R 是它在朝右镜像里的对应点）。 */
export function mixPt(s: number, L: Pt, R: Pt): [number, number] {
  const t = (s + 1) / 2;
  return [L[0] + (R[0] - L[0]) * t, L[1] + (R[1] - L[1]) * t];
}

/** 逐点镜像（开路径 / 饰物用）。 */
export function mirrorCmds(cmds: readonly PathCmd[]): PathCmd[] {
  return cmds.map(([cmd, ...c]) => {
    const out: PathCmd = [cmd];
    for (let i = 0; i < c.length; i += 2) out.push(mirrorX(c[i]), c[i + 1]);
    return out;
  });
}

/**
 * 闭合轮廓的「对侧镜像」：把 L 的描边方向反过来、从最后一个拐点起步、再左右镜像。
 * 这样每一项坐标和 L 的左右同侧对应点配对（左边永远配左边的镜像），
 * 逐点从 L 插到它时不会在半路塌成一条线（直接镜像原序列会让左右两点相向穿过中线）。
 */
export function revMirrorClosed(cmds: readonly PathCmd[]): PathCmd[] {
  type Seg = { type: 'L' | 'Q' | 'C'; pts: number[]; from: [number, number]; to: [number, number] };
  let start: [number, number] = [0, 0];
  let cur: [number, number] = [0, 0];
  const segs: Seg[] = [];
  for (const cmd of cmds) {
    const [name, ...c] = cmd;
    if (name === 'M') {
      start = [c[0], c[1]];
      cur = start;
      continue;
    }
    if (name === 'Z') continue;
    const to: [number, number] = [c[c.length - 2], c[c.length - 1]];
    segs.push({ type: name as 'L' | 'Q' | 'C', pts: c, from: cur, to });
    cur = to;
  }
  // 末点不在起点时，Z 是一段直线闭合，也要算进回路。
  if (Math.abs(cur[0] - start[0]) > 1e-9 || Math.abs(cur[1] - start[1]) > 1e-9) {
    segs.push({ type: 'L', pts: [start[0], start[1]], from: cur, to: start });
  }
  const n = segs.length;
  // 起点配对的顶点：找一个在原画里、镜像后离 V0 最近的顶点 Vk（二维距离，不能只看 x）。
  // 只看 x 会被「尖顶的 x 恰好等于 m(左下角) 的 x」骗到（魔法帽就因此把左下角和尖顶配在一起，
  // 转到正面时整顶锥子被压成扁菱形）。
  let k = n - 1;
  let best = Infinity;
  const v0 = segs[0].from;
  for (let i = 1; i < n; i++) {
    const dx = mirrorX(segs[i].from[0]) - v0[0];
    const dy = segs[i].from[1] - v0[1];
    const d2 = dx * dx + dy * dy;
    if (d2 < best - 1e-6) {
      best = d2;
      k = i;
    }
  }
  const out: PathCmd[] = [['M', mirrorX(segs[k].from[0]), segs[k].from[1]]];
  const pushRev = (seg: Seg): void => {
    const { type, pts, from } = seg;
    if (type === 'L') out.push(['L', mirrorX(from[0]), from[1]]);
    else if (type === 'Q') out.push(['Q', mirrorX(pts[0]), pts[1], mirrorX(from[0]), from[1]]);
    else out.push(['C', mirrorX(pts[2]), pts[3], mirrorX(pts[0]), pts[1], mirrorX(from[0]), from[1]]);
  };
  for (let i = k - 1; i >= 0; i--) pushRev(segs[i]);
  for (let i = n - 1; i >= k; i--) pushRev(segs[i]);
  out.push(['Z']);
  return out;
}

/** 按 L / R 两套同结构命令逐坐标插值出路径（s=-1 是 L，s=+1 是 R）。 */
export function yawPath(s: number, L: readonly PathCmd[], R: readonly PathCmd[]): Path2D {
  const t = (s + 1) / 2;
  let d = '';
  for (let i = 0; i < L.length; i++) {
    const [cmd, ...lc] = L[i];
    const [, ...rc] = R[i];
    d += cmd + ' ';
    for (let j = 0; j < lc.length; j += 2) {
      d += ptStr([lc[j] + (rc[j] - lc[j]) * t, lc[j + 1] + (rc[j + 1] - lc[j + 1]) * t]) + ' ';
    }
  }
  return new Path2D(d);
}

/** 直接把命令表转成路径（平移/镜像过的静态形状用）。 */
export function cmdsPath(cmds: readonly PathCmd[]): Path2D {
  let d = '';
  for (const [cmd, ...c] of cmds) {
    d += cmd + ' ';
    for (let i = 0; i < c.length; i += 2) d += ptStr([c[i], c[i + 1]]) + ' ';
  }
  return new Path2D(d);
}

/** 闭合轮廓的 yaw 路径：R 自动取对侧镜像（revMirrorClosed）。 */
export function yawClosed(s: number, L: readonly PathCmd[]): Path2D {
  return yawPath(s, L, revMirrorClosed(L));
}

/* ───────── 帽子投影层（相机 + 平面基元） ───────── */

/**
 * 帽子的共享「相机」：俯视平面 (X 左右, Z 前后；+Z 朝脸/近) → 屏幕。
 * 刚体绕竖直轴的真实旋转 + 俯视正交投影：
 *   1) 平面内旋转 spin：(X,Z) → (PX,PZ)
 *   2) 绕竖直轴偏航 φ = −yaw·s，再按俯角把旋转后的纵深压成屏幕纵向：
 *        x = cx + PX·cosφ − PZ·sinφ
 *        y = cy + (PX·sinφ + PZ·cosφ)·rise
 * s=-1 朝左 3/4：前角向左摆，右侧（近侧）压低下沉，左侧（远侧）抬高。
 * 所以 yaw 时板的前/后缘不再是屏幕水平线（近侧低、远侧高才是 3D 正确），
 * 垂旒等长、竖直，珠底随板缘平行倾斜；不能给相机另加 roll——转头不会让帽板左右侧倾。
 * 所有帽子共用同一套相机：偏航 12°、俯角压缩 rise=0.1977（约 11.4°）、板长宽比 2:1
 * （实物「长一尺六、广八寸」）。学士帽只是 aspect=1 + 平面内 spin=45°。
 */
export interface HatCamera {
  /** 朝左 3/4 的偏航角（弧度，正值时前缘向左摆）。 */
  yaw: number;
  /** 纵深 → 屏幕纵向的压缩系数（≈ 俯角的正弦）。 */
  rise: number;
  /** 平面长 / 宽。 */
  aspect: number;
  /** 平面内旋转（弧度；方形板斜戴时用，如学士帽板转 45° 让一个角朝前）。 */
  spin?: number;
}
export const HAT_CAMERA: HatCamera = { yaw: (12 * Math.PI) / 180, rise: 0.1977, aspect: 2 };

/** 平面坐标 → 屏幕坐标。 */
export function planPoint(cam: HatCamera, s: number, cx: number, cy: number, X: number, Z: number): [number, number] {
  const spin = cam.spin ?? 0;
  const cs = Math.cos(spin), ss = Math.sin(spin);
  const PX = X * cs - Z * ss;
  const PZ = X * ss + Z * cs;
  const phi = -cam.yaw * s;
  const cos = Math.cos(phi), sin = Math.sin(phi);
  // 刚体绕竖直轴旋转后再按俯角投影：x 用旋转后的横向，y 用旋转后的纵深 Z'（含 PX·sinφ 分量）。
  return [
    cx + PX * cos - PZ * sin,
    cy + (PX * sin + PZ * cos) * cam.rise,
  ];
}

/** 平面长方形板的四个角（fl 左前、fr 右前、br 右后、bl 左后）及前后缘信息。 */
export interface PlanQuad {
  fl: Pt; fr: Pt; br: Pt; bl: Pt;
  /** 前缘中点 x、前/后缘中点 y、平面半长。 */
  midX: number; frontY: number; backY: number; halfLength: number;
}

export function planRect(s: number, cx: number, cy: number, halfWidth: number, cam: HatCamera = HAT_CAMERA): PlanQuad {
  const halfLength = halfWidth * cam.aspect;
  const pt = (X: number, Z: number): [number, number] => planPoint(cam, s, cx, cy, X, Z);
  const fl = pt(-halfWidth, halfLength), fr = pt(halfWidth, halfLength);
  const br = pt(halfWidth, -halfLength), bl = pt(-halfWidth, -halfLength);
  return {
    fl, fr, br, bl,
    // 前/后缘中点取两角平均：带 spin 或偏航投影时 pt(0, ±halfLength) 已不在边的中点上。
    midX: (fl[0] + fr[0]) / 2,
    frontY: (fl[1] + fr[1]) / 2,
    backY: (bl[1] + br[1]) / 2,
    halfLength,
  };
}

/** 一块带厚度的平面板：top 是顶面轮廓，body 是露出的下缘断面（低侧轮廓向下拉 thickness）。 */
export interface Plate { top: Path2D; body: Path2D }

/** 凸包（屏幕坐标 y 向下；返回顺时针一圈的顶点）。 */
export function convexHull(pts: readonly Pt[]): Pt[] {
  const sorted = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Pt, a: Pt, b: Pt): number =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const build = (seq: readonly Pt[]): Pt[] => {
    const half: Pt[] = [];
    for (const p of seq) {
      while (half.length >= 2 && cross(half[half.length - 2], half[half.length - 1], p) <= 0) half.pop();
      half.push(p);
    }
    return half;
  };
  const lower = build(sorted);
  const upper = build([...sorted].reverse());
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * 板厚的可见边：凸包上外法线朝下（屏幕 y 向下，边从左往右走）的连续一段。
 * 竖直边外法线水平、竖向挤出投影为零，不算在内——所以长方形板正面只露底边断面，
 * 不会把背侧两角也一起拉下来。
 */
export function lowerFacingChain(pts: readonly Pt[]): Pt[] {
  const hull = convexHull(pts);
  const n = hull.length;
  const facing = (i: number): boolean => hull[(i + 1) % n][0] < hull[i][0] - 1e-9;
  let start = -1;
  for (let i = 0; i < n; i++) {
    if (facing(i) && !facing((i - 1 + n) % n)) { start = i; break; }
  }
  if (start < 0) return hull;
  const chain: Pt[] = [hull[start]];
  let i = start;
  while (facing(i)) {
    i = (i + 1) % n;
    chain.push(hull[i]);
  }
  return chain;
}

export function planPlate(q: PlanQuad, thickness: number): Plate {
  // 低侧可见边按 左→右 排（外法线朝下；朝左 3/4 时即左前角→前角→右角），和下缘断面首尾相接。
  const chain = lowerFacingChain([q.fl, q.fr, q.br, q.bl]).reverse();
  const top = `M ${ptStr(q.fl)} L ${ptStr(q.fr)} L ${ptStr(q.br)} L ${ptStr(q.bl)} Z`;
  const down = chain.map(([x, y]) => `${fmt(x)} ${fmt(y + thickness)}`).reverse();
  const body = `M ${chain.map(ptStr).join(' L ')} L ${down.join(' L ')} Z`;
  return { top: new Path2D(top), body: new Path2D(body) };
}

/** 给定 s=-1 时投影后的横向半宽（最远角到中线），反求平面半宽。仅适用于无 spin 的相机。 */
export const plateHalfWidth = (halfExtent: number, cam: HatCamera = HAT_CAMERA): number =>
  halfExtent / (Math.cos(cam.yaw) + cam.aspect * Math.sin(cam.yaw));


/**
 * 沿板的一条边（from→to）按参数 us 挂一串串珠子。
 * 每串等长 length：起线 y0 = 边 y + yOffset（+ 可选前缘弧 bow 的下垂量），珠底 yb = y0 + length。
 * 同一组 u 在 s=+1 自动落到镜像位置。
 */
export interface Strand { x: number; y0: number; yb: number }

export function beadRow(
  from: Pt, to: Pt, us: readonly number[], yOffset: number, length: number, bow = 0,
): Strand[] {
  return us.map((u) => {
    const x = from[0] + (to[0] - from[0]) * u;
    const edgeY = from[1] + (to[1] - from[1]) * u + bow * (1 - (2 * u - 1) ** 2);
    const y0 = edgeY + yOffset;
    return { x, y0, yb: y0 + length };
  });
}

/** 画一排垂旒（串线 + 珠子；可选高光点/逐串逐颗配色）。 */
export interface BeadRowStyle {
  lineWidth: number;
  beadR: number;
  beadColor: string | ((strand: number, bead: number) => string);
  beadCount: number;
  beadFirst: number;
  beadGap: number;
  highlight?: boolean;
}

export function drawBeadRow(ctx: CanvasRenderingContext2D, strands: readonly Strand[], style: BeadRowStyle): void {
  ctx.lineWidth = style.lineWidth;
  for (const [i, { x, y0, yb }] of strands.entries()) {
    const lineEnd = style.beadCount === 1 ? yb : y0 + style.beadFirst + (style.beadCount - 1) * style.beadGap;
    ctx.beginPath();
    ctx.moveTo(x, y0);
    ctx.lineTo(x, lineEnd);
    ctx.stroke();
    for (let b = 0; b < style.beadCount; b++) {
      const y = style.beadCount === 1 ? yb : y0 + style.beadFirst + style.beadGap * b;
      ctx.fillStyle = typeof style.beadColor === 'function' ? style.beadColor(i, b) : style.beadColor;
      ctx.beginPath();
      ctx.arc(x, y, style.beadR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (style.highlight) {
        ctx.fillStyle = '#ffe6a0';
        ctx.beginPath();
        ctx.arc(x - 0.8, y - 0.85, 0.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}

/** 圆并集（绒球 / 云朵翻边）：每项是一颗圆的圆心与半径（rx/ry 不同就是椭圆）。 */
export function circlesPath(circles: readonly { x: number; y: number; rx: number; ry: number }[]): Path2D {
  const path = new Path2D();
  for (const { x, y, rx, ry } of circles) {
    const c = new Path2D();
    c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    path.addPath(c);
  }
  return path;
}

/** 毛球（绒球）：一个芯 + 一圈小鼓包拼出蓬松轮廓。 */
export function ballCluster(
  cx: number, cy: number,
  core: readonly [number, number], bumps: number, phase: number,
  offset: readonly [number, number], bump: readonly [number, number],
): Path2D {
  return circlesPath([
    { x: cx, y: cy, rx: core[0], ry: core[1] },
    ...Array.from({ length: bumps }, (_, i) => {
      const a = (i / bumps) * Math.PI * 2 + phase;
      return { x: cx + Math.cos(a) * offset[0], y: cy + Math.sin(a) * offset[1], rx: bump[0], ry: bump[1] };
    }),
  ]);
}

/* ───────── yaw 几何缓存 ───────── */

export const YAW_STEPS = 32;
export const geoCache = new Map<string, unknown>();

/** 按 1/32 的 yaw 档位缓存几何：打字转头时一帧最多建一个档，稳态零分配。 */
export function cachedGeo<T>(hat: HatId, s: number, build: (s: number) => T): T {
  const clamped = s < -1 ? -1 : s > 1 ? 1 : s;
  const q = Math.round(clamped * YAW_STEPS);
  const key = hat + ':' + q;
  let value = geoCache.get(key) as T | undefined;
  if (value === undefined) {
    value = build(q / YAW_STEPS);
    geoCache.set(key, value);
  }
  return value;
}
