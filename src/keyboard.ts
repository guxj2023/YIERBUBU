type KeyColor = 'base' | 'primary' | 'secondary' | 'accent';
type Hand = 'left' | 'right';
export type Facing = 'left' | 'center' | 'right';
export type KeyboardLayout = '87' | '98' | '104' | '108';
export const defaultKeyboardLayout: KeyboardLayout = '87';

interface KeySpec {
  label: string;
  code: string;
  units?: number;
  heightUnits?: number;
  fill?: KeyColor;
}

type RowItem = KeySpec | { gap: number };

interface KeyPosition {
  x: number;
  y: number;
  hand: Hand;
  facing: Facing;
}

export interface KeyPlacement extends Omit<KeySpec, 'units' | 'heightUnits'> {
  width: number;
  height: number;
  normal: KeyPosition;
  reversed: KeyPosition;
}

interface LayoutSpec {
  totalUnits: number;
  scale: number;
  rows: readonly (readonly RowItem[])[];
  aliases?: Readonly<Record<string, string>>;
}

interface BuiltLayout {
  deckWidth: number;
  deckHeight: number;
  projection: DOMMatrix;
  sceneToKeyboard: DOMMatrix;
  positions: KeyPlacement[];
  keysByCode: Map<string, KeyPlacement>;
}

const secondaryHighlight = { released: '#b7dfdf', pressed: '#87cacb' };

const palettes = {
  一二: {
    ink: '#58342c', frame: '#edc584', deck: '#f7e7da', side: '#e7d7ca',
    base: { released: '#fffdf6', pressed: '#e0d1c4' },
    primary: { released: '#efb1c0', pressed: '#de93a6' },
    secondary: secondaryHighlight,
    accent: { released: '#f2cc9a', pressed: '#e5b57f' },
  },
  布布: {
    ink: '#343434', frame: '#929292', deck: '#cccccc', side: '#ababab',
    base: { released: '#eeeeee', pressed: '#cccccc' },
    primary: { released: '#feca8c', pressed: '#e3ad70' },
    secondary: secondaryHighlight,
    accent: { released: '#fff0ae', pressed: '#eacb79' },
  },
};

const punctuationCodes: Record<string, string> = {
  '`': 'Backquote', '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight',
  ';': 'Semicolon', "'": 'Quote', ',': 'Comma', '.': 'Period', '/': 'Slash',
};

function keys(labels: string): KeySpec[] {
  return [...labels].map(label => ({
    label,
    code: punctuationCodes[label] ?? (/\d/.test(label) ? `Digit${label}` : `Key${label}`),
  }));
}

function fKeys(start: number, end: number): KeySpec[] {
  return Array.from({ length: end - start + 1 }, (_, index) => {
    const label = `F${start + index}`;
    return { label, code: label };
  });
}

function isGap(item: RowItem): item is { gap: number } {
  return 'gap' in item;
}

const numberRowMain: readonly KeySpec[] = [
  ...keys('`1234567890-='),
  { label: 'Backspace', code: 'Backspace', units: 2 },
];

const qwertyRowMain: readonly KeySpec[] = [
  { label: 'Tab', code: 'Tab', units: 1.5 },
  { label: 'Q', code: 'KeyQ' },
  { label: 'W', code: 'KeyW', fill: 'secondary' },
  ...keys('ERTYUIOP[]'),
  { label: '\\', code: 'Backslash', units: 1.5 },
];

const homeRowMain: readonly KeySpec[] = [
  { label: 'Caps', code: 'CapsLock', units: 1.75 },
  { label: 'A', code: 'KeyA', fill: 'secondary' },
  { label: 'S', code: 'KeyS', fill: 'primary' },
  ...keys('DF'),
  { label: 'G', code: 'KeyG', fill: 'accent' },
  ...keys("HJKL;'"),
  { label: 'Enter', code: 'Enter', units: 2.25, fill: 'primary' },
];

const stdFRowMain: readonly RowItem[] = [
  { label: 'Esc', code: 'Escape', fill: 'primary' }, { gap: 1 },
  ...fKeys(1, 4), { gap: 0.5 },
  ...fKeys(5, 8), { gap: 0.5 },
  ...fKeys(9, 12),
];

const stdNavRow0: readonly KeySpec[] = [
  { label: 'PrtSc', code: 'PrintScreen' },
  { label: 'ScrLk', code: 'ScrollLock' },
  { label: 'Pause', code: 'Pause' },
];

const stdNavRow1: readonly KeySpec[] = [
  { label: 'Ins', code: 'Insert' },
  { label: 'Home', code: 'Home' },
  { label: 'PgUp', code: 'PageUp' },
];

const stdNavRow2: readonly KeySpec[] = [
  { label: 'Del', code: 'Delete' },
  { label: 'End', code: 'End' },
  { label: 'PgDn', code: 'PageDown' },
];

const stdShiftRowMain: readonly KeySpec[] = [
  { label: 'Shift', code: 'ShiftLeft', units: 2.25, fill: 'primary' },
  ...keys('ZXCVBNM,./'),
  { label: 'Shift', code: 'ShiftRight', units: 2.75 },
];

const stdBottomRowMain: readonly KeySpec[] = [
  { label: 'Ctrl', code: 'ControlLeft', units: 1.25 },
  { label: 'Win', code: 'MetaLeft', units: 1.25 },
  { label: 'Alt', code: 'AltLeft', units: 1.25 },
  { label: '空格', code: 'Space', units: 6.25, fill: 'primary' },
  { label: 'Alt', code: 'AltRight', units: 1.25 },
  { label: 'Win', code: 'MetaRight', units: 1.25 },
  { label: 'Menu', code: 'ContextMenu', units: 1.25 },
  { label: 'Ctrl', code: 'ControlRight', units: 1.25 },
];

const numpadRow1: readonly KeySpec[] = [
  { label: 'Num', code: 'NumLock' },
  { label: '/', code: 'NumpadDivide' },
  { label: '*', code: 'NumpadMultiply' },
  { label: '-', code: 'NumpadSubtract' },
];

const numpadRow2: readonly KeySpec[] = [
  { label: '7', code: 'Numpad7' },
  { label: '8', code: 'Numpad8' },
  { label: '9', code: 'Numpad9' },
  { label: '+', code: 'NumpadAdd', heightUnits: 2 },
];

const numpadRow3: readonly KeySpec[] = [
  { label: '4', code: 'Numpad4' },
  { label: '5', code: 'Numpad5' },
  { label: '6', code: 'Numpad6' },
];

const numpadRow4: readonly KeySpec[] = [
  { label: '1', code: 'Numpad1' },
  { label: '2', code: 'Numpad2' },
  { label: '3', code: 'Numpad3' },
  { label: '↵', code: 'NumpadEnter', heightUnits: 2, fill: 'primary' },
];

const mediaRow108: readonly KeySpec[] = [
  { label: 'Mute', code: 'AudioVolumeMute', fill: 'accent' },
  { label: 'Vol-', code: 'AudioVolumeDown', fill: 'accent' },
  { label: 'Vol+', code: 'AudioVolumeUp', fill: 'accent' },
  { label: 'Calc', code: 'LaunchApp2', fill: 'accent' },
];

const fullSizeLowerRows: readonly (readonly RowItem[])[] = [
  [...numberRowMain, { gap: 0.25 }, ...stdNavRow1, { gap: 0.25 }, ...numpadRow1],
  [...qwertyRowMain, { gap: 0.25 }, ...stdNavRow2, { gap: 0.25 }, ...numpadRow2],
  [...homeRowMain, { gap: 3.5 }, ...numpadRow3],
  [
    ...stdShiftRowMain, { gap: 1.25 },
    { label: '↑', code: 'ArrowUp', fill: 'secondary' },
    { gap: 1.25 }, ...numpadRow4,
  ],
  [
    ...stdBottomRowMain, { gap: 0.25 },
    { label: '←', code: 'ArrowLeft', fill: 'secondary' },
    { label: '↓', code: 'ArrowDown', fill: 'secondary' },
    { label: '→', code: 'ArrowRight', fill: 'secondary' },
    { gap: 0.25 },
    { label: '0', code: 'Numpad0', units: 2 },
    { label: '.', code: 'NumpadDecimal', units: 1 },
  ],
];

// 四种主流机械键盘配列（87 / 98 / 104 / 108），按标准键宽单位（u）排布，
// 后沿统一贴在 y = 350 + (x - 328) * 0.047 透视线上，且视觉中心固定对齐小熊正中（keyboardCenterX）。
const layoutSpecs: Record<KeyboardLayout, LayoutSpec> = {
  '87': {
    totalUnits: 18.25,
    scale: 0.73,
    rows: [
      [...stdFRowMain, { gap: 0.25 }, ...stdNavRow0],
      [...numberRowMain, { gap: 0.25 }, ...stdNavRow1],
      [...qwertyRowMain, { gap: 0.25 }, ...stdNavRow2],
      homeRowMain,
      [...stdShiftRowMain, { gap: 1.25 }, { label: '↑', code: 'ArrowUp', fill: 'secondary' }],
      [
        ...stdBottomRowMain, { gap: 0.25 },
        { label: '←', code: 'ArrowLeft', fill: 'secondary' },
        { label: '↓', code: 'ArrowDown', fill: 'secondary' },
        { label: '→', code: 'ArrowRight', fill: 'secondary' },
      ],
    ],
    aliases: {
      Fn: 'MetaRight',
      // 小键盘 → 87 键主键区的临时映射：87 没有数字键盘，对端用小键盘时
      // 至少能在主键区亮一个对应的位置，而不是什么都不显示。
      // 要撤掉的话删掉这一段就行。
      NumpadEnter: 'Enter',
      Numpad0: 'Digit0',
      Numpad1: 'Digit1',
      Numpad2: 'Digit2',
      Numpad3: 'Digit3',
      Numpad4: 'Digit4',
      Numpad5: 'Digit5',
      Numpad6: 'Digit6',
      Numpad7: 'Digit7',
      Numpad8: 'Digit8',
      Numpad9: 'Digit9',
      NumpadDecimal: 'Period',
      NumpadAdd: 'Equal',
      NumpadSubtract: 'Minus',
      NumpadMultiply: 'Digit8',
      NumpadDivide: 'Slash',
    },
  },
  '98': {
    totalUnits: 19.5,
    scale: 0.70,
    rows: [
      [
        { label: 'Esc', code: 'Escape', fill: 'primary' }, { gap: 0.5 },
        ...fKeys(1, 4), { gap: 0.25 },
        ...fKeys(5, 8), { gap: 0.25 },
        ...fKeys(9, 12), { gap: 1.5 },
        { label: 'Del', code: 'Delete' },
        { label: 'Home', code: 'Home' },
        { label: 'PgUp', code: 'PageUp' },
        { label: 'PgDn', code: 'PageDown' },
      ],
      [...numberRowMain, { gap: 0.5 }, ...numpadRow1],
      [...qwertyRowMain, { gap: 0.5 }, ...numpadRow2],
      [...homeRowMain, { gap: 0.5 }, ...numpadRow3],
      [
        { label: 'Shift', code: 'ShiftLeft', units: 2.25, fill: 'primary' },
        ...keys('ZXCVBNM,./'),
        { label: 'Shift', code: 'ShiftRight', units: 1.75 },
        { gap: 0.25 },
        { label: '↑', code: 'ArrowUp', fill: 'secondary' },
        { gap: 0.25 },
        ...numpadRow4,
      ],
      [
        { label: 'Ctrl', code: 'ControlLeft', units: 1.25 },
        { label: 'Win', code: 'MetaLeft', units: 1.25 },
        { label: 'Alt', code: 'AltLeft', units: 1.25 },
        { label: '空格', code: 'Space', units: 6.25, fill: 'primary' },
        { label: 'Alt', code: 'AltRight', units: 1 },
        { label: 'Fn', code: 'Fn', units: 1 },
        { label: 'Ctrl', code: 'ControlRight', units: 1 },
        { gap: 0.25 },
        { label: '←', code: 'ArrowLeft', fill: 'secondary' },
        { label: '↓', code: 'ArrowDown', fill: 'secondary' },
        { label: '→', code: 'ArrowRight', fill: 'secondary' },
        { gap: 0.25 },
        { label: '0', code: 'Numpad0', units: 1 },
        { label: '.', code: 'NumpadDecimal', units: 1 },
      ],
    ],
    aliases: {
      MetaRight: 'Fn',
    },
  },
  '104': {
    totalUnits: 22.5,
    scale: 0.64,
    rows: [
      [...stdFRowMain, { gap: 0.25 }, ...stdNavRow0],
      ...fullSizeLowerRows,
    ],
    aliases: {
      Fn: 'MetaRight',
    },
  },
  '108': {
    totalUnits: 22.5,
    scale: 0.64,
    rows: [
      [...stdFRowMain, { gap: 0.25 }, ...stdNavRow0, { gap: 0.25 }, ...mediaRow108],
      ...fullSizeLowerRows,
    ],
    aliases: {
      Fn: 'MetaRight',
      VolumeMute: 'AudioVolumeMute',
      VolumeDown: 'AudioVolumeDown',
      VolumeUp: 'AudioVolumeUp',
      LaunchCalculator: 'LaunchApp2',
    },
  },
};

const unitWidth = 30;
const keyGap = 3;
const rowPitch = 25;
const fRowGap = 5;
const padding = 8;
const keyHeight = 20;
const capDepth = 4;
const skewMatrix = new DOMMatrix([1, 0.047, -0.22, 0.78, 0, 0]);
const referenceDeckWidth = 15 * unitWidth - keyGap + padding * 2;
const referenceDeckHeight = 4 * rowPitch + keyHeight + capDepth + padding * 2;
const referenceProjection = new DOMMatrix()
  .translate(328, 350)
  .scale(0.8)
  .multiply(skewMatrix)
  .translate(-referenceDeckWidth / 2, 0);

// 保持角色坐姿与爪部校准坐标固定，不随键盘布局切换而偏移。
export const keyboardCenterX = referenceProjection.transformPoint({
  x: referenceDeckWidth / 2,
  y: referenceDeckHeight / 2,
}).x;
export const keyboardDepthAngle = Math.atan2(-referenceProjection.c, referenceProjection.d);

export function referenceKeyPoint(pressDepth: number): DOMPoint {
  const x = padding + 1.75 * unitWidth;
  const y = padding + 2 * rowPitch;
  return referenceProjection.transformPoint({
    x: x + (unitWidth - keyGap) * 0.5,
    y: y + keyHeight * 0.3 + capDepth * pressDepth,
  });
}

const mainBlockUnits = 15;
const normalLeftSplitU = [7.1, 7.0, 6.5, 6.75, 7.25, 10.0];
const typingHomeCenterU = 6.75;

function facingAt(screenX: number): Facing {
  if (screenX < keyboardCenterX - 65) return 'left';
  if (screenX < keyboardCenterX + 65) return 'center';
  return 'right';
}

function buildLayout(spec: LayoutSpec): BuiltLayout {
  const deckWidth = spec.totalUnits * unitWidth - keyGap + padding * 2;
  const rowCount = spec.rows.length;
  const deckHeight = (rowCount - 1) * rowPitch + fRowGap + keyHeight + capDepth + padding * 2;
  const anchorX = keyboardCenterX - spec.scale * skewMatrix.c * (deckHeight / 2);
  const anchorY = 350 + (anchorX - 328) * 0.047;
  const projection = new DOMMatrix()
    .translate(anchorX, anchorY)
    .scale(spec.scale)
    .multiply(skewMatrix)
    .translate(-deckWidth / 2, 0);
  const sceneToKeyboard = projection.inverse();

  const positions: KeyPlacement[] = spec.rows.flatMap((row, rowIndex) => {
    let cursorU = 0;
    const rowY = padding + rowIndex * rowPitch + (rowIndex > 0 ? fRowGap : 0);
    const placements: KeyPlacement[] = [];
    for (const item of row) {
      if (isGap(item)) {
        cursorU += item.gap;
        continue;
      }
      const { units = 1, heightUnits = 1, ...key } = item;
      const startX = padding + cursorU * unitWidth;
      const cellWidth = units * unitWidth;
      const width = cellWidth - keyGap;
      const height = (heightUnits - 1) * rowPitch + keyHeight;
      const centerU = cursorU + units / 2;
      const normalScreenX = projection.transformPoint({ x: startX + width / 2, y: rowY + height / 2 }).x;
      const reversedX = deckWidth - startX - width;
      const reversedY = deckHeight - rowY - height - capDepth;
      const reversedScreenX = projection.transformPoint({ x: reversedX + width / 2, y: reversedY + height / 2 }).x;
      placements.push({
        ...key,
        width,
        height,
        normal: {
          x: startX,
          y: rowY,
          hand: centerU < normalLeftSplitU[rowIndex] ? 'left' : 'right',
          facing: facingAt(normalScreenX),
        },
        reversed: {
          x: reversedX,
          y: reversedY,
          hand: key.code === 'Space' ? 'right' : reversedScreenX < keyboardCenterX + 8 ? 'left' : 'right',
          facing: facingAt(reversedScreenX),
        },
      });
      cursorU += units;
    }
    return placements;
  });

  const keysByCode = new Map(positions.map(key => [key.code, key]));
  for (const [alias, target] of Object.entries(spec.aliases ?? {})) {
    const key = keysByCode.get(target);
    if (key) keysByCode.set(alias, key);
  }
  return { deckWidth, deckHeight, projection, sceneToKeyboard, positions, keysByCode };
}

const layouts: Record<KeyboardLayout, BuiltLayout> = {
  '87': buildLayout(layoutSpecs['87']),
  '98': buildLayout(layoutSpecs['98']),
  '104': buildLayout(layoutSpecs['104']),
  '108': buildLayout(layoutSpecs['108']),
};

export function isKeyboardLayout(value: string): value is KeyboardLayout {
  return Object.hasOwn(layouts, value);
}

export function keyForCode(code: string, layout: KeyboardLayout = defaultKeyboardLayout): KeyPlacement | undefined {
  return layouts[layout].keysByCode.get(code);
}

export function isMainTypingKey(key: KeyPlacement): boolean {
  return key.normal.x + key.width / 2 < padding + mainBlockUnits * unitWidth;
}

export function typingShiftFor(layout: KeyboardLayout, devicesFacePet: boolean): number {
  const { totalUnits, scale } = layoutSpecs[layout];
  // 按双手基准键区中心（F/J 中点）相对整块键盘中心的偏移折算熊坐标系水平位移（0.5 场景缩放 × 0.5 跟进比例）。
  const bearOffset = (totalUnits / 2 - typingHomeCenterU) * unitWidth * scale * 0.25;
  return devicesFacePet ? bearOffset : -bearOffset;
}

export function keyPosition(key: KeyPlacement, devicesFacePet: boolean): KeyPosition {
  return devicesFacePet ? key.reversed : key.normal;
}

export function keyHand(key: KeyPlacement, devicesFacePet: boolean, expandedMousePaw: boolean): Hand {
  // 鼠标未移动时，反向键鼠按常规双手打字分区镜像分配，扩大鼠标侧爪可按范围。
  if (devicesFacePet && expandedMousePaw) return key.normal.hand === 'left' ? 'right' : 'left';
  return keyPosition(key, devicesFacePet).hand;
}

export function keyAtPoint(
  x: number, y: number, devicesFacePet: boolean, layout: KeyboardLayout = defaultKeyboardLayout,
): KeyPlacement | undefined {
  const { sceneToKeyboard, positions } = layouts[layout];
  const point = sceneToKeyboard.transformPoint({ x, y });
  return positions.find(key => {
    const { x, y } = keyPosition(key, devicesFacePet);
    return point.x >= x && point.x <= x + key.width && point.y >= y && point.y <= y + key.height + capDepth;
  });
}

export function keyPoint(
  key: KeyPlacement, pressDepth: number, devicesFacePet = false, layout: KeyboardLayout = defaultKeyboardLayout,
): DOMPoint {
  const { x, y } = keyPosition(key, devicesFacePet);
  // 空格键的落点跟随按键的那只爪换边。
  const contact = key.code === 'Space' ? (devicesFacePet ? 0.69 : 0.31) : 0.5;
  return layouts[layout].projection.transformPoint({
    x: x + key.width * contact,
    y: y + key.height * 0.35 + capDepth * pressDepth,
  });
}

function roundedBox(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, width: number, height: number, radius: number,
  fill: string, lineWidth: number,
): void {
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = lineWidth;
  ctx.stroke();
}

function keyFontSize(key: KeyPlacement): number {
  const length = key.label.length;
  if (length <= 1) return 12;
  if (key.width >= 34) return 9;
  if (length === 2) return 10;
  if (length === 3) return 8.5;
  return 7;
}

function drawKeycap(
  ctx: CanvasRenderingContext2D, key: KeyPlacement, { x, y }: KeyPosition,
  palette: (typeof palettes)[keyof typeof palettes], depth: number, devicesFacePet: boolean,
): void {
  const pressed = capDepth * depth;
  // 键帽侧壁的位置固定，上表面和字一起下移。按到底时露出的侧壁消失。
  roundedBox(ctx, x, y + capDepth, key.width, key.height, 5, palette.side, 1.5);
  const fill = palette[key.fill ?? 'base'];
  roundedBox(ctx, x, y + pressed, key.width, key.height, 5, pressed > 0 ? fill.pressed : fill.released, 1.7);
  ctx.fillStyle = palette.ink;
  ctx.font = `700 ${keyFontSize(key)}px system-ui, sans-serif`;
  const labelX = x + key.width / 2;
  const labelY = y + pressed + key.height / 2;
  const maxWidth = key.width - 3;
  if (devicesFacePet) {
    ctx.save();
    ctx.translate(labelX, labelY);
    ctx.rotate(Math.PI);
    ctx.fillText(key.label, 0, 0.5, maxWidth);
    ctx.restore();
  } else {
    ctx.fillText(key.label, labelX, labelY + 0.5, maxWidth);
  }
}

export function createKeycapProjection(
  key: KeyPlacement, character: keyof typeof palettes, devicesFacePet: boolean,
  layout: KeyboardLayout = defaultKeyboardLayout,
) {
  const { projection } = layouts[layout];
  const canvas = document.createElement('canvas');
  const depth = key.height + capDepth;
  const margin = 2;
  const width = projection.a * key.width - projection.c * depth + 2 * margin;
  const height = projection.b * key.width + projection.d * depth + 2 * margin;
  const resolution = 4;
  canvas.width = Math.ceil(width * resolution);
  canvas.height = Math.ceil(height * resolution);
  const ctx = canvas.getContext('2d')!;
  const palette = palettes[character];
  ctx.scale(resolution, resolution);
  ctx.translate(margin - projection.c * depth, margin);
  ctx.transform(projection.a, projection.b, projection.c, projection.d, 0, 0);
  const position = keyPosition(key, devicesFacePet);
  const { x, y } = position;
  ctx.translate(-x, -y);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = palette.ink;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  drawKeycap(ctx, key, position, palette, 0, devicesFacePet);
  const center = projection.transformPoint({ x: x + key.width / 2, y: y + key.height / 2 + 1 });
  return { canvas, center, width, light: palette.primary };
}

export function drawKeyboard(
  ctx: CanvasRenderingContext2D, pressDepths: ReadonlyMap<KeyPlacement, number>, character: keyof typeof palettes,
  devicesFacePet: boolean, layout: KeyboardLayout = defaultKeyboardLayout,
): void {
  const { deckWidth, deckHeight, projection, positions } = layouts[layout];
  const palette = palettes[character];
  ctx.save();
  ctx.transform(projection.a, projection.b, projection.c, projection.d, projection.e, projection.f);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = palette.ink;

  roundedBox(ctx, 0, 6, deckWidth, deckHeight, 15, palette.frame, 3.6);
  roundedBox(ctx, 0, 0, deckWidth, deckHeight, 15, palette.deck, 3.2);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const key of positions) {
    drawKeycap(ctx, key, keyPosition(key, devicesFacePet), palette, pressDepths.get(key) ?? 0, devicesFacePet);
  }

  ctx.restore();
}
