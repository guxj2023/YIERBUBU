import { applyLocalPrefs, localPrefs, setOpacity, watchLocalPrefs } from './localPrefs';
import {
  defaultKeyboardLayout, isKeyboardLayout, isMainTypingKey, keyAtPoint, keyForCode, keyHand, keyPoint, keyPosition,
  type KeyboardLayout, type KeyPlacement,
} from './keyboard';
import {
  addMouseClickEffect, drawMouseClickEffects, emptyMouseButtonDepths, mouseGripPoint, mouseHomeFor,
  type MouseButton, type MouseClickEffect, type MousePosition,
} from './mouse';
import { drawBearScene, drawSceneChair, scene, type Character, type HeadHitArea, type HeadRubMotion, type PawMotion } from './bearScene';
import { drawFishingFrame, fishingEntryFrame, fishingFrameMs } from './fishing';
import { fishingChairMotion, fishingEnterMs, fishingHandoff } from './fishingChairMotion';
import { smoothStep } from './drawUtils';
import {
  bobaDurationMs, deepSleepIdleMs, deskIdleEnterMs, deskIdleExitPoseAt, deskIdleFrameMs, deskIdlePoseAt, idleDelayMs,
  isLateNight, shortIdleCooldownMs, teaDurationMs, shortIdleMaxMs, shortIdleMinMs, shortIdleTriggerChance, type DeskIdlePose,
  type IdleKind,
} from './idleActions';
import { characterSwitchMs, drawCharacterSwitch, switchSpritesReady } from './characterSwitch';
import { drawEntrance, entranceMs } from './entrance';
import { drawExit, exitMs, redrawWhenExitLoads, releaseExitBuffer } from './exit';
import { drawStretchFrame } from './stretch';
import { stretchChairMotion, stretchDurationMs } from './stretchMotion';
import { whistleDurationMs } from './whistle';
import { drawMakeupFrame } from './makeup';
import { makeupDurationMs, makeupNextFrameIn } from './makeupMotion';
import { nosePickDurationMs, nosePickNextFrameIn } from './nosePick';
import { noodleDurationMs } from './noodle';
import { drumstickDurationMs } from './drumstick';
import { drawCheekRubFrame } from './cheekRub';
import { cheekRubDurationMs, cheekRubExitDuration } from './cheekRubMotion';
import { drawCheekPinchFrame, type CheekPinchMotion } from './cheekPinch';
import {
  addCanvasKeyProjection, clearCanvasKeyProjections, clearDomKeyProjections, drawCanvasKeyProjections,
  showKeyProjection, type CanvasKeyProjection,
} from './keyProjection';
import { defaultRestReminder, tauri, type PassThroughCursor, type PetPreferences, type PetSettings, type PreferenceChange } from './desktopApi';
import { onPeerTouch, sendTouch } from './touchRelay';
import { visibleCharacter } from './characters';
import {
  drawRestReminderButton, drawRestReminderTitle, positionRestReminderButton, restReminderButtonDelayMs,
  restReminderResponseMs, restReminderSceneOffset, restReminderTitleFrameMs,
} from './restReminder';

const typingIdleDelayMs = 450;
const passThroughHoverOpacity = 50;
const passThroughHoverRecheckMs = 100;
const contactProgress = 0.75;
const minTapProgress = 0.94;
const changeKeySeconds = 0.06;
/**
 * 鼠标停了多久把手收回键盘。本机和对端用同一个值：对端收到的 op 帧节流
 * 已经和本机事件密度对齐（鼠标移动 / 滚轮都是 50ms），350ms 余量够扛网络抖动。
 * 之前给对端 700 是补偿 250ms 的滚轮节流 —— 结果对端比本机晚收手一倍，
 * 看着像两边不同步。根因在帧密度，不在超时。
 */
const mouseIdleDelayMs = 350;
/**
 * 远端手势的过期时间。发送侧按住不动时会每 200ms 发一次心跳（touchRelay.ts），
 * 这里只要明显大于心跳间隔，就不会在按住时误松手；对端真断线了，400ms 后手势
 * 自动停，不会卡在脸上。
 */
const touchTtlMs = 400;
/**
 * 菜单触发的揉头/捏脸持续多久。
 * 真实拖拽是按多久算多久；菜单是一次点击，得给个够看清的长度 ——
 * 400ms 刚抬手就没了，看不出在揉。1.2 秒大约是「揉两下」的观感。
 * 手势期间协同帧每 200ms 心跳续期，对端也会跟着演这么久。
 */
const menuTouchMs = 1_200;
/**
 * 菜单手动触发的长动作演多久 —— 按各自动作的一个完整周期算，不拍脑袋。
 *
 * 约定和短动作一致（teaDurationMs = 进入 + 一轮；bobaDurationMs = 进入 + N 轮）：
 * - fishing：进入 1740 + 20 帧 × 90ms 的一轮 × 2 轮。一轮里拍鱼、眨眼、
 *   气泡文字各变一次，两轮约 5.3 秒够看清。
 * - phone / sleep：这两个是持续状态机，没有"一轮"的概念，进入之后就是稳态。
 *   取进入 + 一段稳态，够看清动作即可。
 */
const fishingCycleMs = 20 * 90; // fishing.ts: frameCount × fishingFrameMs
const manualIdleMs: Partial<Record<IdleKind, number>> = {
  fishing: 1_740 + fishingCycleMs * 2, // 两轮：拍鱼两下、眨一次眼
  phone: 1_650 + 2_500,
  sleep: 2_300 + 2_500,
};
/** 对端点击的按下时长：只看得到一下，长了像卡住。 */
const mouseButtonPressMs = 120;
const keyReleaseForMouse = 0.38;
const headRubRadius = 78;
const windowDragThreshold = 4;
const rapidKeyGapMs = 300;
const sweatDelayMs = 3_000;
const sweatFadeMs = 240;
const fishingExitMs = 1_340;
const fishingCycleStartMs = fishingEnterMs * fishingHandoff;
const fishingEntryOffsetMs = 62;
const restReminderAnnouncement = '休息时间到';

type PetAction =
  | { kind: 'key' | 'backgroundKey'; code: string; down: boolean }
  | { kind: 'mouse'; dx: number; dy: number }
  | { kind: 'scroll' }
  | { kind: 'mouseButton'; button: MouseButton; down: boolean }
  | { kind: 'activity' }
  | { kind: 'reset' };

const petWindow = tauri?.window.getCurrentWindow();
if (petWindow) document.documentElement.classList.add('desktop-pet');

interface KeyMotion {
  key: KeyPlacement;
  holds: number;
  progress: number;
  completingTap: boolean;
  expandedMousePaw: boolean;
}

interface MouseButtonMotion {
  held: boolean;
  progress: number;
  completingTap: boolean;
}

const mouseButtonOrder: readonly MouseButton[] = ['left', 'right', 'middle'];
const mouseButtonLabels: Record<MouseButton, string> = {
  left: '左键',
  right: '右键',
  middle: '滚轮键',
};

function mouseButtonFromDom(button: number): MouseButton | undefined {
  if (button === 0) return 'left';
  if (button === 1) return 'middle';
  if (button === 2) return 'right';
  return undefined;
}

interface HandTarget {
  id: KeyPlacement | 'mouse';
  pose: PawMotion;
}

interface HandMotion {
  target: HandTarget['id'] | null;
  pose: PawMotion | null;
  from: PawMotion | null;
  travel: number;
}

interface HeadRubGesture {
  pointerId: number;
  start: MousePosition;
  offset: MousePosition;
}

interface PendingKeyTap {
  pointerId: number;
  start: MousePosition;
  key: KeyPlacement;
}

interface FishingMotion {
  amount: number;
  elapsedMs: number;
}

type LongIdleKind = 'fishing' | 'phone';
type RestReminder =
  | { phase: 'rubbing'; respondBy: number | null }
  | { phase: 'closing'; rubbingElapsedMs: number; stretch: boolean }
  | { phase: 'stretching' };

const shortIdleActions = {
  tea: { durationMs: teaDurationMs, weight: 2 },
  boba: { durationMs: bobaDurationMs, weight: 2 },
  noodle: { durationMs: noodleDurationMs, weight: 0 },
  drumstick: { durationMs: drumstickDurationMs, weight: 0 },
  cheekRub: { durationMs: cheekRubDurationMs, weight: 2 },
  stretch: { durationMs: stretchDurationMs, weight: 2 },
  whistle: { durationMs: whistleDurationMs, weight: 1 },
  makeup: {
    durationMs: makeupDurationMs, weight: 2, nextFrameIn: makeupNextFrameIn,
    ready: (character: Character) => character === '一二',
  },
  nosePick: {
    durationMs: nosePickDurationMs, weight: 2, nextFrameIn: (elapsedMs: number) => nosePickNextFrameIn(elapsedMs, deskIdleFrameMs),
    ready: (character: Character) => character === '布布',
  },
};
type ShortIdleKind = keyof typeof shortIdleActions;
const shortIdleKinds = Object.keys(shortIdleActions) as ShortIdleKind[];

function isShortIdle(kind: string): kind is ShortIdleKind {
  return Object.hasOwn(shortIdleActions, kind);
}

/** 菜单里能手动点的动作：短待机全部 + 钓鱼 / 玩手机 / 趴睡。
 *  角色限制直接问 shortIdleActions 的 ready，不另写一套 —— 以前这里
 *  自己判断 makeup/nosePick，和 ready 里的是两份，容易改漏。 */
function isPlayableKind(kind: string, who: Character): kind is IdleKind {
  if (kind === 'fishing' || kind === 'phone' || kind === 'sleep') return true;
  const action = shortIdleActions[kind as ShortIdleKind];
  if (!action) return false;
  return !('ready' in action) || action.ready(who);
}

function pickShortIdle(character: Character): ShortIdleKind {
  const available = shortIdleKinds.filter(kind => {
    const action = shortIdleActions[kind];
    return action.weight > 0 && (!('ready' in action) || action.ready(character));
  });
  let draw = Math.random() * available.reduce((total, kind) => total + shortIdleActions[kind].weight, 0);
  for (const kind of available) {
    draw -= shortIdleActions[kind].weight;
    if (draw < 0) return kind;
  }
  return available[available.length - 1];
}

function randomShortIdleDelay(): number {
  return shortIdleMinMs + Math.random() * (shortIdleMaxMs - shortIdleMinMs);
}

type IdleExit =
  | { kind: 'fishing'; at: number; elapsedMs: number }
  | { kind: 'desk'; at: number; from: DeskIdlePose; manual?: boolean };

const idleDescriptions: Record<IdleKind, string> = {
  fishing: '正在摸鱼',
  phone: '正在偷偷玩手机',
  tea: '正在喝热茶',
  boba: '正在喝珍珠奶茶',
  noodle: '正在吃泡面',
  drumstick: '正在吃鸡腿',
  cheekRub: '正在揉脸',
  stretch: '正在伸懒腰',
  whistle: '正在吹口哨',
  makeup: '正在补妆',
  nosePick: '正在抠鼻屎',
  sleep: '正在打瞌睡',
};

function idleEnterDuration(kind: IdleKind): number {
  return kind === 'fishing' ? fishingEnterMs : deskIdleEnterMs[kind];
}

/** 场景引擎的输入接口。
 *
 *  主窗把本机输入翻译后调这些方法；对方窗口把对端帧翻译后调同样的方法。
 *  两条路走的是同一套状态机和同一套 render —— 现象才可能一致。
 */
export interface PetScene {
  hold(source: string, key: KeyPlacement): void;
  /**
   * 按物理键码按下。对方窗口必须用这条：它的键盘配列是对端的，
   * 调用方手里只有 code，查键位得走当前配列，不能拿默认 87 去查。
   */
  holdCode(source: string, code: string): void;
  release(source: string): void;
  moveMouse(dx: number, dy: number): void;
  /** 点击或滚轮：鼠标抖一下，爪子跟着动。主窗和对方窗口共用。 */
  /** 滚轮：对端只发「滚了一下」，这里演一次小幅位移。 */
  scrollWheel(): void;
  /** 对端点了一下具体的键：按下再自动抬起，演的是 main 里那套点击动作。 */
  pressMouseButton(button: MouseButton): void;
  /** 对方窗口收到第一条 state 之后调用：之后换角色才走交接动画。 */
  markPeerIdentified(): void;
  recordActivity(): void;
  resetInput(): void;
  setIdle(kind: IdleKind, on: boolean, ms?: number): void;
  setEntrance(on: boolean): void;
  setExit(on: boolean): void;
  setCharacter(next: Character): void;
  applyPrefs(prefs: PetPreferences): void;
  /** 对方窗口按对端的键盘配列重画。主窗忽略。 */
  setPeerLayout(layout: string): void;
  setRemoteTouch(target: 'head' | 'cheek', x: number, y: number, on: boolean): void;
  /** 菜单里点「揉揉头 / 捏捏脸」：当成这个窗口自己的一次手势播一遍，协同由它自己发。 */
  playTouchFromMenu(kind: 'rub' | 'pinch'): void;
  scenePoint(event: PointerEvent): MousePosition;
  isOnHead(point: MousePosition): boolean;
  isOnCheek(point: MousePosition): boolean;
  headArea(): HeadHitArea | null;
  setInputEnabled(enabled: boolean): void;
}

/** 场景引擎的选项。 */
export interface PetSceneOptions {
  /** true=主窗：绑定本机输入、动作自己计时并外发；false=对方窗口：只由外部驱动。 */
  local: boolean;
  /** 动作状态变化时通知外部。主窗用它发 anim 帧，对方窗口不传。 */
  onAnim?: (kind: IdleKind | 'entrance' | 'exit', on: boolean, ms?: number) => void;
  /** 对方窗口代表的那个人。揉他的宠物时用来指定投给谁。 */
  peerId?: string;
}

function pressDepthAt(progress: number): number {
  return Math.max(0, (progress - contactProgress) / (1 - contactProgress));
}

function keyTarget(motion: KeyMotion | null, devicesFacePet: boolean, keyboardLayout: KeyboardLayout): HandTarget | null {
  if (!motion) return null;
  const depth = pressDepthAt(motion.progress);
  return {
    id: motion.key,
    pose: {
      aim: keyPoint(motion.key, depth, devicesFacePet, keyboardLayout),
      swing: Math.min(1, motion.progress / contactProgress),
      pressDepth: depth,
    },
  };
}

function updateHand(hand: HandMotion, target: HandTarget | null, seconds: number): boolean {
  if (!target) {
    hand.target = null;
    hand.pose = null;
    hand.from = null;
    return false;
  }

  const next = target.pose;
  if (hand.target !== target.id) {
    hand.target = target.id;
    hand.from = hand.pose;
    hand.travel = 0;
  }

  // 同一只爪换键或在键盘和鼠标之间切换时，从当前画面接着走。
  hand.travel = Math.min(1, hand.travel + seconds / changeKeySeconds);
  if (hand.from && hand.travel < 1) {
    const mix = hand.travel * hand.travel * (3 - 2 * hand.travel);
    const from = hand.from;
    hand.pose = {
      aim: { x: from.aim.x + (next.aim.x - from.aim.x) * mix, y: from.aim.y + (next.aim.y - from.aim.y) * mix },
      swing: Math.max(0, from.swing + (next.swing - from.swing) * mix - 0.26 * Math.sin(Math.PI * mix)),
      pressDepth: from.pressDepth + (next.pressDepth - from.pressDepth) * mix,
      mouseGrip: (from.mouseGrip ?? 0) * (1 - mix) + (next.mouseGrip ?? 0) * mix,
    };
    return true;
  }

  hand.pose = next;
  hand.from = null;
  return false;
}

function approach(value: number, target: number, blend: number, tolerance: number): number {
  const next = value + (target - value) * blend;
  return Math.abs(next - target) < tolerance ? target : next;
}

export async function createPetScene(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  statusElement: HTMLParagraphElement | null,
  characters: HTMLFieldSetElement | null,
  options: PetSceneOptions,
): Promise<PetScene> {
  // 对方窗口没有状态栏。用一个游离元素做代理，省得每处都判空。
  const status = statusElement ?? document.createElement('p');
  const header = characters?.closest('header') ?? null;
  const stage = canvas.closest<HTMLDivElement>('.scene-stage')!;
  const projectionControl = document.querySelector<HTMLInputElement>('#pet-key-projection');
  const layoutControl = document.querySelector<HTMLSelectElement>('#pet-keyboard-layout');
  const projectionLayer = document.querySelector<HTMLDivElement>('#key-projections')!;
  // 休息提醒只在主窗跑：对方窗口没有设置 UI，也没有这个按钮。
  // The native button owns input and focus. The canvas also paints it for X11's native presentation.
  const restButton = options.local
    ? document.querySelector<HTMLButtonElement>('#rest-reminder-acknowledge')
    : null;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (restButton) positionRestReminderButton(restButton);
  let inputEnabled = true;
  let projectionEnabled = projectionControl?.checked ?? false;
  let restPreferences = defaultRestReminder;
  const depths = new Map<KeyPlacement, number>();
  const initialLayout: KeyboardLayout = layoutControl && isKeyboardLayout(layoutControl.value)
    ? layoutControl.value
    : defaultKeyboardLayout;
  const mouse = { ...mouseHomeFor(initialLayout) };
  /// 对方窗口的鼠标走"目标 + 逼近"：帧间隔 50ms，直接赋值就是一格一格跳。
  /// 本机事件密（16ms 一次），瞬时赋值反而是对的，所以只在对端窗口启用。
  const mouseGoal = { ...mouse };
  let mouseGliding = options.local ? 0 : 1;
  // 对端：收到一条 op 就从 mouseFrom 匀速走到 mouseGoal，走完一条 op 的时长。
  // 之前是每帧追 goal 的 31% —— goal 每 50ms 反向一次的话，mouse 永远追不到头，
  // 快速来回甩时幅度只剩四成。
  const mouseFrom = { ...mouse };
  let mouseGlideProgress = 1;
  const workstation = {
    pressDepths: depths,
    mouse,
    mouseButtons: { ...emptyMouseButtonDepths },
    devicesFacePet: false,
    keyboardLayout: initialLayout,
  };
  let baseOpacity = 100;
  let passThroughCursor: PassThroughCursor | null = null;
  let passThroughHovered = false;
  let lastHoverCheckAt = -Infinity;
  let leftMainUntil = -Infinity;
  let rightMainUntil = -Infinity;
  let typingIdleTimer: number | undefined;
  let typingLean = 0;
  let character = syncCharacter();
  // Linux X11 下要把画面推到原生窗口，别走 webview 合成。其他平台这几个量都是空/无效。
  const canvasProjections: CanvasKeyProjection[] = [];
  const displayContext = ctx;
  let frameBuffer: HTMLCanvasElement | undefined;
  let sceneOpacity = 100;
  let nativeFrameEnabled = true;
  let nativeFrameVisible = false;
  let nativeFrameTimer: number | undefined;
  let nativeFramePending = false;
  let nativeFrameDirty = false;

  if (tauri) {
    const { core } = tauri;
    try {
      const settings = await core.invoke<PetSettings>('get_pet_settings');
      inputEnabled = settings.inputEnabled;
      // 只有本机窗口用「我选的角色」。对方窗口画的是对端，角色由对端的
      // state 帧决定；这里跟着本机设置走的话，会先画成自己的角色，
      // 再切到对端角色，屏幕上就是一段「一二交接布布」的假过渡。
      if (options.local) {
        character = visibleCharacter(settings.preferences.character);
        syncCharacterRadio(character);
      }
      projectionEnabled = settings.preferences.keyProjection;
      restPreferences = settings.preferences.restReminder ?? defaultRestReminder;
      workstation.devicesFacePet = settings.preferences.devicesFacePet;
      passThroughCursor = settings.passThroughCursor ?? null;
      if (isKeyboardLayout(settings.preferences.keyboardLayout)) {
        workstation.keyboardLayout = settings.preferences.keyboardLayout;
        Object.assign(mouse, mouseHomeFor(workstation.keyboardLayout));
        // 下拉要反映真实布局，否则显示的和画出来的对不上。
        if (layoutControl) layoutControl.value = settings.preferences.keyboardLayout;
      }
      setBaseOpacity(settings.preferences.opacity);
      applyLocalPrefs(settings.preferences, { stage, projectionLayer });
      if (settings.linuxInput !== undefined && settings.linuxInput !== 'wayland') {
        const buffer = document.createElement('canvas');
        const drawingContext = buffer.getContext('2d');
        if (drawingContext) {
          frameBuffer = buffer;
          ctx = drawingContext;
          displayContext.globalCompositeOperation = 'copy';
        }
      }
    } catch (error) {
      console.error('读取桌宠设置失败', error);
    }
    canvas.tabIndex = 0;
    canvas.title = '按住头顶揉一揉，按住左脸颊捏一捏，拖动身体或键盘移动桌宠，右键打开桌宠菜单';
    canvas.addEventListener('contextmenu', (event) => {
      // 对方窗口也弹菜单（只有揉头 / 捏脸）。不 preventDefault 的话
      // WKWebView 会弹自己的 Reload —— 之前对方窗口右键就是那个。
      event.preventDefault();
      resetMouseButtons();
      clearMouseClickEffects(80);
      void core.invoke('open_pet_menu', { x: event.clientX, y: event.clientY }).catch((error: unknown) => {
        console.error('打开桌宠菜单失败', error);
        status.textContent = '打开桌宠菜单失败';
      });
    });
  } else {
    projectionControl?.addEventListener('change', () => {
      setProjectionEnabled(projectionControl.checked);
      reportPreference({ kind: 'keyProjection', value: projectionControl.checked });
    });
    layoutControl?.addEventListener('change', () => {
      if (!isKeyboardLayout(layoutControl.value)) return;
      setKeyboardLayout(layoutControl.value);
      reportPreference({ kind: 'keyboardLayout', value: layoutControl.value });
    });
    characters?.addEventListener('change', () => {
      const who = syncCharacter();
      selectCharacter(who);
      reportPreference({ kind: 'character', value: who });
    });
  }

  let selectedCharacter = character;
  /// 对方窗口是否已经知道对端是谁。第一次是「认人」，之后才是「换人」。
  let peerCharacterKnown = false;
  let characterSwitch: { to: Character; startedAt: number } | null = null;
  let gazeKey: KeyPlacement | undefined;
  let windowVisible = true;
  function isHidden(): boolean {
    return document.hidden || !windowVisible;
  }

  let entranceStartedAt: number | null = options.local && !isHidden() ? performance.now() : null;
  let exitStartedAt: number | null = null;
  const inputs = new Map<string, KeyMotion>();
  const motions = new Map<KeyPlacement, KeyMotion>();
  const mouseButtons: Record<MouseButton, MouseButtonMotion> = {
    left: { held: false, progress: 0, completingTap: false },
    right: { held: false, progress: 0, completingTap: false },
    middle: { held: false, progress: 0, completingTap: false },
  };
  const mouseClickEffects: MouseClickEffect[] = [];
  const left: HandMotion = { target: null, pose: null, from: null, travel: 1 };
  const right: HandMotion = { ...left };
  const headRub: HeadRubMotion = { x: 0, y: 0, amount: 0 };
  const cheekPinch: CheekPinchMotion = { x: 0, y: 0, amount: 0, returning: false };
  let headHitArea: HeadHitArea | null = null;
  let headRubGesture: HeadRubGesture | null = null;
  let cheekPinchGesture: HeadRubGesture | null = null;
  // 对端在我宠物身上的手势。带 400ms 有效期：对端不再发帧就当作松手，
  // 网络断了也不会一直捏着脸。
  let remoteRub: { x: number; y: number; expires: number } | null = null;
  let remotePinch: { x: number; y: number; expires: number } | null = null;
  let pendingKeyTap: PendingKeyTap | null = null;
  let pointer: MousePosition | null = null;
  let nativeMouse = false;
  let mouseIdleTimer: number | undefined;
  let frameId: number | null = null;
  let previousTime = 0;
  let typingStartedAt = -Infinity;
  let lastKeyPressAt = -Infinity;
  let sweat: { startedAt: number; lastPressAt: number } | null = null;
  let sweatIdleTimer: number | undefined;
  let lastActivityAt = performance.now();
  let activeIdle: { kind: IdleKind; startedAt: number; manual?: boolean; until?: number } | null = null;
  let idleExit: IdleExit | null = null;
  let pendingSleep = false;
  let lastLongIdle: LongIdleKind | null = null;
  let lastShortIdleEndedAt = -Infinity;
  let shortIdleAttemptedForAt = -1;
  let shortIdleDelayMs = randomShortIdleDelay();
  let idleTimer: number | undefined;
  let idleTimerAt = Infinity;
  let fishingFrameVisible = false;
  let restReminder: RestReminder | null = null;
  let restDueAt = Infinity;
  let restTimer: number | undefined;

  function clearRestTimer(): void {
    window.clearTimeout(restTimer);
    restTimer = undefined;
  }

  function armRestTimer(at: number): void {
    clearRestTimer();
    if (!options.local || !restButton || !Number.isFinite(at) || isHidden() || exitStartedAt !== null) return;
    const delay = Math.min(2_147_483_647, Math.max(1, Math.ceil(at - performance.now())));
    restTimer = window.setTimeout(() => {
      restTimer = undefined;
      if (performance.now() < at) armRestTimer(at);
      else render();
    }, delay);
  }

  function restartRestTimer(now: number): void {
    if (!options.local) return;
    restDueAt = restPreferences.enabled ? now + restPreferences.minutes * 60_000 : Infinity;
    armRestTimer(restDueAt);
  }

  function finishRestReminder(now: number): void {
    if (!restReminder) return;
    restReminder = null;
    if (restButton) restButton.hidden = true;
    restartRestTimer(now);
  }

  function dismissRestReminder(now: number, stretch: boolean): void {
    if (restReminder?.phase !== 'rubbing' || activeIdle?.kind !== 'cheekRub') return;
    restReminder = { phase: 'closing', rubbingElapsedMs: now - activeIdle.startedAt, stretch };
    if (restButton) restButton.hidden = true;
    clearRestTimer();
    beginIdleExit(now);
    scheduleMotion();
  }

  function advanceRestReminder(now: number): boolean {
    if (!options.local) return false;
    if (isHidden() || exitStartedAt !== null || entranceStartedAt !== null) return false;
    if (restReminder?.phase === 'rubbing' && activeIdle?.kind === 'cheekRub') {
      if (restReminder.respondBy === null) {
        if (now - activeIdle.startedAt >= restReminderButtonDelayMs) {
          restReminder.respondBy = now + restReminderResponseMs;
          if (restButton) restButton.hidden = false;
          armRestTimer(restReminder.respondBy);
        }
      } else if (now >= restReminder.respondBy) {
        dismissRestReminder(now, false);
        return true;
      }
      return false;
    }
    if (restReminder) {
      if (activeIdle || idleExit) return false;
      if (restReminder.phase === 'closing' && restReminder.stretch) {
        restReminder = { phase: 'stretching' };
        startIdle('stretch', now, true);
        scheduleIdleTick(now);
        scheduleMotion();
        return true;
      }
      finishRestReminder(now);
      return false;
    }
    if (now < restDueAt || characterSwitch || selectedCharacter !== character || idleExit
      || isManualInteractionActive() || headRubGesture || cheekPinchGesture || pendingKeyTap) return false;
    if (activeIdle) {
      beginIdleExit(now);
    } else {
      restDueAt = Infinity;
      restReminder = { phase: 'rubbing', respondBy: null };
      stopCheekPinch(true);
      clearInput(true, true);
      startIdle('cheekRub', now, true);
      armRestTimer(now + restReminderButtonDelayMs);
      scheduleIdleTick(now);
    }
    scheduleMotion();
    return true;
  }

  function setRestPreferences(next = defaultRestReminder): void {
    if (!options.local) return;
    if (restPreferences.enabled === next.enabled && restPreferences.minutes === next.minutes
      && restPreferences.condition === next.condition) return;
    restPreferences = next;
    const now = performance.now();
    if (!restReminder) restartRestTimer(now);
    else if (!next.enabled && restReminder.phase === 'rubbing') dismissRestReminder(now, false);
    else if (!next.enabled && restReminder.phase === 'closing') restReminder.stretch = false;
  }

  if (restButton) {
    restButton.addEventListener('click', () => {
      if (restReminder?.phase !== 'rubbing' || restReminder.respondBy === null) return;
      const now = performance.now();
      dismissRestReminder(now, now < restReminder.respondBy);
      render();
    });
    for (const event of ['pointerenter', 'pointerleave', 'pointerdown', 'pointerup', 'focus', 'blur']) {
      restButton.addEventListener(event, () => {
        if (!restButton.hidden) scheduleMotion();
      });
    }
  }

  function clearKeyProjections(): void {
    if (canvasProjections.length) {
      clearCanvasKeyProjections(canvasProjections);
      if (!isHidden()) queueMicrotask(render);
    }
    clearDomKeyProjections(projectionLayer);
  }

  // ---- 偏好、透明度与窗口 ----
  function setKeyboardLayout(next: KeyboardLayout): void {
    if (workstation.keyboardLayout === next) return;
    const prevHome = mouseHomeFor(workstation.keyboardLayout);
    const nextHome = mouseHomeFor(next);
    workstation.keyboardLayout = next;
    mouse.x = Math.max(nextHome.x - 10, Math.min(nextHome.x + 10, mouse.x + (nextHome.x - prevHome.x)));
    inputs.clear();
    motions.clear();
    depths.clear();
    gazeKey = undefined;
    finishKeyTap(false);
    clearKeyProjections();
    clearMouseClickEffects();
    if (left.target === 'mouse') left.from = null;
    else updateHand(left, null, 0);
    updateHand(right, null, 0);
    clearTypingIdle();
    scheduleMotion();
  }

  /// 穿透模式下光标是否压在角色身上（用像素 alpha 判断）。压在身上时把
  /// 整只桌宠降到半透明，提示「这里能点到」。
  function isCursorOnCharacter(cursor: PassThroughCursor): boolean {
    const target = ctx.canvas;
    if (target.width <= 0 || target.height <= 0) return false;
    const x = Math.min(target.width - 1, Math.max(0, Math.floor(cursor.x * target.width)));
    const y = Math.min(target.height - 1, Math.max(0, Math.floor(cursor.y * target.height)));
    return ctx.getImageData(x, y, 1, 1).data[3] > 0;
  }

  function applySceneOpacity(): void {
    const percentage = passThroughHovered && exitStartedAt === null
      ? Math.min(baseOpacity, passThroughHoverOpacity)
      : baseOpacity;
    if (sceneOpacity !== percentage) {
      sceneOpacity = percentage;
      if (frameBuffer && nativeFrameEnabled) {
        // Linux：透明度打在原生帧的 alpha 里，CSS 再改一次会双重变淡。
        queueNativeFrame();
      } else {
        // 普通 DOM 窗口（macOS/Windows）：只能靠 CSS。原来这条路径没人管，
        // 穿透悬停在这些平台上其实从没变淡过。
        setOpacity(stage, percentage);
      }
    }
  }

  function setBaseOpacity(percentage: number): void {
    baseOpacity = percentage;
    applySceneOpacity();
  }

  function syncPassThroughHover(force = false): void {
    if (!passThroughCursor || exitStartedAt !== null) {
      lastHoverCheckAt = -Infinity;
      if (!passThroughHovered) return;
      passThroughHovered = false;
      applySceneOpacity();
      return;
    }
    const now = performance.now();
    if (!force && now - lastHoverCheckAt < passThroughHoverRecheckMs) return;
    lastHoverCheckAt = now;
    const hovered = isCursorOnCharacter(passThroughCursor);
    if (passThroughHovered === hovered) return;
    passThroughHovered = hovered;
    applySceneOpacity();
  }

  /// 主窗自己的控件（角色、投影、配列）改了，要写回设置并通知其他窗口 ——
  /// 只改本地状态的话，重启回到旧值，对方窗口的键盘也不跟着换。
  function reportPreference(change: PreferenceChange): void {
    if (!options.local || !tauri) return;
    void tauri.core.invoke('set_pet_preference', { change }).catch((error: unknown) => {
      console.error('保存设置失败', error);
    });
  }

  function applyPrefs(prefs: PetPreferences): void {
    applyLocalPrefs(prefs, { stage, projectionLayer });
    setBaseOpacity(prefs.opacity);
    if (workstation.devicesFacePet !== prefs.devicesFacePet) {
      workstation.devicesFacePet = prefs.devicesFacePet;
      const home = mouseHomeFor(workstation.keyboardLayout);
      mouse.x = 2 * home.x - mouse.x;
      mouse.y = 2 * home.y - mouse.y;
      finishKeyTap(false);
      clearKeyProjections();
      if (left.target === 'mouse') left.from = null;
      else updateHand(left, null, 0);
      updateHand(right, null, 0);
      clearTypingIdle();
      scheduleMotion();
    }
    // 对方窗口的键盘配列由对端的 state 帧决定，不能用本机偏好覆盖 ——
    // 否则对端按下的键在这边画出来的位置是错的。
    if (options.local && isKeyboardLayout(prefs.keyboardLayout)) {
      setKeyboardLayout(prefs.keyboardLayout);
      if (layoutControl) layoutControl.value = prefs.keyboardLayout;
    }
    setProjectionEnabled(prefs.keyProjection);
    if (options.local) {
      const who = visibleCharacter(prefs.character);
      syncCharacterRadio(who);
      selectCharacter(who);
      setRestPreferences(prefs.restReminder ?? defaultRestReminder);
    }
    scheduleMotion();
  }

  function clearMouseClickEffects(recentMs?: number): void {
    if (!mouseClickEffects.length) return;
    if (recentMs === undefined) {
      mouseClickEffects.length = 0;
      return;
    }
    const cutoff = performance.now() - recentMs;
    for (let index = mouseClickEffects.length - 1; index >= 0; index--) {
      if (mouseClickEffects[index].startedAt >= cutoff) mouseClickEffects.splice(index, 1);
    }
  }

  function hasHeldMouseButton(): boolean {
    return mouseButtons.left.held || mouseButtons.right.held || mouseButtons.middle.held;
  }

  function resetMouseButtons(immediate = false): void {
    for (const button of mouseButtonOrder) {
      const motion = mouseButtons[button];
      motion.held = false;
      motion.completingTap = false;
      if (immediate) {
        motion.progress = 0;
        workstation.mouseButtons[button] = 0;
      }
    }
  }

  function setProjectionEnabled(enabled: boolean): void {
    projectionEnabled = enabled;
    if (!enabled) clearKeyProjections();
  }

  // ---- 待机状态机：谁在演、演到哪、什么时候收 ----
  function fishingMotionAt(now: number): FishingMotion | null {
    if (activeIdle?.kind === 'fishing') {
      const elapsedMs = now - activeIdle.startedAt;
      return { elapsedMs, amount: Math.min(1, elapsedMs / fishingEnterMs) };
    }
    if (idleExit?.kind !== 'fishing') return null;
    const remaining = 1 - (now - idleExit.at) / fishingExitMs;
    if (remaining <= 0) {
      idleExit = null;
      return null;
    }
    const { elapsedMs } = idleExit;
    return { elapsedMs, amount: Math.min(1, elapsedMs / fishingEnterMs) * remaining };
  }

  function isFishingVisible(fishing: FishingMotion | null): fishing is FishingMotion {
    return fishing !== null && fishing.amount > 0;
  }

  function currentDeskIdleAt(now: number): DeskIdlePose | null {
    if (activeIdle && activeIdle.kind !== 'fishing') {
      return deskIdlePoseAt(activeIdle.kind, now - activeIdle.startedAt, character);
    }
    if (idleExit?.kind === 'desk') {
      const pose = deskIdleExitPoseAt(idleExit.from, now - idleExit.at);
      if (!pose) idleExit = null;
      return pose;
    }
    return null;
  }

  function pickLongIdle(now: number): IdleKind {
    // 深夜（23:00–05:00）满 2 分钟或持续无操作满 8 分钟直接趴睡；常规时段在摸鱼与偷偷玩手机间轮换。
    if (isLateNight() || now - lastActivityAt >= deepSleepIdleMs) return 'sleep';
    const next: LongIdleKind = lastLongIdle
      ? (lastLongIdle === 'fishing' ? 'phone' : 'fishing')
      : (Math.random() < 0.5 ? 'fishing' : 'phone');
    lastLongIdle = next;
    return next;
  }

  function nextShortIdleAt(): number {
    if (shortIdleAttemptedForAt === lastActivityAt) return Infinity;
    return Math.max(lastActivityAt + shortIdleDelayMs, lastShortIdleEndedAt + shortIdleCooldownMs);
  }

  function nextIdleWaitMs(now: number): number {
    return Math.min(lastActivityAt + idleDelayMs, nextShortIdleAt()) - now;
  }

  function startIdle(kind: IdleKind, now: number, manual = false): void {
    // 手动触发的动作都要带时长：长动作没有 durationMs，不给 until 就只能停在
    // 8 分钟深度睡眠阈值上；短动作也要带，否则对端按自动待机处理，一收 op 帧就被打断。
    const manualMs = manual
      ? manualIdleMs[kind] ?? (isShortIdle(kind) ? shortIdleActions[kind].durationMs : undefined)
      : undefined;
    const until = manualMs !== undefined ? now + manualMs : undefined;
    activeIdle = manual
      ? { kind, startedAt: now, manual: true, ...(until !== undefined ? { until } : {}) }
      : { kind, startedAt: now };
    options.onAnim?.(kind, true, manualMs);
    if ((kind === 'fishing' || kind === 'phone') && restPreferences.enabled && restPreferences.condition === 'noFishing') {
      restartRestTimer(now);
    }
    pendingSleep = false;
    clearKeyProjections();
    clearMouseClickEffects();
    updateSceneLabel();
    status.textContent = restReminder?.phase === 'rubbing' ? restReminderAnnouncement : `${character}${idleDescriptions[kind]}`;
  }

  function beginIdleExit(now: number, queueSleep = false, keepManual = true): void {
    if (!activeIdle) return;
    const elapsedMs = now - activeIdle.startedAt;
    const manual = keepManual && Boolean(activeIdle.manual);
    if (isShortIdle(activeIdle.kind)) lastShortIdleEndedAt = now;
    if (activeIdle.kind === 'fishing') {
      idleExit = { kind: 'fishing', at: now, elapsedMs };
    } else {
      const from = deskIdlePoseAt(activeIdle.kind, elapsedMs, character);
      idleExit = from ? { kind: 'desk', at: now, from, ...(manual ? { manual: true } : {}) } : null;
    }
    options.onAnim?.(activeIdle.kind, false);
    const previousText = `${character}${idleDescriptions[activeIdle.kind]}`;
    activeIdle = null;
    pendingSleep = queueSleep;
    if (status.textContent === previousText || status.textContent === restReminderAnnouncement) status.textContent = '';
    updateSceneLabel();
  }

  function armIdleTimer(now: number, waitMs: number): void {
    const delay = Math.max(1, Math.ceil(waitMs));
    idleTimerAt = now + delay;
    idleTimer = window.setTimeout(updateIdleScene, delay);
  }

  function scheduleIdleTick(now: number): void {
    // 对方窗口不能自己挑动作演（否则对端明明在敲键，我这边却自顾自喝茶），
    // 但**对端推来的**那段待机要按帧推进到自然结束 —— 它没有主窗的待机定时器，
    // 不排这一下，补妆/喝茶就只演一格，然后一直定格。
    if (!options.local) {
      window.clearTimeout(idleTimer);
      idleTimer = undefined;
      idleTimerAt = Infinity;
      // 这里**不能**看 document.hidden。实测：release 包用 open 启动、窗口
      // 明明在屏幕上（CGWindow onscreen=1），peer 窗口的 document.hidden
      // 却是 true、visibilityState 永远是 'hidden' —— 透明 + 置顶 + 无边框的
      // WKWebView 被系统判成不可见。信了它，定时器一次都不会排，补妆就卡死。
      // 真正的功耗门是「有没有动作在演」：空闲时不排定时器，CPU 为 0。
      if (entranceStartedAt !== null || exitStartedAt !== null) return;
      if (!activeIdle) return; // 空闲时不挑新动作；退场帧由 rAF 兜着
      const peerElapsed = now - activeIdle.startedAt;
      // 对端手动触发的动作带了时长：到点自己收尾。
      // 不带 until 的是自动待机，仍然只等对端发 off（原来的行为）。
      if (activeIdle.until !== undefined && now >= activeIdle.until) {
        beginIdleExit(now);
        scheduleMotion();
        return;
      }
      if (isShortIdle(activeIdle.kind)) {
        const action = shortIdleActions[activeIdle.kind];
        const remaining = action.durationMs - peerElapsed;
        if (remaining <= 0) {
          beginIdleExit(now);
          scheduleMotion();
          return;
        }
        const nextIn = 'nextFrameIn' in action ? action.nextFrameIn(peerElapsed) : deskIdleFrameMs;
        armIdleTimer(now, Math.min(remaining, nextIn));
        return;
      }
      // 长待机（钓鱼 / 玩手机 / 趴睡）：等对端发 off，期间按帧推进。
      const enterMs = idleEnterDuration(activeIdle.kind);
      if (peerElapsed < enterMs) scheduleMotion();
      let wait = peerElapsed < enterMs
        ? enterMs - peerElapsed
        : activeIdle.kind === 'fishing'
          ? fishingFrameMs
          : deskIdleFrameMs;
      if (activeIdle.until !== undefined) wait = Math.min(wait, activeIdle.until - now);
      armIdleTimer(now, wait);
      return;
    }
    window.clearTimeout(idleTimer);
    idleTimer = undefined;
    idleTimerAt = Infinity;
    if (isHidden() || entranceStartedAt !== null || exitStartedAt !== null) return;

    if (!activeIdle) {
      if (pendingSleep || idleExit) return;
      armIdleTimer(now, nextIdleWaitMs(now));
      return;
    }

    if (restReminder?.phase === 'rubbing') {
      const elapsed = now - activeIdle.startedAt;
      const titleWait = reducedMotion.matches ? Infinity : restReminderTitleFrameMs - elapsed % restReminderTitleFrameMs;
      const nextFrameAt = now + Math.min(deskIdleFrameMs, titleWait);
      const time = performance.now();
      armIdleTimer(time, nextFrameAt - time);
      return;
    }

    if (isShortIdle(activeIdle.kind)) {
      const action = shortIdleActions[activeIdle.kind];
      const elapsed = now - activeIdle.startedAt;
      const remaining = action.durationMs - elapsed;
      if (remaining <= 0) {
        beginIdleExit(now);
        scheduleMotion();
        return;
      }
      if ('nextFrameIn' in action) {
        armIdleTimer(now, action.nextFrameIn(elapsed));
        return;
      }
      const enterMs = deskIdleEnterMs[activeIdle.kind];
      if (elapsed < enterMs) scheduleMotion();
      const wait = elapsed < enterMs ? enterMs - elapsed : deskIdleFrameMs;
      armIdleTimer(now, Math.min(wait, remaining));
      return;
    }

    // 手动触发的长动作有自己的结束时刻，不等 8 分钟深度睡眠阈值。
    // 自动待机的行为不变（until 只在 manual 时才有值）。
    const remainingMs = activeIdle.until !== undefined
      ? activeIdle.until - now
      : activeIdle.kind !== 'sleep' ? lastActivityAt + deepSleepIdleMs - now : Infinity;
    if (remainingMs <= 0) {
      beginIdleExit(now, activeIdle.until === undefined);
      scheduleMotion();
      return;
    }

    const elapsed = now - activeIdle.startedAt;
    const enterMs = idleEnterDuration(activeIdle.kind);
    if (elapsed < enterMs) scheduleMotion();
    const wait = elapsed < enterMs
      ? enterMs - elapsed
      : activeIdle.kind === 'fishing'
        ? fishingFrameMs - (elapsed - fishingCycleStartMs + fishingEntryOffsetMs) % fishingFrameMs
        : deskIdleFrameMs;
    armIdleTimer(now, Math.min(wait, remainingMs));
  }

  // ---- 渲染 ----
  function render(): void {
    drawFrame();
    syncPassThroughHover();
    if (frameBuffer) {
      if (canvasProjections.length) {
        ctx.save();
        ctx.setTransform(canvas.width / scene.width, 0, 0, canvas.height / scene.height, 0, 0);
        drawCanvasKeyProjections(ctx, canvasProjections, performance.now());
        ctx.restore();
      }
      displayContext.drawImage(frameBuffer, 0, 0);
      queueNativeFrame();
    }
  }

  function queueNativeFrame(): void {
    if (!tauri || !frameBuffer || !nativeFrameEnabled || isHidden()) return;
    nativeFrameDirty = true;
    if (nativeFrameTimer !== undefined || nativeFramePending) return;
    nativeFrameTimer = window.setTimeout(() => {
      nativeFrameTimer = undefined;
      void sendNativeFrame();
    }, 1000 / 30);
  }

  async function sendNativeFrame(): Promise<void> {
    if (!tauri || !frameBuffer || !nativeFrameDirty) return;
    nativeFrameDirty = false;
    nativeFramePending = true;
    try {
      const { width, height } = frameBuffer;
      const rgba = ctx.getImageData(0, 0, width, height).data;
      const packet = new Uint8Array(9 + rgba.length);
      const header = new DataView(packet.buffer);
      header.setUint32(0, width, true);
      header.setUint32(4, height, true);
      header.setUint8(8, sceneOpacity);
      packet.set(rgba, 9);
      await tauri.core.invoke('present_pet_frame', packet.buffer);
      nativeFrameVisible = true;
    } catch (error) {
      nativeFrameEnabled = false;
      console.error('呈现桌宠帧失败', error);
      if (nativeFrameVisible) {
        void tauri.core.invoke('present_pet_frame', new ArrayBuffer(0)).catch(console.error);
      }
    } finally {
      nativeFramePending = false;
      if (nativeFrameDirty) queueNativeFrame();
    }
  }

  function drawFrame(): void {
    const now = performance.now();
    if (frameBuffer) ctx.reset?.();
    ctx.setTransform(canvas.width / scene.width, 0, 0, canvas.height / scene.height, 0, 0);
    ctx.clearRect(0, 0, scene.width, scene.height);
    if (exitStartedAt !== null) {
      const elapsed = Math.min(now - exitStartedAt, exitMs);
      headHitArea = null;
      fishingFrameVisible = false;
      drawExit(ctx, elapsed, character, workstation);
      return;
    }
    if (entranceStartedAt !== null) {
      const elapsed = now - entranceStartedAt;
      if (elapsed < entranceMs) {
        headHitArea = null;
        fishingFrameVisible = false;
        drawEntrance(ctx, elapsed, character, workstation);
        return;
      }
      endEntrance(now);
    }
    updateCharacterSwitch(now);
    const sweatMotion = sweat && {
      elapsedMs: now - sweat.startedAt,
      opacity: 1 - Math.min(1, Math.max(0, (now - sweat.lastPressAt - rapidKeyGapMs) / sweatFadeMs)),
    };
    let fishing = fishingMotionAt(now);
    let deskIdle = currentDeskIdleAt(now);
    if (advanceRestReminder(now)) {
      fishing = fishingMotionAt(now);
      deskIdle = currentDeskIdleAt(now);
    }
    if (options.local && !fishing && !deskIdle && !activeIdle && pendingSleep && !characterSwitch && !isHidden()) {
      startIdle('sleep', now);
      deskIdle = currentDeskIdleAt(now);
      scheduleIdleTick(now);
    }
    const amount = isFishingVisible(fishing) ? fishing.amount : 0;
    const facing = gazeKey ? keyPosition(gazeKey, workstation.devicesFacePet).facing : 'left';
    if (characterSwitch) {
      headHitArea = null;
      fishingFrameVisible = false;
      drawCharacterSwitch(ctx, now - characterSwitch.startedAt, character, characterSwitch.to, facing, workstation);
      return;
    }
    if (cheekPinch.amount > 0) {
      fishingFrameVisible = false;
      headHitArea = drawCheekPinchFrame(ctx, workstation, character, cheekPinch);
      return;
    }
    fishingFrameVisible = amount >= fishingHandoff;
    if (deskIdle?.kind === 'makeup') {
      headHitArea = drawMakeupFrame(ctx, workstation, deskIdle.pose);
      return;
    }
    if (deskIdle?.kind === 'cheekRub') {
      const reminder = restReminder;
      const exit = reminder?.phase === 'closing' && idleExit?.kind === 'desk' && idleExit.from.kind === 'cheekRub'
        ? { elapsed: now - idleExit.at, duration: cheekRubExitDuration(idleExit.from.pose) }
        : null;
      const offset = reminder?.phase === 'rubbing' ? restReminderSceneOffset
        : exit ? restReminderSceneOffset * (1 - smoothStep(exit.elapsed / exit.duration)) : 0;
      ctx.save();
      ctx.translate(0, offset);
      headHitArea = drawCheekRubFrame(ctx, workstation, character, deskIdle.pose);
      ctx.restore();
      if (reminder?.phase === 'rubbing' && activeIdle) {
        drawRestReminderTitle(ctx, now - activeIdle.startedAt, reducedMotion.matches);
        if (reminder.respondBy !== null) {
          const bubbleElapsed = now - reminder.respondBy + restReminderResponseMs;
          if (restButton) drawRestReminderButton(ctx, restButton, reducedMotion.matches, bubbleElapsed);
        }
      } else if (reminder?.phase === 'closing' && exit) {
        drawRestReminderTitle(ctx, reminder.rubbingElapsedMs + exit.elapsed, reducedMotion.matches, exit.elapsed);
      }
      return;
    }
    if (deskIdle?.kind === 'stretch') {
      const { artwork, chairMs } = deskIdle.pose;
      const chair = stretchChairMotion(chairMs);
      headHitArea = artwork
        ? drawStretchFrame(ctx, workstation, character, artwork, chair)
        : drawBearScene(ctx, left.pose, right.pose, workstation, character, facing, headRub, sweatMotion, chair);
      if (!artwork) drawMouseClickEffects(ctx, mouseClickEffects, character === '一二', now, scene.width);
      return;
    }
    if (!fishing || amount === 0) {
      headHitArea = drawBearScene(ctx, left.pose, right.pose, workstation, character, facing, headRub, sweatMotion,
        undefined, 1, deskIdle, false, undefined, typingLean);
      drawMouseClickEffects(ctx, mouseClickEffects, character === '一二', now, scene.width);
      return;
    }

    if (fishingFrameVisible) {
      const entryTime = fishingEntryFrame * fishingFrameMs;
      const elapsed = entryTime + fishingEntryOffsetMs + Math.max(0, fishing.elapsedMs - fishingCycleStartMs);
      const titleOpacity = smoothStep((amount - 0.82) / 0.18);
      drawSceneChair(ctx, character, { swivel: 1 });
      headHitArea = drawFishingFrame(ctx, character, elapsed, titleOpacity);
      // 唤醒时先把当前拍鱼动作收回交接帧，再沿同一段坐姿动画返回。
      const exitFrom = Math.min(1, fishing.elapsedMs / fishingEnterMs);
      if (idleExit?.kind === 'fishing' && amount < exitFrom && exitFrom > fishingHandoff) {
        ctx.save();
        ctx.globalAlpha = smoothStep((exitFrom - amount) / (exitFrom - fishingHandoff));
        headHitArea = drawFishingFrame(ctx, character, entryTime, 0);
        ctx.restore();
      }
      return;
    }
    headHitArea = drawBearScene(ctx, left.pose, right.pose, workstation, character, facing,
      headRub, sweatMotion, fishingChairMotion(amount), 1, null, false, undefined, typingLean);
    drawMouseClickEffects(ctx, mouseClickEffects, character === '一二', now, scene.width);
  }

  function resizeCanvas(): void {
    const box = canvas.getBoundingClientRect();
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(box.width * scale));
    const height = Math.max(1, Math.round(box.height * scale));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    lastHoverCheckAt = -Infinity;
    if (frameBuffer) {
      if (frameBuffer.width !== width) frameBuffer.width = width;
      if (frameBuffer.height !== height) frameBuffer.height = height;
      // 改 canvas 尺寸会重置 display context 的状态。
      displayContext.globalCompositeOperation = 'copy';
    }
    render();
  }

  // ---- 角色、出场与切换 ----
  function syncCharacter(): Character {
    const value = characters?.querySelector<HTMLInputElement>('input:checked')?.value;
    return visibleCharacter(value);
  }

  function syncCharacterRadio(who: Character): void {
    characters?.querySelectorAll<HTMLInputElement>('input[name="character"]')
      .forEach((input) => { input.checked = input.value === who; });
  }

  function updateSceneLabel(): void {
    const label = exitStartedAt !== null ? `${character}正在蹬桌下班`
      : entranceStartedAt !== null ? `${character}正在从键盘后粗现`
      : characterSwitch ? `${character}正在交接给${characterSwitch.to}`
      : cheekPinchGesture ? `${character}正在被捏脸`
      : activeIdle === null ? `${character}坐在键盘和鼠标前` : `${character}${idleDescriptions[activeIdle.kind]}`;
    canvas.setAttribute('aria-label', label);
  }

  // 出场动画只在这里结束：播完、切换角色或窗口隐藏时。
  function endEntrance(now = performance.now()): void {
    if (entranceStartedAt === null) return;
    options.onAnim?.('entrance', false);
    entranceStartedAt = null;
    lastActivityAt = now;
    updateSceneLabel();
  }

  function updateCharacterSwitch(now: number): void {
    if (!characterSwitch && selectedCharacter === character) return;

    if (!switchSpritesReady()) {
      characterSwitch = null;
      idleExit = null;
      character = selectedCharacter;
      updateSceneLabel();
      status.textContent = `已选择${character}`;
      return;
    }

    if (characterSwitch && now - characterSwitch.startedAt >= characterSwitchMs) {
      character = characterSwitch.to;
      characterSwitch = null;
      updateSceneLabel();
      status.textContent = `已选择${character}`;
    }
    // 快速切回时先完成当前交接，再按最后一次选择继续。
    if (!characterSwitch && selectedCharacter !== character && !currentDeskIdleAt(now)
      && !isFishingVisible(fishingMotionAt(now))) {
      characterSwitch = { to: selectedCharacter, startedAt: now };
      updateSceneLabel();
      status.textContent = `正在切换到${selectedCharacter}`;
    }
  }

  function selectCharacter(next: Character): void {
    if (selectedCharacter === next) return;
    if (!options.local) {
      // 对方窗口第一次收到的是"他是谁"（入场那条 state），直接换，
      // 不演交接 —— 否则入场动画会被一段换人戏盖掉。
      // 之后再变就是对方真换了角色，走和主窗一样的交接过渡。
      if (!peerCharacterKnown) {
        peerCharacterKnown = true;
        selectedCharacter = next;
        character = next;
        characterSwitch = null;
        canvas.classList.remove('head-rub-hover');
        clearKeyProjections();
        updateSceneLabel();
        // 立刻重绘，别等下一帧：换角色是瞬时的，晚一帧会闪一下旧形象。
        render();
        scheduleMotion();
        return;
      }
    }
    endEntrance();
    finishRestReminder(performance.now());
    wakeFromIdle();
    if (stopHeadRub()) scheduleMotion();
    if (stopCheekPinch(true)) scheduleMotion();
    finishKeyTap(false);
    canvas.classList.remove('head-rub-hover');
    selectedCharacter = next;
    clearKeyProjections();
    render();
    if (characterSwitch) scheduleMotion();
  }

  // ---- 待机调度：主窗自己挑动作，对方窗口只推进对端推来的那段 ----
  function updateIdleScene(): void {
    if (!options.local) {
      // 对方窗口：定时器只负责按帧重画正在演的那段待机，绝不自己挑新动作。
      window.clearTimeout(idleTimer);
      idleTimer = undefined;
      idleTimerAt = Infinity;
      // 同样不看 document.hidden，理由见 scheduleIdleTick 里的实测说明。
      if (entranceStartedAt !== null || exitStartedAt !== null) return;
      if (!activeIdle) return;
      render();
      scheduleIdleTick(performance.now());
      return;
    }
    window.clearTimeout(idleTimer);
    idleTimer = undefined;
    idleTimerAt = Infinity;
    if (isHidden() || entranceStartedAt !== null || exitStartedAt !== null) return;

    const now = performance.now();
    if (activeIdle === null) {
      if (pendingSleep || idleExit) {
        scheduleMotion();
        return;
      }
      if (advanceRestReminder(now)) {
        render();
        return;
      }
      // 移动鼠标时只记录时间，等到原来的定时器到期再按最新活动时间计算下一步。
      if (now >= lastActivityAt + idleDelayMs) {
        startIdle(pickLongIdle(now), now);
      } else if (now >= nextShortIdleAt()) {
        shortIdleAttemptedForAt = lastActivityAt;
        shortIdleDelayMs = randomShortIdleDelay();
        if (Math.random() < shortIdleTriggerChance) {
          startIdle(pickShortIdle(character), now);
        } else {
          scheduleIdleTick(now);
          return;
        }
      } else {
        scheduleIdleTick(now);
        return;
      }
    }
    render();
    scheduleIdleTick(now);
  }

  function isManualInteractionActive(): boolean {
    return Boolean(activeIdle?.manual || (idleExit?.kind === 'desk' && idleExit.manual));
  }

  /** 手动触发一个动作。菜单和自动待机共用这条入口，所以两边行为一致。 */
  function triggerInteraction(kind: IdleKind): void {
    if (exitStartedAt !== null || isHidden() || characterSwitch) return;
    if (!isPlayableKind(kind, character)) return;
    const now = performance.now();
    endEntrance(now);
    finishRestReminder(now);
    stopCheekPinch(true);
    resetInput(true, true);
    idleExit = null;
    lastActivityAt = now;
    startIdle(kind, now, true);
    render();
    scheduleIdleTick(now);
    scheduleMotion();
  }

  function recordActivity(): void {
    if (inputEnabled) wakeFromIdle();
  }

  /// 按键时用：待机的渐进退场期间爪子还被占着（pawFree 压着），
  /// 左手键会只转头不抬手 —— 实测 F6-F8 就是这样。直接收掉，让爪子马上可用。
  function forceWake(): void {
    const now = performance.now();
    lastActivityAt = now;
    pendingSleep = false;
    if (activeIdle !== null) {
      options.onAnim?.(activeIdle.kind, false);
      activeIdle = null;
    }
    idleExit = null;
    fishingFrameVisible = false;
    updateSceneLabel();
    scheduleIdleTick(now);
  }

  function wakeFromIdle(force = false): void {
    const now = performance.now();
    lastActivityAt = now;
    // 手动触发的动作免疫键鼠打断，靠自己的 until 或 durationMs 收尾。
    if (!force && isManualInteractionActive()) return;
    pendingSleep = false;
    if (activeIdle !== null) {
      beginIdleExit(now, false, false);
      scheduleIdleTick(now);
      scheduleMotion();
      return;
    }
    if (!idleExit && idleTimer !== undefined && idleTimerAt > now + nextIdleWaitMs(now)) {
      scheduleIdleTick(now);
    }
  }


  // ---- 动画循环 ----
  function keyForMousePaw(mouseActive: boolean): KeyMotion | null {
    let target: KeyMotion | null = null;
    // 右爪在画面左侧。交给鼠标后，按键剩余的回弹不再抢回这只爪。
    for (const motion of motions.values()) {
      if (keyHand(motion.key, workstation.devicesFacePet, motion.expandedMousePaw) !== 'left') continue;
      const finishingRelease = !mouseActive && left.target === motion.key;
      if (motion.holds > 0 || motion.completingTap || motion.progress > keyReleaseForMouse || finishingRelease) {
        target = motion;
      }
    }
    return target;
  }

  function updateScene(seconds: number, immediate = false): boolean {
    const { devicesFacePet, keyboardLayout } = workstation;
    const mouseActive = mouseIdleTimer !== undefined || hasHeldMouseButton();
    workstation.mouseButtons.left = mouseButtons.left.progress;
    workstation.mouseButtons.right = mouseButtons.right.progress;
    workstation.mouseButtons.middle = mouseButtons.middle.progress;
    const leftKeyMotion = keyForMousePaw(mouseActive);
    let leftTarget = keyTarget(leftKeyMotion, devicesFacePet, keyboardLayout);
    let rightTarget: KeyMotion | null = null;
    let activeKey: KeyPlacement | undefined;
    depths.clear();
    for (const [key, motion] of motions) {
      // 顺序按最近一次按下更新。每只爪优先照顾自己这侧最后按的键。
      if (keyHand(key, devicesFacePet, motion.expandedMousePaw) === 'right') rightTarget = motion;
      if (motion.holds > 0 || motion.completingTap) activeKey = key;
      const depth = pressDepthAt(motion.progress);
      if (depth > 0) depths.set(key, depth);
    }
    // 松键回弹时保持原朝向，避免在连续敲键之间闪回左侧。
    if (activeKey || motions.size === 0) gazeKey = activeKey;

    let mouseMoving = false;
    if (!leftTarget && (mouseActive || left.target === 'mouse')) {
      const goal = mouseActive ? 1 : 0;
      const swing = approach(left.pose?.swing ?? 0, goal, immediate ? 1 : 1 - Math.exp(-18 * seconds), 0.004);
      mouseMoving = swing !== goal;
      if (swing > 0) {
        const clickPress = Math.max(
          workstation.mouseButtons.left,
          workstation.mouseButtons.right,
          workstation.mouseButtons.middle,
        );
        leftTarget = {
          id: 'mouse',
          pose: {
            aim: mouseGripPoint(mouse, devicesFacePet, workstation.mouseButtons),
            swing,
            pressDepth: clickPress * 0.25,
            mouseGrip: 1,
          },
        };
      }
    }
    const leftMoving = updateHand(left, leftTarget, seconds);
    const rightMoving = updateHand(right, keyTarget(rightTarget, devicesFacePet, keyboardLayout), seconds);
    let typingGoal = 0;
    if (!mouseActive && !headRubGesture && !cheekPinchGesture) {
      const now = performance.now();
      const leftMain = leftKeyMotion ? isMainTypingKey(leftKeyMotion.key) : leftMainUntil > now;
      const rightMain = rightTarget ? isMainTypingKey(rightTarget.key) : rightMainUntil > now;
      if (leftMain && rightMain) typingGoal = 1;
    }
    const typingBlend = immediate ? 1 : 1 - Math.exp(-(typingGoal > typingLean ? 12 : 8) * seconds);
    typingLean = approach(typingLean, typingGoal, typingBlend, 0.004);
    const typingMoving = typingLean !== typingGoal;
    // 对端的手和本机的手共用同一套缓动：谁在揉都落到同一个偏移量上，
    // 两边画面才一致。对端手势只在“对方动了我的宠物”时生效。
    const now = performance.now();
    const activeRub = headRubGesture?.offset ?? (remoteRub && remoteRub.expires > now ? remoteRub : null);
    const activePinch = cheekPinchGesture?.offset ?? (remotePinch && remotePinch.expires > now ? remotePinch : null);
    const rubX = activeRub?.x ?? 0;
    const rubY = activeRub?.y ?? 0;
    const rubAmount = activeRub ? 1 : 0;
    const rubBlend = immediate ? 1 : 1 - Math.exp(-(activeRub ? 24 : 16) * seconds);
    headRub.x = approach(headRub.x, rubX, rubBlend, 0.1);
    headRub.y = approach(headRub.y, rubY, rubBlend, 0.1);
    headRub.amount = approach(headRub.amount, rubAmount, rubBlend, 0.006);
    const headMoving = headRub.x !== rubX || headRub.y !== rubY || headRub.amount !== rubAmount;
    const pinchX = activePinch?.x ?? 0;
    const pinchY = activePinch?.y ?? 0;
    const pinchAmount = activePinch ? 1 : 0;
    if (activePinch) cheekPinch.returning = false;
    const pinchDragBlend = immediate ? 1 : 1 - Math.exp(-(activePinch ? 24 : 20) * seconds);
    cheekPinch.x = approach(cheekPinch.x, pinchX, pinchDragBlend, 0.1);
    cheekPinch.y = approach(cheekPinch.y, pinchY, pinchDragBlend, 0.1);
    // 松手时先让脸颊顺着回弹落回第 0 帧，再平滑收回待机姿态。
    const settledToRest = activePinch !== null || Math.hypot(cheekPinch.x, cheekPinch.y) < 10;
    const pinchAmountBlend = immediate ? 1 : 1 - Math.exp(-(activePinch ? 14 : 13) * seconds);
    if (settledToRest) cheekPinch.amount = approach(cheekPinch.amount, pinchAmount, pinchAmountBlend, 0.005);
    if (cheekPinch.amount === 0) cheekPinch.returning = false;
    const pinchMoving = cheekPinch.x !== pinchX || cheekPinch.y !== pinchY || cheekPinch.amount !== pinchAmount;
    // 只广播本机手势：把刚收到的远端手势再发一遍会形成回环。
    // 主窗揉的是自己的宠物（self）；对方窗口揉的是那只宠物本人（peer），
    // 要指名投给窗口对应的那个人，否则房间里所有人都觉得自己被揉了。
    const touchTo = options.local ? undefined : options.peerId;
    if (options.local || touchTo) {
      const target = options.local ? 'self' : 'peer';
      sendTouch(target, 'rub', headRubGesture?.offset.x ?? 0, headRubGesture?.offset.y ?? 0, headRubGesture !== null, touchTo);
      sendTouch(target, 'pinch', cheekPinchGesture?.offset.x ?? 0, cheekPinchGesture?.offset.y ?? 0, cheekPinchGesture !== null, touchTo);
    }
    render();
    return leftMoving || rightMoving || mouseMoving || typingMoving || headMoving || pinchMoving;
  }

  function animate(time: number): void {
    frameId = null;
    if (isHidden() && exitStartedAt === null) {
      previousTime = 0;
      return;
    }
    const seconds = previousTime === 0 ? 1 / 60 : Math.min((time - previousTime) / 1_000, 0.05);
    previousTime = time;
    let keysMoving = false;

    for (const [key, motion] of motions) {
      const held = motion.holds > 0 ? 1 : 0;
      // 即使在首帧前松手，短敲也会先碰一次键帽，再开始回弹。
      const target = motion.completingTap ? 1 : held;
      const speed = target > motion.progress ? 19 : 17;
      motion.progress += (target - motion.progress) * (1 - Math.exp(-speed * seconds));
      if (motion.completingTap && motion.progress >= minTapProgress) motion.completingTap = false;
      if (!motion.completingTap && Math.abs(held - motion.progress) < 0.005) motion.progress = held;
      if (motion.progress === 0 && !motion.completingTap && !held) motions.delete(key);
      keysMoving ||= motion.completingTap || motion.progress !== held;
    }

    let mouseButtonsMoving = false;
    for (const button of mouseButtonOrder) {
      const motion = mouseButtons[button];
      const held = motion.held ? 1 : 0;
      const target = motion.completingTap ? 1 : held;
      const speed = target > motion.progress ? 26 : 18;
      motion.progress += (target - motion.progress) * (1 - Math.exp(-speed * seconds));
      if (motion.completingTap && motion.progress >= 0.92) motion.completingTap = false;
      if (!motion.completingTap && Math.abs(held - motion.progress) < 0.005) motion.progress = held;
      mouseButtonsMoving ||= motion.completingTap || motion.progress !== held;
    }

    const handsMoving = updateScene(seconds);
    const glidingMouse = glideMouse(seconds);
    const idleEntering = !isHidden() && activeIdle !== null
      && time - activeIdle.startedAt < idleEnterDuration(activeIdle.kind);
    if (!isHidden() && (canvasProjections.length || mouseClickEffects.length || keysMoving || mouseButtonsMoving || handsMoving || glidingMouse || sweat || idleExit || idleEntering || pendingSleep || characterSwitch || entranceStartedAt !== null)
      || (exitStartedAt !== null && performance.now() - exitStartedAt < exitMs)) {
      scheduleMotion();
    }
    else {
      previousTime = 0;
      if (exitStartedAt !== null && performance.now() - exitStartedAt >= exitMs) releaseExitBuffer();
      if (!isHidden() && !activeIdle && !idleExit && !pendingSleep) scheduleIdleTick(performance.now());
    }
  }

  function finishMotion(): void {
    if (frameId !== null) cancelAnimationFrame(frameId);
    frameId = null;
    previousTime = 0;
    updateScene(0, true);
    const idleEntering = !isHidden() && activeIdle !== null
      && performance.now() - activeIdle.startedAt < idleEnterDuration(activeIdle.kind);
    if ((!isHidden() && (canvasProjections.length || mouseClickEffects.length || idleExit || idleEntering || pendingSleep || characterSwitch || entranceStartedAt !== null))
      || exitStartedAt !== null) {
      scheduleMotion();
    }
  }

  function scheduleMotion(): void {
    if (isHidden() && exitStartedAt === null) return;
    if (frameId === null) frameId = requestAnimationFrame(animate);
  }

  function updateInput(motion: KeyMotion): void {
    status.textContent = `${character}${motion.holds > 0 ? '按下' : '松开'} ${motion.key.label} 键`;
    scheduleMotion();
  }

  function clearTypingIdle(): void {
    window.clearTimeout(typingIdleTimer);
    typingIdleTimer = undefined;
    leftMainUntil = -Infinity;
    rightMainUntil = -Infinity;
  }

  /// 记录这只爪刚按的是不是主键区。双手都在主键区时角色会前倾成打字姿势，
  /// 用两个截止时间（每侧一个）判断，超时自动回正。
  function noteHandKey(key: KeyPlacement, expandedMousePaw: boolean): void {
    const now = performance.now();
    const until = isMainTypingKey(key) && mouseIdleTimer === undefined && !hasHeldMouseButton() ? now + typingIdleDelayMs : -Infinity;
    if (keyHand(key, workstation.devicesFacePet, expandedMousePaw) === 'left') leftMainUntil = until;
    else rightMainUntil = until;
    window.clearTimeout(typingIdleTimer);
    typingIdleTimer = undefined;
    const nextExpiry = Math.min(
      leftMainUntil > now ? leftMainUntil : Infinity,
      rightMainUntil > now ? rightMainUntil : Infinity,
    );
    if (Number.isFinite(nextExpiry)) {
      typingIdleTimer = window.setTimeout(() => {
        typingIdleTimer = undefined;
        scheduleMotion();
      }, Math.ceil(nextExpiry - now));
    }
  }

  // ---- 输入与手势 ----
  function clearSweat(): void {
    window.clearTimeout(sweatIdleTimer);
    sweatIdleTimer = undefined;
    sweat = null;
  }

  /**
   * 记一次按键，按「持续快速打字 sweatDelayMs 才流汗」的门槛判定。
   * 本地 keydown 和对端收到的按键帧都走这里 —— 流汗是这只宠物的状态，
   * 谁在打字不重要，两边的判定必须一致。
   */
  function noteKeyForSweat(): void {
    const now = performance.now();
    if (now - lastKeyPressAt > rapidKeyGapMs) typingStartedAt = now;
    lastKeyPressAt = now;
    if (now - typingStartedAt <= sweatDelayMs) return;
    sweat = { startedAt: sweat?.startedAt ?? now, lastPressAt: now };
    window.clearTimeout(sweatIdleTimer);
    sweatIdleTimer = window.setTimeout(() => {
      clearSweat();
      scheduleMotion();
    }, rapidKeyGapMs + sweatFadeMs);
  }

  function hold(source: string, key: KeyPlacement, fromKeyboard = false): void {
    if (inputs.has(source)) return;
    if (fromKeyboard) {
      forceWake();
      noteKeyForSweat();
    }
    const motion = motions.get(key) ?? { key, holds: 0, progress: 0, completingTap: false, expandedMousePaw: false };
    motion.expandedMousePaw = mouseIdleTimer === undefined;
    noteHandKey(key, motion.expandedMousePaw);
    inputs.set(source, motion);
    if (motion.holds++ > 0) {
      if (fromKeyboard) scheduleMotion();
      return;
    }
    motion.completingTap = true;
    motions.delete(key);
    motions.set(key, motion);
    if (projectionEnabled && !fishingFrameVisible && !characterSwitch && entranceStartedAt === null) {
      if (frameBuffer && nativeFrameEnabled) {
        addCanvasKeyProjection(canvasProjections, key, character, workstation.devicesFacePet, workstation.keyboardLayout);
      } else {
        showKeyProjection(projectionLayer, key, character, workstation.devicesFacePet, workstation.keyboardLayout);
      }
    }
    updateInput(motion);
  }

  function release(source: string): void {
    const motion = inputs.get(source);
    if (!motion) return;
    inputs.delete(source);
    if (--motion.holds === 0) {
      noteHandKey(motion.key, motion.expandedMousePaw);
      updateInput(motion);
    }
  }

  function preserveBrowserShortcut(event: KeyboardEvent): boolean {
    return event.code === 'Tab' || event.code === 'Escape' || event.metaKey || event.ctrlKey || event.altKey;
  }

  // 以下是本机输入绑定。对方窗口由外部调 PetScene 的方法驱动，不挂这些。
  window.addEventListener('keydown', (event) => {
    if (!options.local) return;
    if (!inputEnabled || exitStartedAt !== null) return;
    recordActivity();
    if (isManualInteractionActive()) return;
    if (header && event.target instanceof Element && header.contains(event.target)
      && (event.code === 'Space' || event.code === 'Enter' || event.code.startsWith('Arrow'))) return;
    const key = keyForCode(event.code, workstation.keyboardLayout);
    if (!key) return;
    if (!preserveBrowserShortcut(event)) event.preventDefault();
    if (!event.repeat) hold(`key:${event.code}`, key, true);
  });

  window.addEventListener('keyup', (event) => {
    if (!options.local) return;
    if (!inputEnabled || exitStartedAt !== null) return;
    recordActivity();
    const source = `key:${event.code}`;
    if (!inputs.has(source)) return;
    if (!preserveBrowserShortcut(event)) event.preventDefault();
    release(source);
  });

  function resetPointer(): void {
    pointer = null;
    window.clearTimeout(mouseIdleTimer);
    mouseIdleTimer = undefined;
  }

  function startPetDragging(): void {
    if (!tauri) return;
    void tauri.core.invoke('start_pet_dragging').catch((error: unknown) => {
      console.error('拖动桌宠窗口失败', error);
    });
  }

  function refreshMouseIdleTimer(): void {
    window.clearTimeout(mouseIdleTimer);
    mouseIdleTimer = window.setTimeout(() => {
      mouseIdleTimer = undefined;
      scheduleMotion();
    }, mouseIdleDelayMs);
  }

  // 滚轮：手放到鼠标上握着，鼠标本身不位移。
  // 不借 moveMouse —— 零位移不伸手，本机和对端会不一致。
  // refreshMouseIdleTimer 刷新的是「手在鼠标上」这个状态本身，不需要额外标记。
  function scrollWheel(): void {
    if (!options.local && isManualInteractionActive()) return;
    refreshMouseIdleTimer();
    scheduleMotion();
  }

  function setMouseButton(button: MouseButton, down: boolean): void {
    const motion = mouseButtons[button];
    if (down) {
      if (headRubGesture || cheekPinchGesture) return;
      clearTypingIdle();
      refreshMouseIdleTimer();
      if (!motion.held) {
        motion.held = true;
        motion.completingTap = true;
        if (!fishingFrameVisible && !characterSwitch && entranceStartedAt === null && exitStartedAt === null) {
          addMouseClickEffect(mouseClickEffects, button, mouse, workstation.devicesFacePet, performance.now());
        }
        status.textContent = `${character}点击鼠标${mouseButtonLabels[button]}`;
      }
      scheduleMotion();
      return;
    }
    if (!motion.held) return;
    motion.held = false;
    refreshMouseIdleTimer();
    scheduleMotion();
  }

  function moveMouse(deltaX: number, deltaY: number): void {
    if (headRubGesture || cheekPinchGesture) return;
    // 对端手动动作期间的鼠标位移不画：主窗那边 pointermove 被同一个守卫拦着，
    // 这边不拦的话对方看到的鼠标就一直在动。
    if (!options.local && isManualInteractionActive()) return;
    clearTypingIdle();
    if (!keyForMousePaw(true)) {
      // 换算桌面上的相对位移，在键盘左侧给鼠标留一小块活动范围；
      // 键鼠反向时轨迹同步旋转 180°。
      const direction = workstation.devicesFacePet ? -1 : 1;
      const dx = direction * deltaX * scene.width / Math.max(1, canvas.clientWidth) * 0.18;
      const dy = direction * deltaY * scene.height / Math.max(1, canvas.clientHeight) * 0.18;
      const home = mouseHomeFor(workstation.keyboardLayout);
      if (options.local) {
        mouse.x = Math.max(home.x - 10, Math.min(home.x + 10, mouse.x + dx));
        mouse.y = Math.max(home.y - 12, Math.min(home.y + 12, mouse.y + dy));
      } else {
        // 对端：把这一步加到目标上，实际位置由 animate 在一条 op 的时长内匀速走过去。
        mouseGoal.x = Math.max(home.x - 10, Math.min(home.x + 10, mouseGoal.x + dx));
        mouseGoal.y = Math.max(home.y - 12, Math.min(home.y + 12, mouseGoal.y + dy));
        mouseFrom.x = mouse.x;
        mouseFrom.y = mouse.y;
        mouseGlideProgress = 0;
        mouseGliding = 1;
      }
    }
    refreshMouseIdleTimer();
    scheduleMotion();
  }

  /** 对端：收到一条 op 就在 op 间隔内匀速走到目标，到点即停。
   *  不用「每帧追 31%」的缓动 —— goal 每 50ms 反向时 mouse 永远追不到头，
   *  快速来回甩的幅度会被压掉一半以上。匀速走的话 op 间隔 = 走一步的时长，
   *  幅度不压缩，只是帧率比本机低。 */
  const mouseGlideMs = 50; // 和 Rust 的 MOUSE_OP_INTERVAL_MS 对齐
  function glideMouse(seconds: number): boolean {
    if (!mouseGliding) return false;
    mouseGlideProgress = Math.min(1, mouseGlideProgress + seconds * 1000 / mouseGlideMs);
    mouse.x = mouseFrom.x + (mouseGoal.x - mouseFrom.x) * mouseGlideProgress;
    mouse.y = mouseFrom.y + (mouseGoal.y - mouseFrom.y) * mouseGlideProgress;
    if (mouseGlideProgress >= 1) {
      mouse.x = mouseGoal.x;
      mouse.y = mouseGoal.y;
      mouseGliding = 0;
      return false;
    }
    return true;
  }

  /** 手势跟手：揉头和捏脸共用，主窗和对方窗口都走这里。
   *  返回 true 表示这一下已经是手势，不用再往下处理。 */
  function updateGesture(event: PointerEvent): boolean {
    if (cheekPinchGesture?.pointerId === event.pointerId) {
      if ((event.buttons & 1) === 0) {
        if (stopCheekPinch()) scheduleMotion();
        return true;
      }
      if (!canvas.hasPointerCapture(event.pointerId)) canvas.setPointerCapture(event.pointerId);
      const point = scenePoint(event);
      const dx = point.x - cheekPinchGesture.start.x;
      const dy = point.y - cheekPinchGesture.start.y;
      const scale = Math.max(1, Math.hypot(dx, dy) / headRubRadius);
      cheekPinchGesture.offset = { x: dx / scale, y: dy / scale };
      scheduleMotion();
      return true;
    }
    if (headRubGesture?.pointerId === event.pointerId) {
      if ((event.buttons & 1) === 0) {
        if (stopHeadRub()) scheduleMotion();
        return true;
      }
      if (!canvas.hasPointerCapture(event.pointerId)) canvas.setPointerCapture(event.pointerId);
      const point = scenePoint(event);
      const dx = point.x - headRubGesture.start.x;
      const dy = point.y - headRubGesture.start.y;
      // 保留鼠标移动方向，限制拖出头部后颈部的摆幅。
      const scale = Math.max(1, Math.hypot(dx, dy) / headRubRadius);
      headRubGesture.offset = { x: dx / scale, y: dy / scale };
      scheduleMotion();
      return true;
    }
    return false;
  }

  window.addEventListener('pointermove', (event) => {
    if (!options.local) {
      // 对方窗口只跟手势；键鼠模拟、悬停这些都不做。
      if (event.pointerType === 'mouse') updateGesture(event);
      return;
    }
    if (event.pointerType !== 'mouse' || !inputEnabled) return;
    recordActivity();
    if (updateGesture(event)) return;
    if (pendingKeyTap?.pointerId === event.pointerId) {
      if ((event.buttons & 1) === 0) {
        finishKeyTap(false);
      } else if (movedPastTap(event, pendingKeyTap.start)) {
        finishKeyTap(false);
        startPetDragging();
      }
      return;
    }
    if (!petWindow && event.target === canvas) {
      const hovered = scenePoint(event);
      canvas.classList.toggle('head-rub-hover', isOnHead(hovered) || isOnCheek(hovered));
    }
    if (nativeMouse) return;
    const next = { x: event.clientX, y: event.clientY };
    if (pointer && next.x === pointer.x && next.y === pointer.y) return;
    moveMouse(pointer ? next.x - pointer.x : 0, pointer ? next.y - pointer.y : 0);
    pointer = next;
  });

  document.documentElement.addEventListener('pointerleave', (event) => {
    if (!options.local) return;
    if (event.pointerType !== 'mouse') return;
    recordActivity();
    if (nativeMouse || !pointer) return;
    resetPointer();
    scheduleMotion();
  });

  function scenePoint(event: PointerEvent): MousePosition {
    const box = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - box.left) * scene.width / box.width,
      y: (event.clientY - box.top) * scene.height / box.height,
    };
  }

  function hitTestHead(path: Path2D | undefined, point: MousePosition): boolean {
    if (!headHitArea || !path) return false;
    ctx.save();
    ctx.setTransform(headHitArea.transform);
    const hit = ctx.isPointInPath(path, point.x * canvas.width / scene.width, point.y * canvas.height / scene.height);
    ctx.restore();
    return hit;
  }

  function isOnHead(point: MousePosition): boolean {
    return hitTestHead(headHitArea?.path, point);
  }

  function isOnCheek(point: MousePosition): boolean {
    return hitTestHead(headHitArea?.cheek, point);
  }

  /** 告诉 Rust 钩子「正在手势」：这期间鼠标 drag 的位移已经通过 touch 帧传给对方了，
   *  钩子别再发「移动鼠标」op —— 本机被手势守卫拦着不动，对方却在动。 */
  function noteGestureActive(active: boolean): void {
    if (!options.local) return;
    void tauri?.core.invoke('set_gesture_active', { active }).catch(() => {});
  }

  function stopHeadRub(): boolean {
    if (!headRubGesture) return false;
    const { pointerId } = headRubGesture;
    headRubGesture = null;
    if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
    canvas.classList.remove('head-rubbing');
    status.textContent = '';
    noteGestureActive(false);
    return true;
  }

  function stopCheekPinch(immediate = false): boolean {
    const hadGesture = cheekPinchGesture !== null;
    if (cheekPinchGesture) {
      const { pointerId } = cheekPinchGesture;
      cheekPinchGesture = null;
      if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
      canvas.classList.remove('head-rubbing');
      if (status.textContent === `正在捏${character}的脸`) status.textContent = '';
      noteGestureActive(false);
    }
    if (immediate) {
      const wasActive = cheekPinch.amount > 0;
      cheekPinch.x = 0;
      cheekPinch.y = 0;
      cheekPinch.amount = 0;
      cheekPinch.returning = false;
      if (wasActive || hadGesture) updateSceneLabel();
      return wasActive || hadGesture;
    }
    if (hadGesture) {
      cheekPinch.returning = true;
      updateSceneLabel();
    }
    return hadGesture;
  }

  function movedPastTap(event: MouseEvent, start: MousePosition): boolean {
    return Math.hypot(event.clientX - start.x, event.clientY - start.y) >= windowDragThreshold;
  }

  function finishKeyTap(tapped: boolean): void {
    if (!pendingKeyTap) return;
    const { pointerId, key } = pendingKeyTap;
    pendingKeyTap = null;
    if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
    if (tapped) {
      const source = `pointer:${pointerId}`;
      hold(source, key);
      release(source);
    }
  }

  if (!petWindow) canvas.addEventListener('pointerleave', () => canvas.classList.remove('head-rub-hover'));

  canvas.addEventListener('pointerdown', (event) => {
    if (!options.local) {
      // 对方窗口没有本机键鼠模拟，但手势和拖动要有：
      // 按在脸上/头上是摸对方，按在别处是拖整组。
      if (event.button !== 0 || (event.ctrlKey && navigator.platform.startsWith('Mac'))) return;
      const point = scenePoint(event);
      const mouse = event.isPrimary && event.pointerType === 'mouse';
      if (mouse && isOnCheek(point)) {
        canvas.setPointerCapture(event.pointerId);
        cheekPinchGesture = { pointerId: event.pointerId, start: point, offset: { x: 0, y: 0 } };
        cheekPinch.returning = false;
        canvas.classList.remove('head-rub-hover');
        canvas.classList.add('head-rubbing');
        resetPointer();
        scheduleMotion();
        noteGestureActive(true);
      } else if (mouse && isOnHead(point)) {
        canvas.setPointerCapture(event.pointerId);
        headRubGesture = { pointerId: event.pointerId, start: point, offset: { x: 0, y: 0 } };
        canvas.classList.remove('head-rub-hover');
        canvas.classList.add('head-rubbing');
        noteGestureActive(true);
        resetPointer();
        scheduleMotion();
      } else if (event.isPrimary) {
        startPetDragging();
      }
      return;
    }
    if (event.button !== 0 || (event.ctrlKey && navigator.platform.startsWith('Mac')) || exitStartedAt !== null) return;
    if (!inputEnabled || isManualInteractionActive()) {
      if (event.isPrimary) startPetDragging();
      return;
    }
    const point = scenePoint(event);
    const key = fishingFrameVisible || characterSwitch || entranceStartedAt !== null
      ? undefined : keyAtPoint(point.x, point.y, workstation.devicesFacePet, workstation.keyboardLayout);
    if (!key) {
      if (event.isPrimary && event.pointerType === 'mouse' && !activeIdle && !idleExit && isOnCheek(point)) {
        canvas.setPointerCapture(event.pointerId);
        cheekPinchGesture = { pointerId: event.pointerId, start: point, offset: { x: 0, y: 0 } };
        cheekPinch.returning = false;
        resetPointer();
        noteGestureActive(true);
        resetMouseButtons();
        clearMouseClickEffects(80);
        canvas.classList.remove('head-rub-hover');
        canvas.classList.add('head-rubbing');
        status.textContent = `正在捏${character}的脸`;
        updateSceneLabel();
        scheduleMotion();
      } else if (event.isPrimary && event.pointerType === 'mouse' && isOnHead(point)) {
        canvas.setPointerCapture(event.pointerId);
        headRubGesture = { pointerId: event.pointerId, start: point, offset: { x: 0, y: 0 } };
        resetPointer();
        noteGestureActive(true);
        resetMouseButtons();
        clearMouseClickEffects(80);
        canvas.classList.remove('head-rub-hover');
        canvas.classList.add('head-rubbing');
        status.textContent = `正在揉${character}的头`;
        scheduleMotion();
      } else if (event.isPrimary) {
        resetMouseButtons();
        clearMouseClickEffects(80);
        startPetDragging();
      }
      return;
    }
    clearMouseClickEffects(80);
    canvas.setPointerCapture(event.pointerId);
    if (petWindow && event.isPrimary && event.pointerType === 'mouse') {
      pendingKeyTap = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, key };
    } else {
      hold(`pointer:${event.pointerId}`, key);
    }
  });
  const endPointer = (event: PointerEvent) => {
    if (!nativeMouse && event.pointerType === 'mouse') {
      const button = mouseButtonFromDom(event.button);
      if (button) setMouseButton(button, false);
    }
    if (cheekPinchGesture?.pointerId === event.pointerId && stopCheekPinch()) scheduleMotion();
    if (headRubGesture?.pointerId === event.pointerId && stopHeadRub()) scheduleMotion();
    if (pendingKeyTap?.pointerId === event.pointerId) {
      finishKeyTap(event.type === 'pointerup' && event.button === 0 && !movedPastTap(event, pendingKeyTap.start));
    }
    release(`pointer:${event.pointerId}`);
    if (!nativeMouse && event.pointerType === 'mouse') {
      const button = mouseButtonFromDom(event.button);
      if (button) setMouseButton(button, false);
    }
  };
  window.addEventListener('pointerup', endPointer);
  window.addEventListener('pointercancel', endPointer);
  window.addEventListener('pointerdown', (event) => {
    // 对方窗口只吃帧，不吃本地指针。少这句，点对方宠物会让那只宠物自己点一下。
    if (!options.local) return;
    recordActivity();
    if (nativeMouse || event.pointerType !== 'mouse' || !inputEnabled || exitStartedAt !== null || isManualInteractionActive()) return;
    if (header && event.target instanceof Element && header.contains(event.target)) return;
    if (cheekPinchGesture || headRubGesture || pendingKeyTap || inputs.has(`pointer:${event.pointerId}`)) return;
    if (petWindow && event.button === 0 && event.target === canvas) return;
    const button = mouseButtonFromDom(event.button);
    if (!button) return;
    if (button === 'middle' && event.target === canvas) event.preventDefault();
    setMouseButton(button, true);
  });
  // 本地活动只影响本机这只的待机计时；对方窗口由帧驱动。
  if (options.local) {
    window.addEventListener('pointerup', recordActivity);
    window.addEventListener('wheel', recordActivity, { passive: true });
  }
  canvas.addEventListener('lostpointercapture', (event) => {
    if (!options.local) return;
    const isGesture = cheekPinchGesture?.pointerId === event.pointerId || headRubGesture?.pointerId === event.pointerId || pendingKeyTap?.pointerId === event.pointerId;
    if (!isGesture || (event.buttons & 1) === 0) endPointer(event);
  });
  window.addEventListener('mouseup', (event) => {
    if (!options.local) return;
    if (event.button !== 0) return;
    if (stopCheekPinch()) scheduleMotion();
    if (stopHeadRub()) scheduleMotion();
    if (pendingKeyTap) finishKeyTap(!movedPastTap(event, pendingKeyTap.start));
  });

  function clearInput(cancelGestures: boolean, resetNativeMouse: boolean): void {
    // 失焦或进入独占动作时清空输入来源，避免按键一直停在按下的状态。
    inputs.clear();
    motions.clear();
    typingStartedAt = -Infinity;
    lastKeyPressAt = -Infinity;
    clearSweat();
    clearTypingIdle();
    if (cancelGestures) {
      stopCheekPinch();
      stopHeadRub();
      finishKeyTap(false);
    }
    canvas.classList.remove('head-rub-hover');
    if (!nativeMouse || resetNativeMouse) {
      resetPointer();
      resetMouseButtons(true);
    }
  }

  function resetInput(cancelGestures = true, resetNativeMouse = false): void {
    clearInput(cancelGestures, resetNativeMouse);
    if (headRubGesture || cheekPinchGesture || cheekPinch.amount > 0) {
      scheduleMotion();
    } else {
      if (activeIdle === null) status.textContent = '';
      finishMotion();
    }
  }

  window.addEventListener('blur', () => resetInput());
  if (options.local && petWindow) {
    void petWindow.listen<boolean>('pet-input-enabled', ({ payload }) => {
      if (inputEnabled === payload) return;
      inputEnabled = payload;
      resetInput();
      projectionLayer.replaceChildren();
    });
    watchLocalPrefs({
      stage,
      projectionLayer,
      onDevicesChanged: () => {
        workstation.devicesFacePet = localPrefs.devicesFacePet;
        finishKeyTap(false);
        if (left.target === 'mouse') left.from = null;
        else updateHand(left, null, 0);
        updateHand(right, null, 0);
        scheduleMotion();
      },
    });
    // 设置窗改的任何一项都要作用到主窗：方向、透明度、配列、投影、角色。
    // 以前这里只接了投影和角色，其它项改了主窗完全不响应。
    void petWindow.listen<PetPreferences>('pet-preferences', ({ payload }) => {
      applyPrefs(payload);
    });
    void petWindow.listen<PassThroughCursor | null>('pet-pass-through-cursor', ({ payload }) => {
      passThroughCursor = payload;
      syncPassThroughHover(true);
    });
    void petWindow.listen<boolean>('pet-visible', ({ payload }) => {
      if (windowVisible === payload) return;
      windowVisible = payload;
      syncVisibility();
    });
    void petWindow.listen<PetAction>('pet-input', ({ payload }) => {
      if (payload.kind === 'reset') nativeMouse = false;
      if (!inputEnabled || isHidden() || exitStartedAt !== null) return;
      if (payload.kind !== 'reset') recordActivity();
      if (isManualInteractionActive()) return;
      if (payload.kind === 'mouse') {
        nativeMouse = true;
        moveMouse(payload.dx, payload.dy);
      } else if (payload.kind === 'scroll') {
        nativeMouse = true;
        scrollWheel();
      } else if (payload.kind === 'mouseButton') {
        nativeMouse = true;
        setMouseButton(payload.button, payload.down);
      } else if (payload.kind === 'reset') {
        resetInput(true, true);
      } else if (payload.kind === 'key' || payload.kind === 'backgroundKey') {
        const source = `background:${payload.code}`;
        if (!payload.down) {
          // 松开前可能已经把焦点切回桌宠。
          release(source);
        } else if (payload.kind === 'backgroundKey' || !document.hasFocus()) {
          const key = keyForCode(payload.code, workstation.keyboardLayout);
          if (key) hold(source, key, true);
        }
      }
    });
    void onPeerTouch((payload) => {
      // 落在“我的宠物”上的手势才归主窗口；对方揉他自己那只由对方窗口负责。
      if (payload.target !== 'peer') return;
      setRemoteTouch(payload.kind === 'rub' ? 'head' : 'cheek', payload.x, payload.y, payload.on);
    });
    // 菜单里的互动：Rust 侧发的是 PetInteraction 的名字（noodle/tea/...）。
    void petWindow.listen<string>('pet-interact', ({ payload }) => {
      const requested = typeof payload === 'string' ? payload : '';
      const kind = requested && isPlayableKind(requested, character) ? requested : pickShortIdle(character);
      triggerInteraction(kind);
    });
    void petWindow.listen('pet-exit', () => {
      if (exitStartedAt !== null) return;
      windowVisible = true;
      endEntrance();
      finishRestReminder(performance.now());
      wakeFromIdle(true);
      stopCheekPinch(true);
      resetInput(true, true);
      clearKeyProjections();
      clearMouseClickEffects();
      exitStartedAt = performance.now();
      // 退出要告诉对端，它会跟着演离场。
      options.onAnim?.('exit', true);
      clearRestTimer();
      syncPassThroughHover();
      updateSceneLabel();
      scheduleMotion();
    });
    window.addEventListener('focus', () => resetInput(false));
  }
  function syncVisibility(): void {
    if (isHidden()) {
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
        frameId = null;
      }
      previousTime = 0;
      if (restReminder) {
        const now = performance.now();
        beginIdleExit(now);
        idleExit = null;
        finishRestReminder(now);
      }
      clearRestTimer();
      window.clearTimeout(idleTimer);
      idleTimer = undefined;
      idleTimerAt = Infinity;
      window.clearTimeout(nativeFrameTimer);
      nativeFrameTimer = undefined;
      nativeFrameDirty = false;
      endEntrance();
      stopCheekPinch(true);
      resetInput(true, true);
      clearKeyProjections();
      clearMouseClickEffects();
      releaseExitBuffer();
      return;
    }
    armRestTimer(restDueAt);
    render();
    updateIdleScene();
    if (characterSwitch || idleExit || pendingSleep || exitStartedAt !== null) scheduleMotion();
  }
  document.addEventListener('visibilitychange', syncVisibility);
  new ResizeObserver(resizeCanvas).observe(canvas);
  window.addEventListener('resize', resizeCanvas);
  redrawWhenExitLoads(render);
  restartRestTimer(performance.now());
  updateSceneLabel();
  resizeCanvas();
  if (entranceStartedAt !== null) {
    options.onAnim?.('entrance', true);
    scheduleMotion();
  }
  updateIdleScene();

  // ---- 对外接口：主窗在本机事件里调，对方窗口在收到对端帧时调。
  //      两条路到这里就完全一样了，后面的状态机和 render 只有一份。 ----
  function setIdle(kind: IdleKind, on: boolean, ms?: number): void {
    // 未知种类直接丢。否则会掉进下面的长待机分支：activeIdle 永远不会结束，
    // 定时器按 33ms 一直跑，而 deskIdlePoseAt 又返回 null —— 画面静止，
    // CPU 却在空转。对端发来拼错的 kind 就能触发。
    if (kind !== 'fishing' && kind !== 'phone' && kind !== 'sleep' && !isShortIdle(kind)) {
      return;
    }
    const now = performance.now();
    // 角色专属动作要先筛：补妆只有一二、抠鼻子只有布布。
    // 对端角色和我这边的不一致时宁可不画，也别画出一只正在补妆的布布。
    if (on && isShortIdle(kind) && 'ready' in shortIdleActions[kind]
      && !(shortIdleActions[kind] as { ready: (who: Character) => boolean }).ready(character)) {
      return;
    }
    if (on) {
      // 对方说开始：跳过本机计时器，直接进入同一个 startIdle。
      // wakeFromIdle 可能留下 idleExit（上一个动作正在退场），
      // 这里要清掉，否则退场和新动作会同时画。
      wakeFromIdle();
      idleExit = null;
      // 带 ms 的是对端手动触发的动作：它和发起方一样免疫键鼠打断，
      // 到点自己收尾。不带 ms 的是自动待机，行为不变。
      const manualNow = typeof ms === 'number' && ms > 0;
      if (activeIdle?.kind !== kind) {
        startIdle(kind, now, manualNow);
      } else if (manualNow && activeIdle) {
        // 同一个动作重复 on：不重置起始时间（否则进度倒退），但要补上手动标记。
        activeIdle.manual = true;
      } else {
        // 同一个动作重复 on：不重置起始时间，否则进度会倒退。
        status.textContent = `${character}${idleDescriptions[kind]}`;
      }
      if (manualNow && activeIdle && activeIdle.kind === kind) {
        activeIdle.until = now + ms;
      }
      // 对方窗口也要把这段待机推到结束：主窗靠自己的待机定时器推进，
      // 那边没有，不排这一下的话补妆/喝茶会定格在最后一帧，
      // 等对端发 off —— 中继的虚拟用户面板只发 on，表现就是「点了不动」。
      scheduleIdleTick(now);
      scheduleMotion();
    } else if (activeIdle?.kind === kind) {
      beginIdleExit(now);
      scheduleMotion();
    }
  }

  function setEntrance(on: boolean): void {
    entranceStartedAt = on ? performance.now() : null;
    if (!on) endEntrance(performance.now());
    fishingFrameVisible = false;
    scheduleMotion();
  }

  function setExit(on: boolean): void {
    exitStartedAt = on ? performance.now() : null;
    if (on) {
      endEntrance();
      wakeFromIdle();
      stopCheekPinch(true);
      resetInput();
      clearKeyProjections();
      syncPassThroughHover();
      updateSceneLabel();
    }
    scheduleMotion();
  }

  function setRemoteTouch(target: 'head' | 'cheek', x: number, y: number, on: boolean): void {
    const state = on
      ? { x, y, expires: performance.now() + touchTtlMs }
      : null;
    if (target === 'head') remoteRub = state;
    else remotePinch = state;
    scheduleMotion();
  }

  /**
   * 菜单里点「揉揉头 / 捏捏脸」：在这个窗口里播一次自己的手势。
   *
   * 关键是不另造动作帧 —— 直接构造和真实拖拽一模一样的手势对象，
   * 渲染走同一条路径，协同也由 updateInput 里那段既有逻辑发（对方窗口
   * local=false 时会以 target=peer + to=peerId 发出去）。所以只有一套
   * 「动作」，本地和远端看的是同一件事，不存在两边各投一次。
   */
  function playTouchFromMenu(kind: 'rub' | 'pinch'): void {
    if (exitStartedAt !== null) return;
    // 这里不调 noteGestureActive —— 它在 !options.local 时直接 return，
    // 而本方法只在对方窗口用（Rust 的 TouchPeer 只 call_peer，不走主窗）。
    // 真实拖拽要调是因为主窗的手势期间要让 Rust 钩子停发「移动鼠标」op。
    const gesture = { pointerId: -1, start: { x: 0, y: 0 }, offset: { x: 0, y: 0 } };
    if (kind === 'rub') {
      headRubGesture = gesture;
    } else {
      cheekPinch.returning = false;
      cheekPinchGesture = gesture;
    }
    canvas.classList.add('head-rubbing');
    status.textContent = kind === 'rub' ? `正在揉${character}的头` : `正在捏${character}的脸`;
    updateSceneLabel();
    scheduleMotion();

    // 真实拖拽时 offset 跟着指针走。菜单没有指针，光把手按在那儿是张静帧，
    // 看着不像在揉 —— 这里让它按正弦来回两下。offset 会随协同帧一起发出去，
    // 所以对端看到的手势和这边完全一致。
    const startedAt = performance.now();
    const swing = (now: number): void => {
      const elapsed = now - startedAt;
      if (elapsed >= menuTouchMs) return;
      const progress = elapsed / menuTouchMs;
      const phase = Math.sin(progress * Math.PI * 4); // 两个来回
      gesture.offset.x = kind === 'rub' ? phase * 16 : phase * 8;
      gesture.offset.y = kind === 'rub' ? Math.sin(progress * Math.PI * 2) * 6 : 0;
      scheduleMotion();
      window.requestAnimationFrame(swing);
    };
    window.requestAnimationFrame(swing);

    // 和真实拖拽松手一样：播一段后收起。协同的 off 帧也由 updateInput 发。
    window.setTimeout(() => {
      if (kind === 'rub') {
        if (headRubGesture === gesture) headRubGesture = null;
      } else if (cheekPinchGesture === gesture) {
        cheekPinchGesture = null;
      }
      canvas.classList.remove('head-rubbing');
      scheduleMotion();
    }, menuTouchMs);
  }

  return {
    hold,
    holdCode: (source: string, code: string) => {
      // 对端手动触发的动作期间，他那边的键鼠输入不落到画面上 —— 和主窗
      // keydown 里 `isManualInteractionActive()` 那句一致，不然对方看到
      // 这只一边吃泡面一边还在动鼠标打字。
      if (!options.local && isManualInteractionActive()) return;
      const key = keyForCode(code, workstation.keyboardLayout);
      // 对端窗口也是一只在打字的宠物，用同一套「持续快速按键 → 流汗」逻辑。
      // 按键帧本来就在同步，不必再加网络字段；只记流汗，不动本机打字计时。
      noteKeyForSweat();
      if (key) hold(source, key);
    },
    release,
    moveMouse,
    scrollWheel,
    playTouchFromMenu,
    markPeerIdentified: () => {
      peerCharacterKnown = true;
    },
    pressMouseButton: (button: MouseButton) => {
      if (!options.local && isManualInteractionActive()) return;
      // 对端只发「点了一下」，没有抬起事件，短按一下再松。
      setMouseButton(button, true);
      window.setTimeout(() => setMouseButton(button, false), mouseButtonPressMs);
    },
    recordActivity,
    resetInput,
    setIdle,
    setEntrance,
    setExit,
    setCharacter: selectCharacter,
    applyPrefs,
    setPeerLayout: (layout: string) => {
      if (options.local || !isKeyboardLayout(layout)) return;
      setKeyboardLayout(layout);
    },
    setRemoteTouch,
    scenePoint,
    isOnHead,
    isOnCheek,
    headArea: () => headHitArea,
    setInputEnabled: (enabled) => {
      inputEnabled = enabled;
      resetInput();
    },
  };
}
