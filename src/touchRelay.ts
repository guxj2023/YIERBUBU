import { tauri } from './desktopApi';
import type { IdleKind } from './idleActions';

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
type TouchKind = 'rub' | 'pinch';
type TouchTarget = 'self' | 'peer';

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
/**
 * 按住不动时的心跳间隔。对端给远端手势设了 400ms 的过期兜底（防止对端断线后
 * 手势卡在脸上），按住不动时位移和 on 都不变，纯去重会让帧停发 —— 对端 400ms 后
 * 自动松手，表现为「本方一直捏着，对方看捏一下就放」。
 *
 * 心跳不能依赖渲染循环：手停了、鼠标也不动时渲染循环会停，所以这里自己起定时器。
 */
const holdHeartbeatMs = 200;
interface Sent { x: number; y: number; on: boolean; at: number }
const lastSent = new Map<string, Sent>();

export function sendTouch(target: TouchTarget, kind: TouchKind, x: number, y: number, on: boolean, to?: string): void {
  const key = `${target}:${kind}:${to ?? ''}`;
  const previous = lastSent.get(key);
  const now = performance.now();
  if (previous) {
    const moved = Math.abs(previous.x - x) > 0.4 || Math.abs(previous.y - y) > 0.4;
    const toggled = previous.on !== on;
    // 抬手必须立刻发，否则对端会一直捏着；位移攒到节拍点再发；按住不动靠心跳。
    // 松手之后调用方每帧还会发 on:false（手势已结束），那种重复帧直接吞掉。
    if (!toggled && (moved ? now - previous.at < minGapMs : on ? now - previous.at < holdHeartbeatMs : true)) return;
  }
  lastSent.set(key, { x, y, on, at: now });
  void tauri?.core.invoke('send_companion_touch', { target, kind, x, y, on, to: to ?? null }).catch(() => {});
  armHeartbeat(target, kind, on, to);
}

/** 按住期间每 holdHeartbeatMs 重发一次同样的帧，给对端的 TTL 续期。 */
function armHeartbeat(target: TouchTarget, kind: TouchKind, on: boolean, to?: string): void {
  const key = `${target}:${kind}:${to ?? ''}`;
  const existing = heartbeats.get(key);
  if (!on) {
    if (existing) {
      window.clearTimeout(existing);
      heartbeats.delete(key);
    }
    return;
  }
  if (existing) return;
  const beat = () => {
    heartbeats.delete(key);
    const current = lastSent.get(key);
    // 还按着就续一帧并安排下一次；松手了（或期间有位移帧刷新过时间戳）就停。
    if (!current?.on) return;
    const now = performance.now();
    if (now - current.at >= holdHeartbeatMs) {
      lastSent.set(key, { x: current.x, y: current.y, on: true, at: now });
      void tauri?.core.invoke('send_companion_touch',
        { target, kind, x: current.x, y: current.y, on: true, to: to ?? null }).catch(() => {});
    }
    armHeartbeat(target, kind, true, to);
  };
  const timer = window.setTimeout(beat, holdHeartbeatMs);
  heartbeats.set(key, timer);
}

const heartbeats = new Map<string, number>();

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
// 从引擎的类型派生，不手写枚举 —— 上游加待机动作时这里自动跟上，
// 之前手写的时候漏过 cheekRub，对端收到帧演不了。
// 外部角色包的时间线动作直接把 action id 当作 kind 透传（中继只校验标识符格式），
// 所以这里放宽成 string，但保留 IdleKind 的字面量提示。
type AnimKind = IdleKind | 'entrance' | 'exit' | (string & {});

export interface AnimPayload {
  id: string;
  kind: AnimKind;
  on: boolean;
  /**
   * 只对手动触发的长动作有值：这段演多久（毫秒）。
   * 带上它，对端才会和发起方一样免疫键鼠打断、到点自己收尾；
   * 自动待机不带，两端仍按原有的深度睡眠阈值走。
   */
  ms?: number;
  /**
   * 这段动作已经演了多久（毫秒）。只有随 state 帧补发时才有 ——
   * 对端中途进房间，靠它把姿态进度对齐（睡觉的头越垂越低）。
   */
  elapsed?: number;
}

let lastAnim = '';

/**
 * 长待机状态。和 sendAnim 分开：待机是状态（空闲了多久），不是某个动作。
 * null = 不再待机。
 */
export function sendIdle(elapsedMs: number | null): void {
  void tauri?.core.invoke('set_companion_idle', { elapsedMs }).catch(() => {});
}

export function sendAnim(kind: AnimKind, on: boolean, ms?: number): void {
  const key = `${kind}:${on}:${ms ?? ''}`;
  // 同一个动画重复触发时不必再发（进场/离场各只有一次，摸鱼可能连续起停）。
  if (key === lastAnim) return;
  lastAnim = key;
  void tauri?.core.invoke('send_companion_anim', { kind, on, ms: ms ?? null }).catch(() => {
    // 没发出去（还没连上/没进房间）时把去重键清掉，否则进房间后同一条会被永久吞掉。
    if (lastAnim === key) lastAnim = '';
  });
}
