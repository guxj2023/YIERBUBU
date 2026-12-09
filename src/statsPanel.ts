// 设置页「使用统计」面板：每 5 秒拉一次快照，渲染数字、7 日柱状图、24×7 热力图、常用键。
import { tauri, type DayStats, type InputStats } from './desktopApi';

const REFRESH_MS = 5_000;
// macOS CGEvent 的 delta 单位是点；按 1 点 ≈ 0.25 mm（约 4000 点/米）折算。
const PX_PER_METER = 4_000;

// key code → 键帽显示名。没列的用 code 本身。
const keyLabels: Record<string, string> = {
  Space: '␣', Enter: '⏎', Backspace: '⌫', Tab: '⇥', Escape: 'Esc',
  ShiftLeft: '⇧', ShiftRight: '⇧', ControlLeft: '⌃', ControlRight: '⌃',
  AltLeft: '⌥', AltRight: '⌥', MetaLeft: '⌘', MetaRight: '⌘', CapsLock: '⇪',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
  NumpadEnter: '⌤', NumpadAdd: '+', NumpadSubtract: '−', NumpadMultiply: '×', NumpadDivide: '÷',
  NumpadDecimal: '.', Fn: 'fn',
};
const labelFor = (code: string): string => {
  if (keyLabels[code]) return keyLabels[code];
  const k = /^Key([A-Z])$/.exec(code);
  if (k) return k[1];
  const d = /^Digit(\d)$/.exec(code);
  if (d) return d[1];
  const n = /^Numpad(\d)$/.exec(code);
  if (n) return `小${n[1]}`;
  return code;
};

const el = {
  keys: document.querySelector<HTMLOutputElement>('#stat-keys')!,
  clicks: document.querySelector<HTMLOutputElement>('#stat-clicks')!,
  scrolls: document.querySelector<HTMLOutputElement>('#stat-scrolls')!,
  distance: document.querySelector<HTMLOutputElement>('#stat-distance')!,
  week: document.querySelector<HTMLCanvasElement>('#chart-week')!,
  hours: document.querySelector<HTMLCanvasElement>('#chart-hours')!,
  topKeys: document.querySelector<HTMLOListElement>('#stat-top-keys')!,
};

const fmt = (n: number): string => n.toLocaleString('zh-CN');
const fmtDistance = (px: number): string => {
  const m = px / PX_PER_METER;
  return m >= 1_000 ? `${(m / 1_000).toFixed(2)} km` : `${m.toFixed(m < 10 ? 1 : 0)} m`;
};

function localDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function lastNDays(n: number): { key: string; label: string; dow: number }[] {
  const out: { key: string; label: string; dow: number }[] = [];
  const today = new Date();
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    out.push({
      key: localDateKey(d),
      label: i === 0 ? '今天' : `${d.getMonth() + 1}/${d.getDate()}`,
      dow: d.getDay(),
    });
  }
  return out;
}

function sumClicks(day: DayStats): number {
  return day.leftClicks + day.rightClicks + day.otherClicks;
}

// 把合并后的 per_key 按 code 聚合，返回 Top N。修饰键左右合并显示。
function topKeys(stats: InputStats, days: string[], n: number): { label: string; count: number }[] {
  const merged = new Map<string, number>();
  for (const key of days) {
    const day = stats.days[key];
    if (!day) continue;
    for (const [code, count] of Object.entries(day.perKey)) {
      const label = labelFor(code);
      merged.set(label, (merged.get(label) ?? 0) + count);
    }
  }
  return [...merged.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([label, count]) => ({ label, count }));
}

function setupCanvas(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const dpr = window.devicePixelRatio || 1;
  const cssWidth = canvas.clientWidth || canvas.width;
  const cssHeight = Number(canvas.getAttribute('height'));
  canvas.width = Math.round(cssWidth * dpr);
  canvas.height = Math.round(cssHeight * dpr);
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function drawWeek(ctx: CanvasRenderingContext2D, stats: InputStats): void {
  const days = lastNDays(7);
  const W = ctx.canvas.width / (window.devicePixelRatio || 1);
  const H = Number(ctx.canvas.getAttribute('height')) || 120;
  ctx.clearRect(0, 0, W, H);
  const padL = 6, padR = 6, padT = 14, padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const values = days.map((d) => stats.days[d.key]?.keys ?? 0);
  const max = Math.max(1, ...values);
  const barW = plotW / days.length;
  const gap = 6;

  ctx.font = '11px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const [i, d] of days.entries()) {
    const v = values[i];
    const h = Math.round((v / max) * plotH);
    const x = padL + i * barW + gap / 2;
    const w = barW - gap;
    const y = padT + plotH - h;
    ctx.fillStyle = i === days.length - 1 ? '#70493d' : '#d9b8a8';
    ctx.beginPath();
    ctx.roundRect(x, y, w, Math.max(h, v > 0 ? 2 : 0), 4);
    ctx.fill();
    ctx.fillStyle = '#725347';
    ctx.fillText(d.label, x + w / 2, padT + plotH + 6);
    if (v > 0) {
      ctx.fillStyle = '#432c25';
      ctx.fillText(v >= 10_000 ? `${(v / 1000).toFixed(0)}k` : String(v), x + w / 2, Math.max(0, y - 13));
    }
  }
  // 0 刻度线
  ctx.strokeStyle = '#e3d4cd';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, padT + plotH + 0.5);
  ctx.lineTo(W - padR, padT + plotH + 0.5);
  ctx.stroke();
}

function drawHours(ctx: CanvasRenderingContext2D, stats: InputStats): void {
  const days = lastNDays(7);
  const W = ctx.canvas.width / (window.devicePixelRatio || 1);
  const H = Number(ctx.canvas.getAttribute('height')) || 150;
  ctx.clearRect(0, 0, W, H);
  // 行：周一..周日（按真实星期排，今天所在行高亮）；列：0–23 时
  const padL = 34, padR = 6, padT = 16, padB = 4;
  const gridW = W - padL - padR;
  const gridH = H - padT - padB;
  const cellW = gridW / 24;
  const rowH = gridH / 7;
  const dowNames = ['日', '一', '二', '三', '四', '五', '六'];
  const todayDow = new Date().getDay();

  // 聚合：每个星期几 × 小时 的按键数
  const grid: number[][] = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  let max = 1;
  for (const d of days) {
    const day = stats.days[d.key];
    if (!day) continue;
    for (let h = 0; h < 24; h++) {
      grid[d.dow][h] += day.keysByHour[h] ?? 0;
      if (grid[d.dow][h] > max) max = grid[d.dow][h];
    }
  }

  ctx.font = '10px system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let dow = 0; dow < 7; dow++) {
    const y = padT + dow * rowH;
    ctx.fillStyle = dow === todayDow ? '#70493d' : '#9c8579';
    ctx.fillText(dowNames[dow], padL - 6, y + rowH / 2);
    for (let h = 0; h < 24; h++) {
      const v = grid[dow][h];
      const t = Math.sqrt(v / max); // 平方根让低值更可见
      const x = padL + h * cellW;
      ctx.fillStyle = v === 0 ? '#f3ebe6' : `rgba(112, 73, 61, ${0.18 + 0.82 * t})`;
      ctx.beginPath();
      ctx.roundRect(x + 1, y + 1, cellW - 2, rowH - 2, 3);
      ctx.fill();
    }
  }
  // 小时刻度：0 6 12 18 23
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#9c8579';
  for (const h of [0, 6, 12, 18, 23]) {
    ctx.fillText(String(h), padL + h * cellW + cellW / 2, 2);
  }
}

function renderTopKeys(stats: InputStats): void {
  const days = lastNDays(7).map((d) => d.key);
  const top = topKeys(stats, days, 8);
  el.topKeys.innerHTML = '';
  for (const { label, count } of top) {
    const li = document.createElement('li');
    const kbd = document.createElement('kbd');
    kbd.textContent = label;
    const span = document.createElement('span');
    span.className = 'count';
    span.textContent = fmt(count);
    li.append(kbd, span);
    el.topKeys.append(li);
  }
  if (top.length === 0) {
    const li = document.createElement('li');
    li.className = 'count';
    li.textContent = '还没有数据';
    el.topKeys.append(li);
  }
}

export function startStatsPanel(): void {
  const api = tauri;
  if (!api) return;
  let weekCtx: CanvasRenderingContext2D | null = null;
  let hoursCtx: CanvasRenderingContext2D | null = null;

  const render = (stats: InputStats): void => {
    const today = stats.days[localDateKey(new Date())];
    const d: DayStats = today ?? {
      keys: 0, leftClicks: 0, rightClicks: 0, otherClicks: 0, scrolls: 0, mousePx: 0,
      perKey: {}, keysByHour: Array<number>(24).fill(0),
    };
    el.keys.value = fmt(d.keys);
    el.clicks.value = fmt(sumClicks(d));
    el.scrolls.value = fmt(d.scrolls);
    el.distance.value = fmtDistance(d.mousePx);
    if (!weekCtx) weekCtx = setupCanvas(el.week);
    if (!hoursCtx) hoursCtx = setupCanvas(el.hours);
    drawWeek(weekCtx, stats);
    drawHours(hoursCtx, stats);
    renderTopKeys(stats);
  };

  const tick = async (): Promise<void> => {
    try {
      render(await api.core.invoke<InputStats>('get_input_stats'));
    } catch (error) {
      console.error('读取使用统计失败', error);
    }
  };
  void tick();
  window.setInterval(() => void tick(), REFRESH_MS);
}
