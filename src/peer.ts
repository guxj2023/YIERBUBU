/**
 * 对方窗口：一个纯展示的桌宠。
 *
 * 这里不画任何东西 —— 场景、手、待机动作、入场退场全在 petScene.ts，
 * 和主窗用的是同一个引擎。这个文件只做两件事：
 *   1. 从窗口标签解析出「我是哪个对端」
 *   2. 把 Rust 直接调进来的帧翻译成 PetScene 的方法
 */
import './style.css';
import './keyProjection.css';
import type { PetPreferences } from './desktopApi';
import { tauri } from './desktopApi';
import { mouseButtonFromOp } from './mouse';
import type { AnimPayload } from './touchRelay';
import { createPetScene, type PetScene } from './petScene';
import { visibleCharacter } from './characters';

interface PeerState {
  id: string;
  character: string;
  /** 对端当前的键盘配列。这边按它的配列画键盘，对方的按键才对得上位置。 */
  keyboardLayout?: string;
  /** Rust 侧记的最近一次动作帧。窗口建好时回放，补上加载期间丢的那一帧。 */
  anim?: string | null;
}

const canvas = document.querySelector<HTMLCanvasElement>('#peer-scene');
const context = canvas?.getContext('2d');

if (!canvas || !context) {
  throw new Error('对方桌宠的画面需要 Canvas 2D。');
}

/** 从窗口标签 peer-<id> 解析出对端 id。 */
function ownPeerId(): string | null {
  const label = tauri?.window.getCurrentWindow().label;
  if (!label?.startsWith('peer-')) return null;
  const id = label.slice(5);
  return id || null;
}

const myId = ownPeerId();
let scene: PetScene | null = null;

/** 这个窗口只负责 id 匹配的帧。解析不出 id 就一概不画。 */
function isMine(payload: { id?: string } | null | undefined): boolean {
  // Rust 那边万一序列化失败会传 null 进来，直接读 .id 会抛错把这一帧连同
  // 后面的处理一起打断，所以先挡一下。
  return Boolean(myId) && payload?.id === myId;
}

/** 把对端的操作字符串翻译成引擎输入。和主窗 pet-input 走的是同一套 hold/release/moveMouse。 */
function applyOp(scene: PetScene, op: string): void {
  // 对方任何输入都算「他在忙」：引擎的 recordActivity 会收掉待机动作，
  // 和主窗 wakeFromIdle 一个道理。
  scene.recordActivity();

  if (op.startsWith('移动鼠标')) {
    const match = /([+-]\d+),([+-]\d+)/.exec(op);
    if (match) scene.moveMouse(Number(match[1]) * 0.6, Number(match[2]) * 0.6);
    return;
  }
  // 点击：op 里带的是哪个键就演哪个键。
  const button = mouseButtonFromOp(op);
  if (button) {
    scene.pressMouseButton(button);
    return;
  }
  if (op === '滚轮') {
    scene.scrollWheel();
    return;
  }
  if (!op.startsWith('按 ')) return;
  // 对端只给按键名，按本机键位映射（键鼠方向是本端设置）。
  // 用的是这边键盘当前的配列（已按对端设置同步过），不是默认 87。
  const source = `peer:${op}`;
  scene.holdCode(source, op.slice(2));
  window.setTimeout(() => scene.release(source), 140);
}

/** 动作帧：telegraph 给引擎。角色兼容判断交给引擎的 setIdle。 */
function applyAnim(scene: PetScene, payload: AnimPayload): void {
  const kind = String(payload.kind);
  if (kind === 'entrance') {
    scene.setEntrance(payload.on);
    return;
  }
  if (kind === 'exit') {
    scene.setExit(payload.on);
    return;
  }
  // 其余都是待机动作（喝茶、玩手机、钓鱼、睡觉……），引擎自己按角色筛。
  scene.setIdle(kind as Parameters<PetScene['setIdle']>[0], payload.on);
}

async function start(): Promise<void> {
  // __peer 必须在第一时间挂上。
  //
  // 窗口是收到 hello 之后建的，Rust 紧接着就把 entrance / anim 帧 eval 进来。
  // 那些帧到的时候 createPetScene 还没 await 完，__peer 不存在就直接丢了 ——
  // 入场动画看不到就是这么来的。
  //
  // 所以先挂一个缓冲版本：帧先排队，scene 就绪后一次性回放。
  type Pending = { fn: string; args: unknown[] };
  const pending: Pending[] = [];

  const dispatch = (fn: string, args: unknown[]): void => {
    const target = scene as unknown as Record<string, (...a: unknown[]) => void> | null;
    if (!target) {
      pending.push({ fn, args });
      return;
    }
    target[fn](...args);
  };

  (window as unknown as { __peer: unknown }).__peer = {
    onPrefs: (payload: PetPreferences) => dispatch('applyPrefs', [payload]),
    onState: (payload: PeerState) => {
      if (!isMine(payload)) return;
      dispatch('_setCharacter', [payload.character]);
      // 第一条 state 只是"认人"：从下一条起换角色才演交接。
      dispatch('markPeerIdentified', []);
      if (payload.keyboardLayout) dispatch('setPeerLayout', [payload.keyboardLayout]);
    },
    onAnim: (payload: AnimPayload) => {
      if (!isMine(payload)) return;
      dispatch('_anim', [payload]);
    },
    onTouch: (payload: { id?: string; target: string; kind: string; x: number; y: number; on: boolean }) => {
      if (!isMine(payload) || payload.target !== 'self') return;
      dispatch('setRemoteTouch', [payload.kind === 'rub' ? 'head' : 'cheek', payload.x, payload.y, payload.on]);
    },
    onOp: (payload: { id?: string; op: string }) => {
      if (!isMine(payload)) return;
      dispatch('_op', [payload.op]);
    },
  };

  // 和主窗用同一个引擎。local:false = 不挂本机输入、不自己计时外发。
  scene = await createPetScene(canvas!, context!, null, null, { local: false, peerId: myId ?? undefined });

  // 给引擎补两个中转方法，让上面的 dispatch 能按统一名字调。
  const sc = scene as unknown as Record<string, (...a: unknown[]) => void>;
  sc._setCharacter = (who: unknown) => scene?.setCharacter(visibleCharacter(who));
  sc._anim = (payload: unknown) => applyAnim(scene!, payload as AnimPayload);
  sc._op = (op: unknown) => applyOp(scene!, String(op));

  // 启动时补一次本机设置（透明度、键鼠方向、投影），和主窗同一份数据。
  if (tauri) {
    try {
      const { preferences } = await tauri.core.invoke<{ preferences: PetPreferences }>('get_pet_settings');
      scene.applyPrefs(preferences);
    } catch {
      // 读不到就用引擎的默认值
    }
  }

  // 把 scene 就绪之前排队的帧放出来。顺序保持原样。
  for (const item of pending) dispatch(item.fn, item.args);
  pending.length = 0;

  // 再补一次 Rust 侧记的最近一帧动作：上面的缓冲只覆盖「__peer 已挂但 scene 未就绪」，
  // 更早的帧（__peer 还不存在时）只有 Rust 那边记着。
  if (tauri) {
    try {
      const view = await tauri.core.invoke<{ peers: PeerState[] }>('get_companion');
      const mine = myId ? view.peers.find((p) => p.id === myId) : undefined;
      if (mine) {
        scene.setCharacter(visibleCharacter(mine.character));
        if (mine.anim) {
          try {
            const frame = JSON.parse(mine.anim) as AnimPayload & { id?: string };
            if (isMine(frame)) applyAnim(scene, frame);
          } catch {
            // 坏帧当没有
          }
        }
      }
    } catch {
      // 还没连上就保持默认画面
    }
  }
}

// start() 必须被调用。之前这里漏了这一行（fad181c 加 pending 队列时丢的），
// 窗口加载后 __peer 从不存在，Rust 直接 eval 的帧全部静默短路 ——
// 入场/退场、动作、角色一概不生效。构建时 start 还被 tree-shaking 整个删掉，
// 产物只剩 0.4 kB，从代码上完全看不出问题。
void start();
