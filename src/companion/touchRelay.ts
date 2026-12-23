import { tauri } from '../desktopApi';
import type { IdleKind } from '../idleActions';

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

// 移动帧约 30 Hz。静止时独立续期，对端 400ms 没收到消息会自动松手。
const minGapMs = 33;
const holdHeartbeatMs = 200;
const touches = new Map<string, ReturnType<typeof startTouch>>();

function startTouch(target: TouchTarget, kind: TouchKind, x: number, y: number, to?: string) {
  let sentX = x;
  let sentY = y;
  let sentAt = 0;
  let timer: number;
  let moving = false;

  function emit(on: boolean): void {
    void tauri?.core.invoke('send_companion_touch', { target, kind, x, y, on, to: to ?? null }).catch(() => {});
  }

  // 每个手势只有一个定时器。发出最新坐标后，从这一刻重新计算心跳间隔。
  function send(): void {
    moving = false;
    sentX = x;
    sentY = y;
    sentAt = performance.now();
    emit(true);
    timer = window.setTimeout(send, holdHeartbeatMs);
  }

  send();
  return {
    move(nextX: number, nextY: number) {
      x = nextX;
      y = nextY;
      if (moving || (Math.abs(x - sentX) <= 0.4 && Math.abs(y - sentY) <= 0.4)) return;
      window.clearTimeout(timer);
      const wait = minGapMs - (performance.now() - sentAt);
      if (wait <= 0) send();
      else {
        moving = true;
        timer = window.setTimeout(send, Math.ceil(wait));
      }
    },
    release() {
      window.clearTimeout(timer);
      x = y = 0;
      emit(false);
    },
  };
}

export function sendTouch(target: TouchTarget, kind: TouchKind, x: number, y: number, on: boolean, to?: string): void {
  if (!tauri || (target === 'peer' && !to?.trim())) return;
  const key = `${target}:${kind}:${to ?? ''}`;
  const active = touches.get(key);
  if (!on) {
    if (!active) return;
    active.release();
    touches.delete(key);
  } else if (active) {
    active.move(x, y);
  } else {
    touches.set(key, startTouch(target, kind, x, y, to));
  }
}

window.addEventListener('pagehide', () => {
  for (const touch of touches.values()) touch.release();
  touches.clear();
});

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
  ms?: number | null;
  /**
   * 这段动作已经演了多久（毫秒）。只有随 state 帧补发时才有 ——
   * 对端中途进房间，靠它把姿态进度对齐（睡觉的头越垂越低）。
   */
  elapsed?: number | null;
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
