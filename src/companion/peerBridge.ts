import type { PetPreferences } from '../desktopApi';
import type { MouseButton } from '../mouse';
import type { AnimPayload, TouchPayload } from './touchRelay';

interface PeerSceneInput {
  prefs(payload: PetPreferences): void;
  state(payload: Record<string, unknown>): void;
  anim(payload: AnimPayload): void;
  idle(elapsedMs: number | null): void;
  touch(target: 'head' | 'cheek', x: number, y: number, on: boolean): void;
  menu(kind: 'rub' | 'pinch' | 'headStack'): void;
  recordActivity(): void;
  canPress(): boolean;
  press(source: string, code: string): void;
  release(source: string): void;
  moveMouse(x: number, y: number): void;
  setMouseButton(button: MouseButton, down: boolean): void;
  scrollWheel(): void;
}

// 原生窗口可能在画布初始化前收到消息。只向原生端暴露 api。
export function createPeerBridge() {
  type Task = (scene: PeerSceneInput) => void;
  let scene: PeerSceneInput | undefined;
  const pending: Task[] = [];
  function run(task: Task) {
    if (scene) task(scene);
    else pending.push(task);
  }
  const api = {
    onPrefs: (payload: PetPreferences) => run(s => s.prefs(payload)),
    onState: (payload: Record<string, unknown>) => run(s => s.state(payload)),
    onAnim: (payload: AnimPayload) => run(s => s.anim(payload)),
    onIdle: (payload: { elapsedMs?: number | null }) => run(s => s.idle(payload?.elapsedMs ?? null)),
    onTouch(payload: TouchPayload) {
      if (payload?.target !== 'self') return;
      run(s => s.touch(payload.kind === 'rub' ? 'head' : 'cheek', Number(payload.x) || 0,
        Number(payload.y) || 0, Boolean(payload.on)));
    },
    onOp: (payload: { op?: string }) => run(s => applyPeerOp(s, String(payload?.op ?? ''))),
    playTouchFromMenu: (kind: string) => run(s => s.menu(
      kind === 'pinch' || kind === 'headStack' ? kind : 'rub',
    )),
  };
  return {
    api,
    ready(target: PeerSceneInput) {
      scene = target;
      for (const task of pending.splice(0)) task(target);
    },
  };
}

function peerMouseButton(name: string): MouseButton | null {
  return name === '左键' ? 'left' : name === '右键' ? 'right' : name === '中键' ? 'middle' : null;
}

function applyPeerOp(scene: PeerSceneInput, op: string): void {
  scene.recordActivity();
  // 松开帧不受手动动作/退场影响：先把按住状态收掉，否则手会一直按着。
  if (op.startsWith('松开 ')) {
    scene.release(`peer:按 ${op.slice(3)}`);
    return;
  }
  if (op.startsWith('松开')) {
    const released = peerMouseButton(op.slice(2));
    if (released) scene.setMouseButton(released, false);
    return;
  }
  if (!scene.canPress()) return;
  if (op.startsWith('移动鼠标')) {
    const match = /([+-]\d+),([+-]\d+)/.exec(op);
    if (match) scene.moveMouse(Number(match[1]), Number(match[2]));
    return;
  }
  if (op.startsWith('按下')) {
    const pressed = peerMouseButton(op.slice(2));
    if (pressed) scene.setMouseButton(pressed, true);
    return;
  }
  if (op === '滚轮') {
    scene.scrollWheel();
    return;
  }
  if (!op.startsWith('按 ')) return;
  const code = op.slice(2);
  scene.press(`peer:按 ${code}`, code);
}
