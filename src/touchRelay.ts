import { tauri } from './desktopApi';

/**
 * 揉头 / 捏脸的同步。
 *
 * 坐标是**相对桌宠的场景坐标**（600×500 那套），不是屏幕坐标——两边窗口尺寸、
 * 缩放和屏幕位置都不同，只有场景坐标能保证同一只手落在同一个脸上。
 *
 * target 表示这次手势落在谁的宠物身上：
 * - `self` 我动自己的宠物 → 对端在它的“对方窗口”里看到同一只被揉
 * - `peer` 我动对方的宠物 → 对端在自己的主窗口里看到自己被揉
 */
export type TouchKind = 'rub' | 'pinch';
export type TouchTarget = 'self' | 'peer';

export interface TouchPayload {
  id: string;
  target: TouchTarget;
  kind: TouchKind;
  x: number;
  y: number;
  on: boolean;
  /** 这个手势是给谁的。多对端下必须带，否则会被广播给房间里所有人。 */
  to?: string;
}

/** 拖拽时约 30 Hz；只位移不发，攒到下一个节拍一起发。 */
const minGapMs = 33;
const lastSent = new Map<string, { x: number; y: number; on: boolean; at: number }>();

export function sendTouch(target: TouchTarget, kind: TouchKind, x: number, y: number, on: boolean, to?: string): void {
  const key = `${target}:${kind}:${to ?? ''}`;
  const previous = lastSent.get(key);
  const now = performance.now();
  if (previous) {
    const moved = Math.abs(previous.x - x) > 0.4 || Math.abs(previous.y - y) > 0.4;
    const toggled = previous.on !== on;
    // 抬手必须立刻发，否则对端会一直捏着；位移攒到节拍点再发。
    if (!toggled && (!moved || now - previous.at < minGapMs)) return;
  }
  lastSent.set(key, { x, y, on, at: now });
  void tauri?.core.invoke('send_companion_touch', { target, kind, x, y, on, to: to ?? null }).catch(() => {});
}

export async function onPeerTouch(callback: (payload: TouchPayload) => void): Promise<void> {
  const petWindow = tauri?.window.getCurrentWindow();
  if (!petWindow) return;
  await petWindow.listen<TouchPayload>('peer-touch', ({ payload }) => callback(payload));
}

/**
 * 摸鱼 / 睡觉 / 进场 / 离场。
 *
 * 只发「种类 + 起/止」。两端用同一份绘制代码，接收端按自己的时钟起算——
 * 相位差就是单向网络延迟，传"已播多久"补不回来，所以不传。
 */
export type AnimKind =
  | 'fishing' | 'phone' | 'tea' | 'boba' | 'whistle' | 'nosePick' | 'sleep' | 'stretch' | 'makeup'
  | 'noodle' | 'drumstick'
  | 'entrance' | 'exit';

export interface AnimPayload {
  id: string;
  kind: AnimKind;
  on: boolean;
}

let lastAnim = '';

export function sendAnim(kind: AnimKind, on: boolean): void {
  const key = `${kind}:${on}`;
  // 同一个动画重复触发时不必再发（进场/离场各只有一次，摸鱼可能连续起停）。
  if (key === lastAnim) return;
  lastAnim = key;
  void tauri?.core.invoke('send_companion_anim', { kind, on }).catch(() => {});
}
