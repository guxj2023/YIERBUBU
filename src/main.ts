import './style.css';
import { AiReminders } from './aiReminders';
import { idleInterval, MotionCadence } from './renderCadence';
import {
  defaultKeyboardLayout, isKeyboardLayout, isMainTypingKey, keyAtPoint, keyForCode, keyPoint, keyPosition,
  typingShiftFor, type Hand, type KeyboardLayout, type KeyPlacement,
} from './keyboard';
import {
  addMouseClickEffect, drawMouseClickEffects, emptyMouseButtonDepths, mouseGripPoint, mouseHomeFor,
  type MouseButton, type MouseClickEffect, type MousePosition,
} from './mouse';
import {
  scene, typingHover,
  type Character, type HeadRubMotion, type PawMotion,
} from './bearScene';
import { isTimelineBehavior, requiresCompletion, timelineDurationMs } from './characters/behavior';
import { ActionRegistry, type IdleActionBinding } from './characters/actions';
import { ActivationCoordinator } from './characters/activation';
import { createBuiltinPackRuntime } from './characters/builtin/runtime';
import { BUILTIN_PACK_ID, legacyCharacterToRef, refToLegacyCharacter } from './characters/builtin/catalog';
import { CharacterRuntimeHost, findHitRegionAt, hitTestRegionById } from './characters/runtime';
import type { ActionRegistration, CharacterRef, HitRegion, MemberFrame, PackRuntime } from './characters/types';
import { createVectorPackRuntime, type VectorPackRuntime } from './characters/vector/runtime';
import { fishingFrameMs } from './fishing';
import { fishingEnterMs, fishingHandoff } from './fishingChairMotion';
import { mix, smoothStep } from './drawUtils';
import { drawHat, hatEdgeY, hatMatrix, isHat, type HatId } from './hat';
import { sendAnim, sendIdle, sendTouch, onPeerTouch, type AnimPayload, type TouchPayload } from './companion/touchRelay';
import { PeerState } from './companion/peerState';
import {
  bobaDurationMs, deepSleepIdleMs, deskIdleEnterMs, deskIdleExitPoseAt, deskIdleFrameMs, deskIdlePoseAt, idleDelayMs,
  isLateNight, shortIdleCooldownMs, teaDurationMs, shortIdleMaxMs, shortIdleMinMs, shortIdleTriggerChance, type DeskIdlePose,
  type IdleKind,
} from './idleActions';
import { characterSwitchMs } from './characterSwitch';
import {
  earPodsContactMs, earPodsFallMs, headStackDurationMs, headStackNextBeatIn, headphoneFlightMs, stackStartMs,
} from './headStackMotion';
import { stretchDurationMs } from './stretchMotion';
import { whistleDurationMs } from './whistle';
import { makeupDurationMs, makeupNextFrameIn } from './makeupMotion';
import { nosePickDurationMs, nosePickNextFrameIn } from './nosePick';
import { noodleDurationMs } from './noodle';
import { drumstickDurationMs } from './drumstick';
import { cookieDurationMs } from './cookie';
import { colaDurationMs } from './cola';
import { cheekRubDurationMs, cheekRubExitDuration } from './cheekRubMotion';
import type { CheekPinchMotion } from './cheekPinch';
import {
  addCanvasKeyProjection, clearCanvasKeyProjections, clearDomKeyProjections, drawCanvasKeyProjections,
  showKeyProjection, type CanvasKeyProjection,
} from './keyProjection';
import {
  defaultRestReminder, tauri,
  type CharacterActivationRequest, type CharacterSelectionSnapshot, type PassThroughCursor,
  type PetPreferences, type PetSettings, type ValidatedPackPayload,
} from './desktopApi';
import {
  drawRestReminderButton, drawRestReminderTitle, positionRestReminderButton, restReminderButtonDelayMs,
  restReminderResponseMs, restReminderSceneOffset, restReminderTitleFrameMs,
} from './restReminder';
import {
  BUILTIN_AIRPODS_MAX_ID, BUILTIN_HAT_ID, accessoryStorageKey, headphonePreference, isHeadphoneModel,
  resolveHeadphoneColor, type HeadphoneModel, type OverEarColor, type SavedAccessoryState,
} from './accessories';
import { aiAnimations, isAiAction, isTeamAction, resolveAiAction, type AiAction } from './aiMotion';
import { actionRequiresHeadphonesOff, HeadphoneController } from './headphoneState';
import { MusicMotion, musicPose } from './musicMotion';
import { watchTeam } from './aiTeam';

// 按键进度从 0 到 1。重敲时只需抬到接触点上方，不必整只爪子收回。
const contactProgress = 0.75;
const repeatLiftProgress = 0.46;
const repeatLiftSeconds = 0.065;
const keyReleaseSeconds = 0.14;
const keyPressSeconds = 0.098;
const chordPressSeconds = 0.085;
const mouseReachSeconds = 0.215;
const fullTravelDistance = 130;
// 悬停高度的趋近速率（每秒）与停敲后的悬停保持时长，避免单手连续敲键时另一只空闲爪反复起落抽搐。
const hoverRate = { raise: 14, release: 7 };
const hoverHoldMs = 320;
// 副键区（方向键 / 编辑区 / 小键盘）统一使用固定水平跟进位，避免同区连敲时角色随按键逐键左右挪动。
const sideZoneShift = 22;
const mouseIdleDelayMs = 350;
const activeMouseGraceMs = 120;
const typingIdleDelayMs = 450;
const keyReleaseForMouse = 0.38;
const headRubRadius = 78;
const windowDragThreshold = 4;
const vectorHoldMs = 400;
const rapidKeyGapMs = 300;
const sweatDelayMs = 3_000;
const sweatFadeMs = 240;
const fishingExitMs = 1_340;
const fishingCycleStartMs = fishingEnterMs * fishingHandoff;
const fishingEntryOffsetMs = 62;
const passThroughHoverOpacity = 50;
const passThroughHoverRecheckMs = 100;
const restReminderAnnouncement = '休息时间到';
/** 手动触发长动作的时长（和旧陪伴模式对齐：入场 + 拍数 + 退场）。 */
const manualIdleMs: Partial<Record<IdleKind, number>> = {
  fishing: 1_740 + 20 * 90 * 2,
  phone: 1_650 + 2_500,
  sleep: 2_300 + 2_500,
};
  const touchTtlMs = 400;
  const menuTouchMs = 1_800;

type PetAction =
  | { kind: 'key' | 'backgroundKey'; code: string; down: boolean }
  | { kind: 'mouse'; dx: number; dy: number }
  | { kind: 'mouseButton'; button: MouseButton; down: boolean }
  | { kind: 'scroll' }
  | { kind: 'activity' }
  | { kind: 'reset' };

const petWindow = tauri?.window.getCurrentWindow();
if (petWindow) document.documentElement.classList.add('desktop-pet');
/** 对方窗口：同一个 index.html?peer=1，同一套引擎，只接远程帧、不挂本机输入。 */
const windowLabel = petWindow?.label ?? '';
const peerId = windowLabel.startsWith('peer-') ? windowLabel.slice(5) : null;
const peerMode = new URLSearchParams(location.search).has('peer') || peerId !== null;

interface KeyMotion {
  key: KeyPlacement;
  holds: number;
  progress: number;
  completingTap: boolean;
  lifting: boolean;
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
  id: KeyPlacement | 'mouse' | 'hover';
  pose: PawMotion;
}

interface HandMotion {
  target: HandTarget['id'] | null;
  pose: PawMotion | null;
  from: PawMotion | null;
  travel: number;
  keyDistance: number;
}

interface HeadRubGesture {
  pointerId: number;
  start: MousePosition;
  offset: MousePosition;
  sample?: { clientX: number; clientY: number; bounds: DOMRect; pending: boolean };
}

interface VectorGesture {
  pointerId: number;
  area: string;
  start: MousePosition;
  clientStart: MousePosition;
  active?: ActionRegistration;
  holdTimer?: number;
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
  | { phase: 'vector'; startedAt: number; respondBy: number | null }
  | { phase: 'rubbing'; respondBy: number | null }
  | { phase: 'closing'; rubbingElapsedMs: number; stretch: boolean }
  | { phase: 'stretching' };

const builtinShortIdleActions = {
  tea: { durationMs: teaDurationMs },
  boba: { durationMs: bobaDurationMs },
  cola: { durationMs: colaDurationMs },
  noodle: { durationMs: noodleDurationMs },
  drumstick: { durationMs: drumstickDurationMs },
  cookie: { durationMs: cookieDurationMs },
  cheekRub: { durationMs: cheekRubDurationMs },
  headStack: { durationMs: headStackDurationMs },
  stretch: { durationMs: stretchDurationMs },
  whistle: { durationMs: whistleDurationMs },
  makeup: { durationMs: makeupDurationMs, nextFrameIn: makeupNextFrameIn },
  nosePick: {
    durationMs: nosePickDurationMs,
    nextFrameIn: (elapsedMs: number) => nosePickNextFrameIn(elapsedMs, deskIdleFrameMs),
  },
};
type ShortIdleKind = keyof typeof builtinShortIdleActions | AiAction;

function shortIdleAction(
  kind: string,
): { readonly durationMs: number; readonly nextFrameIn?: (elapsedMs: number) => number } | undefined {
  if (isAiAction(kind)) return aiAnimations[kind];
  if (Object.prototype.hasOwnProperty.call(builtinShortIdleActions, kind)) {
    return builtinShortIdleActions[kind as keyof typeof builtinShortIdleActions];
  }
  return undefined;
}

function isShortIdle(kind: string): kind is ShortIdleKind {
  return shortIdleAction(kind) !== undefined;
}

function randomShortIdleDelay(): number {
  return shortIdleMinMs + Math.random() * (shortIdleMaxMs - shortIdleMinMs);
}

// Manual actions ignore input. Locked actions also defer menu actions and handoffs.
type InteractionMode = 'normal' | 'manual' | 'locked';
type IdleExit =
  | { kind: 'fishing'; at: number; elapsedMs: number }
  | { kind: 'desk'; at: number; from: DeskIdlePose; mode: InteractionMode };

const idleDescriptions: Record<Exclude<IdleKind, AiAction>, string> = {
  fishing: '正在摸鱼',
  phone: '正在偷偷玩手机',
  tea: '正在喝热茶',
  boba: '正在喝珍珠奶茶',
  cola: '正在喝可乐',
  noodle: '正在吃泡面',
  drumstick: '正在吃鸡腿',
  cookie: '正在吃饼干',
  cheekRub: '正在揉脸',
  stretch: '正在伸懒腰',
  headStack: '正在和伙伴玩叠叠乐',
  whistle: '正在吹口哨',
  makeup: '正在补妆',
  nosePick: '正在抠鼻屎',
  sleep: '正在打瞌睡',
};

function idleDescription(kind: IdleKind): string {
  return isAiAction(kind) ? aiAnimations[kind]?.description ?? '' : idleDescriptions[kind];
}

const canvas = document.querySelector<HTMLCanvasElement>('#bear-scene');
const status = document.querySelector<HTMLParagraphElement>('#press-status');
const characters = document.querySelector<HTMLFieldSetElement>('#characters');
const context = canvas?.getContext('2d');

if (!canvas || !status || !context || !characters) {
  throw new Error('一二和布布的画面需要 Canvas 2D、角色选择和按键状态提示。');
}

void startBearScene(canvas, context, status, characters);

function pressDepthAt(progress: number): number {
  return Math.max(0, (progress - contactProgress) / (1 - contactProgress));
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
    const from = hand.pose;
    hand.keyDistance = hand.target !== 'mouse' && target.id !== 'mouse' && from
      ? Math.min(1, Math.hypot(next.aim.x - from.aim.x, next.aim.y - from.aim.y) / fullTravelDistance) : 0;
    hand.target = target.id;
    hand.from = hand.pose;
    hand.travel = 0;
  }

  // 落键前完成横移（连打快敲也在接触键帽前到位），转去拿鼠标时留出屈臂的时间。
  const travelSeconds = target.id === 'mouse' ? mouseReachSeconds
    : 0.028 + 0.016 * hand.keyDistance;
  hand.travel = Math.min(1, hand.travel + seconds / travelSeconds);
  if (hand.from && hand.travel < 1) {
    const t = smoothStep(hand.travel);
    const from = hand.from;
    const arc = Math.sin(Math.PI * t);
    const betweenKeys = !from.mouseGrip && target.id !== 'mouse';
    hand.pose = {
      aim: {
        x: mix(from.aim.x, next.aim.x, t),
        y: mix(from.aim.y, next.aim.y, t) - (betweenKeys ? 3 + 5 * hand.keyDistance : 0) * arc,
      },
      swing: Math.max(0, mix(from.swing, next.swing, t) - (betweenKeys ? 0 : 0.26 * arc)),
      pressDepth: mix(from.pressDepth, next.pressDepth, t),
      mouseGrip: mix(from.mouseGrip ?? 0, next.mouseGrip ?? 0, t),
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

/** 当前生效的帽子：内置帽子已接入配饰表（builtin:hat），没有记录时回退到旧 preferences.hat。 */
function resolveHatPreference(
  prefs: Pick<PetPreferences, 'hat' | 'accessories'>,
  states: Record<string, SavedAccessoryState>,
): HatId {
  const saved = states[accessoryStorageKey('builtin', '', BUILTIN_HAT_ID)];
  if (saved) {
    if (!saved.enabled) return 'none';
    return isHat(saved.variant) && saved.variant !== 'none' ? saved.variant : 'huangdi';
  }
  return isHat(prefs.hat) ? prefs.hat : 'none';
}

async function startBearScene(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  status: HTMLParagraphElement,
  characters: HTMLFieldSetElement,
): Promise<void> {
  const header = characters.closest('header')!;
  const stage = canvas.closest<HTMLDivElement>('.scene-stage')!;
  let sceneTop = 0;
  const sceneToCanvas = new DOMMatrix();
  const projectionControl = document.querySelector<HTMLInputElement>('#pet-key-projection')!;
  const layoutControl = document.querySelector<HTMLSelectElement>('#pet-keyboard-layout');
  const projectionLayer = document.querySelector<HTMLDivElement>('#key-projections')!;
  // The native button owns input and focus. The canvas also paints it for X11's native presentation.
  const restButton = document.querySelector<HTMLButtonElement>('#rest-reminder-acknowledge')!;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  positionRestReminderButton(restButton);
  let peerReady = false;
  const peerQueue: Array<() => void> = [];
  const runPeer = (task: () => void): void => {
    if (peerReady) task();
    else peerQueue.push(task);
  };
  if (peerMode) {
    // 真实角色/配列/帽子要等第一条 state 帧，先别露出默认角色。
    canvas.style.visibility = 'hidden';
  }
  const peerApi = {
    onPrefs: (payload: PetPreferences) => runPeer(() => applyPeerPrefs(payload)),
    onState: (payload: Record<string, unknown>) => runPeer(() => peerState.onState(payload)),
    onAnim: (payload: AnimPayload) => runPeer(() => peerState.onAnim(payload)),
    onIdle: (payload: { elapsedMs?: number | null }) => runPeer(() => peerState.onIdle(payload?.elapsedMs ?? null)),
    onTouch: (payload: TouchPayload) => {
      if (payload?.target !== 'self') return;
      runPeer(() => setRemoteTouch(payload.kind === 'rub' ? 'head' : 'cheek', Number(payload.x) || 0, Number(payload.y) || 0, Boolean(payload.on)));
    },
    onOp: (payload: { op?: string }) => runPeer(() => applyPeerOp(String(payload?.op ?? ''))),
    playTouchFromMenu: (kind: string) => runPeer(() => playTouchFromMenu(
      kind === 'pinch' ? 'pinch' : kind === 'headStack' ? 'headStack' : 'rub',
    )),
  };
  if (peerMode) (window as unknown as { __peer?: unknown }).__peer = peerApi;
  const canvasProjections: CanvasKeyProjection[] = [];
  let inputEnabled = true;
  let lowPowerMode = false;
  let activeIdle: { kind: IdleKind; startedAt: number; mode: InteractionMode; until?: number; aiRequest?: ShortIdleKind } | null = null;
  const cadence = new MotionCadence();
  const reminders = new AiReminders(canvas, document.querySelector('#ai-announcement')!, render,
    // The action listener decides whether a running motion can be replaced.
    () => !isInteractionBlocked() && !isHidden() && !headRub.amount && !typingReady);
  let paceMotion = false;
  let macWindow = false;
  const displayContext = ctx;
  let frameBuffer: HTMLCanvasElement | undefined;
  let baseOpacity = 100;
  let sceneOpacity = 100;
  let passThroughCursor: PassThroughCursor | null = null;
  let passThroughHovered = false;
  let lastHoverCheckAt = -Infinity;
  let exitStartedAt: number | null = null;
  let pendingExit = false;
  const headphones = new HeadphoneController();
  const music = new MusicMotion();
  let musicAvailable = false;
  let monitoring = false;
  let musicGeneration = 0;
  let playbackTimer: number | undefined;
  /** 已经排队、尚未生效的听歌目标；同目标重复到达时不再重置过渡计时。 */
  let playbackTarget: boolean | null = null;
  let musicTimer: number | undefined;
  let wantsMusicFrame = false;

  function idleEnterDuration(kind: IdleKind, character: Character): number {
    if (isAiAction(kind)) return 0;
    if (kind === 'headStack') {
      // 只在耳塞落下的几百毫秒内继续逐帧绘制，之后仍按原动作节拍刷新。
      return headphones.isWearingEarPods() ? earPodsContactMs(character) + earPodsFallMs : stackStartMs(character);
    }
    return kind === 'fishing' ? fishingEnterMs : deskIdleEnterMs[kind];
  }

  let accessoryStates: Readonly<Record<string, SavedAccessoryState>> = {};
  let startupHeadphones = headphonePreference();
  /** 最近一次同步给陪伴中继的耳机状态（`on:model:color`），用来去重。 */
  let lastPublishedHeadphones = '';
  /** 最近一次同步给陪伴中继的听歌状态，用来去重。 */
  let lastPublishedMusic: boolean | null = null;
  let nativeFrameEnabled = true;
  let nativeFrameVisible = false;
  let nativeFrameTimer: number | undefined;
  let nativeFramePending = false;
  let nativeFrameDirty = false;
  let projectionEnabled = projectionControl.checked;
  let restPreferences = defaultRestReminder;
  const depths = new Map<KeyPlacement, number>();
  const initialLayout: KeyboardLayout = layoutControl && isKeyboardLayout(layoutControl.value)
    ? layoutControl.value : defaultKeyboardLayout;
  const mouse = { ...mouseHomeFor(initialLayout) };
  // 对方窗口：收到一条「移动鼠标」op 时从 mouseFrom 匀速滑到 mouseGoal（一条 op 的时长），
  // 否则 20 步/秒的 op 会让鼠标在键盘上跳着走。主窗直接落位。
  const mouseGoal = { ...mouse };
  const mouseFrom = { ...mouse };
  let mouseGliding = 0;
  let mouseGlideProgress = 1;
  const workstation = {
    pressDepths: depths,
    mouse,
    mouseButtons: { ...emptyMouseButtonDepths },
    devicesFacePet: false,
    keyboardLayout: initialLayout,
  };
  let character = syncCharacter();
  /** 头顶的帽子。内置角色专属，外部角色包不戴帽。 */
  let hat: HatId = 'none';
  const runtimeHost = new CharacterRuntimeHost(createBuiltinPackRuntime(), legacyCharacterToRef(character).memberId);
  const actionRegistry = new ActionRegistry(runtimeHost.runtime, runtimeHost.memberId);
  let activeVectorRuntime: VectorPackRuntime | null = null;
  let vectorPointerGesture: VectorGesture | null = null;
  let exitConfirmed = false;
  let exitDuration = 0;
  let vectorHandoff: { from: string; startedAt: number; duration: number } | null = null;
  let vectorIdle: IdleActionBinding | undefined;
  /** 已经同步给对端的向量动作 id（主窗用；peer 端为 null）。 */
  let syncedVectorActionId: string | null = null;
  let startupSelection: CharacterRef | null = null;
  let startupSelectionVersion = 0;

  function isVectorRuntime(runtime: PackRuntime): runtime is VectorPackRuntime {
    return 'controller' in runtime;
  }

  function trialDrawRuntime(runtime: PackRuntime, memberId: string): void {
    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = 60;
    probeCanvas.height = 50;
    const probeCtx = probeCanvas.getContext('2d');
    if (!probeCtx) {
      probeCanvas.width = 0;
      throw new Error('无法创建角色包试绘画布');
    }
    try {
      probeCtx.setTransform(probeCanvas.width / scene.width, 0, 0, probeCanvas.height / scene.height, 0, 0);
      runtime.drawMember(probeCtx, {
        memberId,
        nowMs: performance.now(),
        facing: 'left',
        workstation: {
          mouse: mouseHomeFor(workstation.keyboardLayout),
          mouseButtons: { ...emptyMouseButtonDepths },
          keyboardLayout: workstation.keyboardLayout,
          devicesFacePet: workstation.devicesFacePet,
          pressDepths: new Map(),
        },
        leftPaw: null,
        rightPaw: null,
        headRub: { x: 0, y: 0, amount: 0 },
        sweat: null,
        cleanFrame: true,
      });
    } finally {
      probeCanvas.width = 0;
    }
  }

  function syncActiveMember(memberId: string): void {
    runtimeHost.selectMember(memberId);
    actionRegistry.bind(runtimeHost.runtime, runtimeHost.memberId);
    activeVectorRuntime?.controller.reset();
    syncVectorAction();
  }

  function applySceneOpacity(): void {
    const percentage = passThroughHovered && exitStartedAt === null
      ? Math.min(baseOpacity, passThroughHoverOpacity)
      : baseOpacity;
    if (sceneOpacity !== percentage) {
      sceneOpacity = percentage;
      queueNativeFrame();
    }
    const opacity = String(percentage / 100);
    if (stage.style.opacity !== opacity) stage.style.opacity = opacity;
  }

  function setBaseOpacity(percentage: number): void {
    baseOpacity = percentage;
    applySceneOpacity();
  }

  function startPetDragging(): void {
    if (!tauri) return;
    void tauri.core.invoke('start_pet_dragging').catch((error: unknown) => {
      console.error('拖动桌宠窗口失败', error);
    });
  }

  function isCursorOnCharacter(cursor: PassThroughCursor): boolean {
    if (canvas.width <= 0 || canvas.height <= 0) return false;
    const x = Math.min(canvas.width - 1, Math.max(0, Math.floor(cursor.x * canvas.width)));
    const y = Math.min(canvas.height - 1, Math.max(0, Math.floor(cursor.y * canvas.height)));
    return ctx.getImageData(x, y, 1, 1).data[3] > 0;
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

  if (tauri) {
    const { core } = tauri;
    try {
      // Subscribe before fetching the initial state so a change during startup isn't lost.
      let powerEvent = false;
      await petWindow?.listen<boolean>('pet-low-power', ({ payload }) => {
        powerEvent = true;
        lowPowerMode = payload;
        if (lowPowerMode) stopAiAction();
        cadence.reset();
      }).catch(console.error);
      const settings = await core.invoke<PetSettings>('get_pet_settings');
      sceneTop = settings.sceneTop ?? 0;
      if (sceneTop) {
        // Keep the controls and pointer coordinates on the original stage.
        // Only the canvas extends upward into the extra window space.
        stage.classList.add('padded');
        stage.style.setProperty('--scene-ratio', String(1 + sceneTop / scene.height));
      }
      if (settings.musicAvailable && petWindow) {
        if (peerMode) {
          // 对方窗口不监听本机媒体：听歌状态由对端的 state 同步（applyPeerMusic），
          // 这里只记下平台支持音乐动效，允许按对端状态摇摆。
          musicAvailable = true;
        } else {
          await petWindow.listen<[number, boolean]>('pet-music', ({ payload }) => {
            const [generation, playing] = payload;
            if (!monitoring || generation !== musicGeneration) return;
            applyMusicState(playing);
          }).then(() => { musicAvailable = true; }).catch(console.error);
        }
      }
      // Windows opts in through a saved preference. Only AppKit needs the
      // visibility bridge and short occlusion grace period below.
      macWindow = settings.lowPowerMode !== undefined;
      paceMotion = macWindow || settings.preferences.powerSaving !== undefined;
      if (!powerEvent) lowPowerMode = settings.lowPowerMode ?? settings.preferences.powerSaving ?? false;
      inputEnabled = settings.inputEnabled;
      if (settings.linuxInput !== undefined && settings.linuxInput !== 'wayland') {
        const buffer = document.createElement('canvas');
        const drawingContext = buffer.getContext('2d');
        if (drawingContext) {
          frameBuffer = buffer;
          ctx = drawingContext;
          displayContext.globalCompositeOperation = 'copy';
        }
      }
      character = settings.preferences.character;
      syncActiveMember(legacyCharacterToRef(character).memberId);
      if (!peerMode && settings.characterSelection) {
        startupSelection = settings.characterSelection;
        startupSelectionVersion = settings.selectionVersion ?? 1;
      }
      projectionEnabled = settings.preferences.keyProjection;
      accessoryStates = { ...(settings.preferences.accessories ?? {}) };
      hat = resolveHatPreference(settings.preferences, accessoryStates);
      startupHeadphones = headphonePreference(accessoryStates, settings.preferences.headphones);
      restPreferences = settings.preferences.restReminder ?? defaultRestReminder;
      workstation.devicesFacePet = settings.preferences.devicesFacePet;
      passThroughCursor = settings.passThroughCursor ?? null;
      if (isKeyboardLayout(settings.preferences.keyboardLayout)) {
        workstation.keyboardLayout = settings.preferences.keyboardLayout;
        Object.assign(mouse, mouseHomeFor(workstation.keyboardLayout));
      }
      setBaseOpacity(settings.preferences.opacity);
    } catch (error) {
      console.error('读取桌宠设置失败', error);
    }
    canvas.tabIndex = 0;
    canvas.title = '按住头顶揉一揉，按住左脸颊捏一捏，拖动身体或键盘移动桌宠，右键打开桌宠菜单';
    canvas.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      resetMouseButtons();
      clearMouseClickEffects(80);
      void core.invoke('open_pet_menu', {
        x: event.clientX,
        y: event.clientY,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      }).catch((error: unknown) => {
        console.error('打开桌宠菜单失败', error);
        status.textContent = '打开桌宠菜单失败';
      });
    });
  } else {
    projectionControl.addEventListener('change', () => setProjectionEnabled(projectionControl.checked));
    layoutControl?.addEventListener('change', () => {
      if (isKeyboardLayout(layoutControl.value)) setKeyboardLayout(layoutControl.value);
    });
    characters.addEventListener('change', () => selectCharacter(syncCharacter()));
  }

  let selectedCharacter = character;
  let characterSwitch: { to: Character; startedAt: number } | null = null;
  let gazeKey: KeyPlacement | undefined;
  let windowVisible = true;
  let nativeReveal = false;
  function isHidden(): boolean {
    return !windowVisible || (document.hidden && !nativeReveal);
  }

  const restoreExternal = startupSelection && startupSelection.packId !== BUILTIN_PACK_ID;
  let entranceStartedAt: number | null = isHidden() || peerMode || restoreExternal || !actionRegistry.planEntrance().animate
    ? null : performance.now();
  headphones.initFromPreference(
    // 陪伴模式的对方窗口只镜像对端的角色/帽子/动作，耳机是本机偏好，不在对方窗口上单独播放。
    !peerMode && startupHeadphones.enabled,
    performance.now(),
    peerMode || entranceStartedAt !== null || Boolean(restoreExternal) || isHidden(),
    peerMode ? null : startupHeadphones.color,
    peerMode ? undefined : startupHeadphones.model,
  );
  const inputs = new Map<string, KeyMotion>();
  const motions = new Map<KeyPlacement, KeyMotion>();
  const mouseButtons: Record<MouseButton, MouseButtonMotion> = {
    left: { held: false, progress: 0, completingTap: false },
    right: { held: false, progress: 0, completingTap: false },
    middle: { held: false, progress: 0, completingTap: false },
  };
  const mouseClickEffects: MouseClickEffect[] = [];
  const left: HandMotion = { target: null, pose: null, from: null, travel: 1, keyDistance: 0 };
  const right: HandMotion = { ...left };
  const headRub: HeadRubMotion = { x: 0, y: 0, amount: 0 };
  const cheekPinch: CheekPinchMotion = { x: 0, y: 0, amount: 0, returning: false };
  let hitRegions: readonly HitRegion[] = [];
  let headRubGesture: HeadRubGesture | null = null;
  let cheekPinchGesture: HeadRubGesture | null = null;
  let pendingKeyTap: PendingKeyTap | null = null;
  let pointer: MousePosition | null = null;
  let nativeMouse = false;
  let mouseIdleTimer: number | undefined;
  let mouseIdleAt = 0;
  let lastMouseMoveAt = -Infinity;
  let mouseScaleX = 1;
  let mouseScaleY = 1;
  let typingZone: 'main' | 'side' | null = null;
  let typingZoneUntil = -Infinity;
  let hoverHoldUntil = -Infinity;
  let typingIdleTimer: number | undefined;
  const typingOffset = { x: 0, y: 0 };
  const typingGaze = { x: 0, y: 0 };
  let typingReady = 0;
  let mouseSwing = 0;
  let frameId: number | null = null;
  let heldFrameTimer: number | undefined;
  let holdUntil = 0;
  let previousTime = 0;
  let typingStartedAt = -Infinity;
  let lastKeyPressAt = -Infinity;
  let sweat: { startedAt: number; lastPressAt: number } | null = null;
  let lastActivityAt = performance.now();
  let remoteRub: { x: number; y: number; expires: number } | null = null;
  let remotePinch: { x: number; y: number; expires: number } | null = null;
  let idleExit: IdleExit | null = null;
  let queuedInteraction: string | null = null;
  let queuedVectorMember: string | null = null;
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
    if (peerMode) return;
    clearRestTimer();
    if (!Number.isFinite(at) || isHidden() || exitStartedAt !== null) return;
    const delay = Math.min(2_147_483_647, Math.max(1, Math.ceil(at - performance.now())));
    restTimer = window.setTimeout(() => {
      restTimer = undefined;
      if (performance.now() < at) armRestTimer(at);
      else render();
    }, delay);
  }

  function restartRestTimer(now: number): void {
    restDueAt = restPreferences.enabled ? now + restPreferences.minutes * 60_000 : Infinity;
    armRestTimer(restDueAt);
  }

  function finishRestReminder(now: number): void {
    if (!restReminder) return;
    restReminder = null;
    restButton.hidden = true;
    restartRestTimer(now);
  }

  function dismissRestReminder(now: number, stretch: boolean): void {
    if (restReminder?.phase === 'vector') {
      activeVectorRuntime?.controller.stopTimeline();
      syncVectorAction();
      finishRestReminder(now);
      lastActivityAt = now;
      vectorIdle = undefined;
      if (stretch) startVectorAction(actionRegistry.restReminderAcknowledgeAction(), now);
      scheduleMotion();
      return;
    }
    if (restReminder?.phase !== 'rubbing' || activeIdle?.kind !== 'cheekRub') return;
    restReminder = { phase: 'closing', rubbingElapsedMs: now - activeIdle.startedAt, stretch };
    restButton.hidden = true;
    clearRestTimer();
    beginIdleExit(now);
    scheduleMotion();
  }

  function advanceRestReminder(now: number): boolean {
    if (peerMode || isHidden() || exitStartedAt !== null || entranceStartedAt !== null) return false;
    if (activeVectorRuntime) {
      if (restReminder?.phase === 'vector') {
        if (restReminder.respondBy === null && now >= restReminder.startedAt + restReminderButtonDelayMs) {
          restReminder.respondBy = now + restReminderResponseMs;
          restButton.hidden = false;
          armRestTimer(restReminder.respondBy);
        } else if (restReminder.respondBy !== null && now >= restReminder.respondBy) {
          dismissRestReminder(now, false);
        }
      } else if (now >= restDueAt && !vectorPointerGesture && !pendingKeyTap && !vectorHandoff
        && !activeVectorRuntime.controller.isTimelineLocked) {
        restDueAt = Infinity;
        restReminder = { phase: 'vector', startedAt: now, respondBy: null };
        activeVectorRuntime.controller.stopTimeline();
        syncVectorAction();
        startVectorAction(actionRegistry.restReminderStartAction(), now);
        armRestTimer(now + restReminderButtonDelayMs);
        scheduleIdleTick(now);
      }
      return false;
    }
    if (restReminder?.phase === 'rubbing' && activeIdle?.kind === 'cheekRub') {
      if (restReminder.respondBy === null) {
        if (now - activeIdle.startedAt >= restReminderButtonDelayMs) {
          restReminder.respondBy = now + restReminderResponseMs;
          restButton.hidden = false;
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
      || interactionMode() !== 'normal' || headphones.isTransitioning() || pendingExit
      || headRubGesture || cheekPinchGesture || pendingKeyTap) return false;
    if (activeIdle) {
      beginIdleExit(now);
    } else if (headphones.requestTakeOffFor({ kind: 'restReminder' }, now)) {
      stopHeadRub();
      stopCheekPinch(true);
      clearInput(true, true);
      updateSceneLabel();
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
    if (restPreferences.enabled === next.enabled && restPreferences.minutes === next.minutes
      && restPreferences.condition === next.condition) return;
    restPreferences = next;
    const now = performance.now();
    if (!restReminder) restartRestTimer(now);
    else if (!next.enabled && (restReminder.phase === 'rubbing' || restReminder.phase === 'vector')) dismissRestReminder(now, false);
    else if (!next.enabled && restReminder.phase === 'closing') restReminder.stretch = false;
  }

  restButton.addEventListener('click', () => {
    if ((restReminder?.phase !== 'rubbing' && restReminder?.phase !== 'vector') || restReminder.respondBy === null) return;
    const now = performance.now();
    dismissRestReminder(now, now < restReminder.respondBy);
    render();
  });
  for (const event of ['pointerenter', 'pointerleave', 'pointerdown', 'pointerup', 'focus', 'blur']) {
    restButton.addEventListener(event, () => {
      if (!restButton.hidden) scheduleMotion();
    });
  }

  function clearKeyProjections(): void {
    if (canvasProjections.length) {
      clearCanvasKeyProjections(canvasProjections);
      if (!isHidden()) queueMicrotask(render);
    }
    clearDomKeyProjections(projectionLayer);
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

  /** 时间线动作能给出的固定时长；循环动作不带 ms（对端一直演到收到 off）。 */
  function vectorActionSyncMs(action: ActionRegistration): number | undefined {
    const behavior = action.behavior;
    if (!isTimelineBehavior(behavior) || behavior.loop) return undefined;
    const duration = timelineDurationMs(behavior);
    return duration > 0 && duration <= 60_000 ? Math.round(duration) : undefined;
  }

  /**
   * 把向量控制器当前的时间线动作同步给对端。
   *
   * 外部角色包的动作 id 直接作为 anim 帧的 kind 透传（中继只校验安全标识符）；
   * 内置角色没有 activeVectorRuntime，这里永远走不到，不会和内置 anim 重复发送。
   * 由控制器状态反推当前动作：自然播完、被替换、被取消（reset/stopTimeline）后
   * 都能在这里补发 off。
   */
  function syncVectorAction(): void {
    if (peerMode) return;
    const active = activeVectorRuntime?.controller.activeTimelineAction ?? null;
    const current = active?.id ?? null;
    if (current === syncedVectorActionId) return;
    if (syncedVectorActionId !== null) sendAnim(syncedVectorActionId, false);
    syncedVectorActionId = current;
    if (active === null) return;
    sendAnim(active.id, true, vectorActionSyncMs(active));
  }

  function startVectorAction(action: ActionRegistration | undefined, now: number, source?: 'menu' | 'random'): void {
    if (!action || !activeVectorRuntime) return;
    const { controller } = activeVectorRuntime;
    if (!controller.startTimeline(action, now, source)) return;
    // 同一个动作重新触发（菜单再点一次）：先发 off 让对端也从头重播，
    // 否则 syncVectorAction 看到 id 没变会直接跳过，对端还在演上一轮。
    if (syncedVectorActionId === action.id) {
      sendAnim(action.id, false);
      syncedVectorActionId = null;
    }
    if (controller.isTimelineLocked) clearInput(true, true);
    syncVectorAction();
    scheduleMotion();
  }

  function switchVectorMember(memberId: string, now: number): void {
    const from = runtimeHost.memberId;
    const plan = actionRegistry.planHandoff(from, memberId);
    syncActiveMember(memberId);
    if (plan.animate && plan.durationMs > 0) {
      vectorHandoff = { from, startedAt: now, duration: plan.durationMs };
    }
    updateSceneLabel();
    scheduleMotion();
  }

  function updateVectorActions(now: number): void {
    // 对端窗口只演远端帧发来的动作，不自己挑待机/随机动作（否则和主窗各演各的）。
    if (peerMode) return;
    if (!activeVectorRuntime) return;
    const controller = activeVectorRuntime.controller;
    if (restReminder || vectorPointerGesture || controller.isPointerActive || inputs.size || hasHeldMouseButton()) return;
    // Manual actions finish first. A higher priority idle may replace a looping idle.
    if (controller.isAnimating && (controller.isTimelineLocked || controller.activeTimelineActionId !== vectorIdle?.action.id)) return;
    const idle = actionRegistry.pickIdleAction(now - lastActivityAt);
    if (idle && idle !== vectorIdle) {
      vectorIdle = idle;
      const { action } = idle;
      const behavior = action.behavior;
      startVectorAction(idle.loop && isTimelineBehavior(behavior)
        ? { ...action, behavior: { ...behavior, loop: true } } : action, now);
    } else if (!controller.isAnimating) {
      const picked = actionRegistry.tryPickRandomAction(now, lastActivityAt, Math.random);
      startVectorAction(picked?.action, now, 'random');
    }
  }

  function nextIdleWaitMs(now: number): number {
    if (activeVectorRuntime) {
      const blink = activeVectorRuntime.nextBlinkDelay(runtimeHost.memberId, now);
      // 对端窗口不自己挑动作，只按眨眼节拍重绘。
      if (peerMode) return blink;
      if (restReminder) return Math.min(blink, reducedMotion.matches ? Infinity : restReminderTitleFrameMs);
      if (vectorPointerGesture || inputs.size || hasHeldMouseButton()) return blink;
      const elapsed = now - lastActivityAt;
      const next = actionRegistry.index.idle.find(entry => entry.afterMs > elapsed);
      const idleDue = actionRegistry.pickIdleAction(elapsed) !== vectorIdle ? 0 : (next?.afterMs ?? Infinity) - elapsed;
      return Math.min(blink, idleDue, actionRegistry.nextRandomCheckAt(now, lastActivityAt) - now);
    }
    const longIdleAt = actionRegistry.hasIdleActions() ? lastActivityAt + idleDelayMs : Infinity;
    const shortIdleAt = actionRegistry.hasRandomActions() ? nextShortIdleAt() : Infinity;
    return Math.min(longIdleAt, shortIdleAt) - now;
  }

  function startIdle(kind: IdleKind, now: number, manual = false,
    options: { aiRequest?: ShortIdleKind; elapsed?: number } = {}): void {
    const locked = !restReminder && isShortIdle(kind) && requiresCompletion(actionRegistry.getAction(kind));
    const manualMs = manual
      ? manualIdleMs[kind] ?? shortIdleAction(kind)?.durationMs
      : undefined;
    const startedAt = now - (options.elapsed ?? 0);
    const until = manualMs !== undefined ? startedAt + manualMs : undefined;
    // 不可打断的随机动作会屏蔽松键事件，先清空此前按住的键和鼠标。
    if (locked && !manual) {
      stopCheekPinch(true);
      clearInput(true, true);
    }
    activeIdle = {
      kind,
      startedAt,
      aiRequest: options.aiRequest,
      mode: locked ? 'locked' : manual ? 'manual' : 'normal',
      ...(until !== undefined ? { until } : {}),
    };
    if (!peerMode) {
      if (!manual && kind === 'sleep') sendIdle(0);
      else sendAnim(kind, true, manualMs);
    }
    if ((kind === 'fishing' || kind === 'phone') && restPreferences.enabled && restPreferences.condition === 'noFishing') {
      restartRestTimer(now);
    }
    pendingSleep = false;
    clearKeyProjections();
    clearMouseClickEffects();
    updateSceneLabel();
    status.textContent = restReminder?.phase === 'rubbing' ? restReminderAnnouncement : `${character}${idleDescription(kind)}`;
  }

  function beginIdleExit(now: number, queueSleep = false, keepMode = true): void {
    if (!activeIdle) return;
    const exiting = activeIdle;
    if (!peerMode) {
      if (exiting.mode !== 'manual' && exiting.kind === 'sleep') sendIdle(null);
      else sendAnim(exiting.kind, false);
    }
    const elapsedMs = now - activeIdle.startedAt;
    if (isShortIdle(activeIdle.kind)) lastShortIdleEndedAt = now;
    if (activeIdle.kind === 'fishing') {
      idleExit = { kind: 'fishing', at: now, elapsedMs };
    } else {
      const from = deskIdlePoseAt(activeIdle.kind, elapsedMs, character);
      idleExit = from ? { kind: 'desk', at: now, from, mode: keepMode ? activeIdle.mode : 'normal' } : null;
    }
    const previousText = `${character}${idleDescription(activeIdle.kind)}`;
    activeIdle = null;
    pendingSleep = queueSleep;
    if (status.textContent === previousText || status.textContent === restReminderAnnouncement) status.textContent = '';
    updateSceneLabel();
  }

  function armIdleTimer(now: number, waitMs: number): void {
    if (!Number.isFinite(waitMs)) return;
    const delay = Math.min(2_147_483_647, Math.max(1, Math.ceil(waitMs)));
    idleTimerAt = now + delay;
    idleTimer = window.setTimeout(updateIdleScene, delay);
  }

  function scheduleIdleTick(now: number): void {
    window.clearTimeout(idleTimer);
    idleTimer = undefined;
    idleTimerAt = Infinity;
    // 对方窗口不能自己挑动作演（否则对端明明在敲键，我这边却自顾自喝茶），
    // 但**对端推来的**那段待机要按帧推进到自然结束 —— 它没有主窗的待机定时器，
    // 不排这一下，补妆/喝茶就只演一格，然后一直定格。
    // 这里**不能**看 document.hidden。实测：release 包用 open 启动、窗口
    // 明明在屏幕上（CGWindow onscreen=1），peer 窗口的 document.hidden
    // 却是 true、visibilityState 永远是 'hidden' —— 透明 + 置顶 + 无边框的
    // WKWebView 被系统判成不可见。信了它，定时器一次都不会排，补妆就卡死。
    // 真正的功耗门是「有没有动作在演」：空闲时不排定时器，CPU 为 0。
    if ((!peerMode && isHidden()) || entranceStartedAt !== null || exitStartedAt !== null) return;

    if (activeVectorRuntime) {
      // While a timeline is playing drawFrame evaluates new deadlines itself.
      if (!vectorHandoff && !activeVectorRuntime.controller.isAnimating) armIdleTimer(now, nextIdleWaitMs(now));
      return;
    }
    if (!activeIdle) {
      if (peerMode || pendingSleep || idleExit) return;
      armIdleTimer(now, nextIdleWaitMs(now));
      return;
    }

    // Leave pose deadlines and the end of each action on their original clock.
    const interval = paceMotion ? idleInterval(deskIdleFrameMs, activeIdle.kind === 'sleep', lowPowerMode) : deskIdleFrameMs;
    if (restReminder?.phase === 'rubbing') {
      const elapsed = now - activeIdle.startedAt;
      const titleWait = reducedMotion.matches ? Infinity : restReminderTitleFrameMs - elapsed % restReminderTitleFrameMs;
      const nextFrameAt = now + Math.min(interval, titleWait);
      const time = performance.now();
      armIdleTimer(time, nextFrameAt - time);
      return;
    }

    const action = shortIdleAction(activeIdle.kind);
    if (action) {
      const elapsed = now - activeIdle.startedAt;
      const remaining = action.durationMs - elapsed;
      if (remaining <= 0) {
        beginIdleExit(now);
        scheduleMotion();
        return;
      }
      if (action.nextFrameIn) {
        armIdleTimer(now, action.nextFrameIn(elapsed));
        return;
      }
      const enterMs = idleEnterDuration(activeIdle.kind, character);
      if (elapsed < enterMs) scheduleMotion();
      const wait = elapsed < enterMs ? enterMs - elapsed
        : activeIdle.kind === 'headStack' ? headStackNextBeatIn(character, elapsed) : interval;
      armIdleTimer(now, Math.min(wait, remaining));
      return;
    }

    if (activeIdle.until !== undefined && now >= activeIdle.until) {
      beginIdleExit(now);
      scheduleMotion();
      return;
    }
    const deepSleepRemaining = activeIdle.kind !== 'sleep' && activeIdle.mode !== 'manual'
      ? lastActivityAt + deepSleepIdleMs - now : Infinity;
    if (deepSleepRemaining <= 0) {
      beginIdleExit(now, true);
      scheduleMotion();
      return;
    }

    const elapsed = now - activeIdle.startedAt;
    const enterMs = idleEnterDuration(activeIdle.kind, character);
    if (elapsed < enterMs) scheduleMotion();
    let wait = elapsed < enterMs
      ? enterMs - elapsed
      : activeIdle.kind === 'fishing'
        ? fishingFrameMs - (elapsed - fishingCycleStartMs + fishingEntryOffsetMs) % fishingFrameMs
        : interval;
    if (activeIdle.until !== undefined) wait = Math.min(wait, Math.max(0, activeIdle.until - now));
    armIdleTimer(now, Math.min(wait, deepSleepRemaining));
  }

  function syncMusicMonitor(): void {
    if (peerMode) {
      // 对方窗口不监控本机媒体：monitoring 只表示「对端正戴着耳机、允许摇摆」。
      // 和对方窗口的待机调度一样不看 document.hidden（release 下它可能永远是 true）。
      const next = musicAvailable && headphones.phase === 'wearing'
        && !activeVectorRuntime && !pendingExit && exitStartedAt === null;
      if (monitoring === next) return;
      monitoring = next;
      if (!next) {
        // 对端的 music 是状态、不是本机媒体会话：入场/待机摘耳机时只是暂时不能摇摆，
        // 不能把还没生效的播放状态一起清掉（否则进来时正听歌，过场结束还是醒着的）。
        cancelMusicFrame();
        wantsMusicFrame = false;
        updateSceneLabel();
      } else if (music.active) {
        // monitoring 刚打开时对端可能已经在听歌：重画一帧把 wantsMusicFrame 打开。
        render();
      }
      return;
    }
    if (!musicAvailable || !tauri) return;
    const enabled = headphones.phase === 'wearing' && headphones.desired
      && !isHidden() && !activeVectorRuntime && !pendingExit && exitStartedAt === null;
    if (monitoring === enabled) return;
    monitoring = enabled;
    const generation = ++musicGeneration;
    if (!enabled) {
      window.clearTimeout(playbackTimer);
      playbackTimer = undefined;
      playbackTarget = null;
      cancelMusicFrame();
      wantsMusicFrame = false;
      music.reset();
      updateSceneLabel();
    }
    void tauri.core.invoke('set_music_monitor', { enabled, generation }).catch(error => {
      if (generation === musicGeneration) monitoring = false;
      console.error(error);
    });
  }

  function cancelMusicFrame(): void {
    if (musicTimer === undefined) return;
    window.clearTimeout(musicTimer);
    musicTimer = undefined;
  }

  function scheduleMusicFrame(): void {
    if (!wantsMusicFrame || frameId !== null || musicTimer !== undefined) return;
    musicTimer = window.setTimeout(() => {
      musicTimer = undefined;
      if (frameId === null) render();
    }, 1000 / (lowPowerMode ? 15 : 30));
  }

  function render(): void {
    // Settings and resize events can still arrive after the caches are released.
    if (isHidden() && exitStartedAt === null && !pendingExit) return;
    cancelMusicFrame();
    wantsMusicFrame = false;
    drawFrame();
    syncMusicMonitor();
    if (!pendingExit && exitStartedAt === null) reminders.paint(ctx, sceneToCanvas, sceneTop, passThroughHovered);
    // Continuous motion owns the redraw until its final frame.
    if (previousTime === 0) scheduleMusicFrame();
    syncPassThroughHover();
    if (frameBuffer) {
      if (canvasProjections.length) {
        ctx.save();
        ctx.setTransform(sceneToCanvas);
        drawCanvasKeyProjections(ctx, canvasProjections, performance.now());
        ctx.restore();
      }
      // Replace the entire visible bitmap, including transparent pixels.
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

  function clearScene(): void {
    ctx.setTransform(sceneToCanvas);
    ctx.clearRect(0, -sceneTop, scene.width, scene.height + sceneTop);
  }

  /** 帽子在画面里露出多少（0~1）。用来判断这一帧要不要画。 */
  function visibleHatRatio(anchor: DOMMatrix, which: HatId): number {
    const top = anchor.transformPoint(new DOMPoint(120, hatEdgeY(which, 'top'))).y;
    const bottom = anchor.transformPoint(new DOMPoint(120, hatEdgeY(which, 'bottom'))).y;
    const height = bottom - top;
    if (height <= 0 || !Number.isFinite(height)) return 1;
    const visible = Math.min(bottom, canvas.height) - Math.max(top, 0);
    return Math.max(0, visible) / height;
  }

  /** 当前帧头部区域对应的帽子变换（头部局部 → 画布像素）。 */
  let hatAnchor: DOMMatrix | null = null;
  /** 帽子的连续 yaw：-1 朝左 3/4、0 正面、+1 朝右 3/4。 */
  let hatYaw = -1;

  function captureHatAnchor(): void {
    if (hat === 'none' || activeVectorRuntime) return;
    const head = hitRegions.find((region) => region.id === 'head');
    if (!head) return;
    const space = head.hatSpace ?? head;
    hatAnchor = hatMatrix(space.transform, space.path);
  }

  function drawFrame(): void {
    hatAnchor = null;
    hatYaw = -1;
    try {
      drawFrameBody();
    } finally {
      const anchor = hatAnchor as DOMMatrix | null;
      const shown = anchor ? visibleHatRatio(anchor, hat) : 0;
      if (anchor && hat !== 'none' && shown >= 0.5) {
        ctx.save();
        // hatAnchor 已经是「头部局部 → 画布像素」的完整矩阵，必须从单位矩阵起步。
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        drawHat(ctx, anchor, hat, hatYaw);
        ctx.restore();
      }
    }
    // 时间线动作在这一帧里自然播完时，在这里补发 off（主窗才会发帧）。
    syncVectorAction();
  }

  function drawFrameBody(): void {
    const now = performance.now();
    holdUntil = 0;
    if (frameBuffer) ctx.reset?.();
    clearScene();

    const memberAccessories = (memberId: string): Readonly<Record<string, SavedAccessoryState>> | null => {
      if (!activeVectorRuntime) return null;
      const prefix = `${runtimeHost.packId}:${memberId}:`;
      let result: Record<string, SavedAccessoryState> | null = null;
      for (const [key, state] of Object.entries(accessoryStates)) {
        if (!key.startsWith(prefix)) continue;
        result ??= Object.create(null) as Record<string, SavedAccessoryState>;
        result[key.slice(prefix.length)] = state;
      }
      return result;
    };

    const buildFrame = (overrides: Partial<MemberFrame> = {}): MemberFrame => ({
      memberId: runtimeHost.memberId,
      nowMs: now,
      facing: 'left',
      workstation,
      leftPaw: left.pose,
      rightPaw: right.pose,
      headRub,
      sweat: null,
      gazeOffset: typingGaze,
      typingOffset,
      cleanFrame: false,
      headphones: activeVectorRuntime ? null : headphones.frameState(),
      accessories: memberAccessories(overrides.transition?.kind === 'handoff'
        ? overrides.transition.fromMemberId : runtimeHost.memberId),
      partnerAccessories: overrides.transition?.kind === 'handoff'
        ? memberAccessories(overrides.transition.toMemberId) : null,
      hat,
      ...overrides,
    });

    if (exitStartedAt !== null) {
      const elapsed = Math.min(now - exitStartedAt, exitDuration);
      fishingFrameVisible = false;
      const transition = { kind: 'exit' as const, elapsedMs: elapsed, memberId: runtimeHost.memberId };
      hitRegions = runtimeHost.draw(ctx, buildFrame({ transition }));
      holdUntil = exitStartedAt + runtimeHost.transitionHoldUntil(transition);
      return;
    }
    if (entranceStartedAt !== null) {
      const elapsed = now - entranceStartedAt;
      if (elapsed < actionRegistry.planEntrance().durationMs) {
        fishingFrameVisible = false;
        const transition = { kind: 'entrance' as const, elapsedMs: elapsed, memberId: runtimeHost.memberId };
        hitRegions = runtimeHost.draw(ctx, buildFrame({ transition }));
        holdUntil = entranceStartedAt + runtimeHost.transitionHoldUntil(transition);
        return;
      }
      endEntrance(now);
    }
    if (activeVectorRuntime) {
      const facing = gazeKey ? keyPosition(gazeKey, workstation.devicesFacePet).facing : 'left';
      if (vectorHandoff) {
        const elapsedMs = now - vectorHandoff.startedAt;
        if (elapsedMs < vectorHandoff.duration) {
          const transition = {
            kind: 'handoff' as const, fromMemberId: vectorHandoff.from, toMemberId: runtimeHost.memberId, elapsedMs,
          };
          hitRegions = runtimeHost.draw(ctx, buildFrame({ facing, transition }));
          holdUntil = vectorHandoff.startedAt + runtimeHost.transitionHoldUntil(transition);
          return;
        }
        vectorHandoff = null;
        lastActivityAt = now;
      }
      advanceRestReminder(now);
      updateVectorActions(now);
      hitRegions = runtimeHost.draw(ctx, buildFrame({ facing, cleanFrame: true }));
      // The vector controller retires a completed timeline while drawing its last frame.
      if (!activeVectorRuntime.controller.isAnimating) {
        if (queuedVectorMember) {
          switchVectorMember(queuedVectorMember, now);
          queuedVectorMember = null;
        } else if (queuedInteraction) {
          triggerInteraction(queuedInteraction);
          queuedInteraction = null;
        }
      }
      if (restReminder?.phase === 'vector') {
        drawRestReminderTitle(ctx, now - restReminder.startedAt, reducedMotion.matches);
        if (restReminder.respondBy !== null) {
          drawRestReminderButton(ctx, restButton, reducedMotion.matches, now - restReminder.respondBy + restReminderResponseMs);
        }
      }
      drawMouseClickEffects(ctx, mouseClickEffects, runtimeHost.deviceTheme.mouse === 'pink', now, scene.width);
      return;
    }
    advanceHeadphones(now);
    // 待机取消等路径会在不走 updateSceneLabel 的情况下把耳机戴回去，这里兜底同步给陪伴模式。
    publishHeadphones();
    if (exitStartedAt !== null) {
      const elapsed = Math.min(now - exitStartedAt, exitDuration);
      fishingFrameVisible = false;
      const transition = { kind: 'exit' as const, elapsedMs: elapsed, memberId: runtimeHost.memberId };
      hitRegions = runtimeHost.draw(ctx, buildFrame({ transition, headphones: null }));
      holdUntil = exitStartedAt + runtimeHost.transitionHoldUntil(transition);
      return;
    }
    updateCharacterSwitch(now);
    // Sweat already keeps animation frames running throughout its fade.
    if (sweat && now - sweat.lastPressAt >= rapidKeyGapMs + sweatFadeMs) sweat = null;
    const sweatMotion = sweat && {
      elapsedMs: now - sweat.startedAt,
      opacity: 1 - Math.min(1, Math.max(0, (now - sweat.lastPressAt - rapidKeyGapMs) / sweatFadeMs)),
    };
    let fishing = fishingMotionAt(now);
    let deskIdle = currentDeskIdleAt(now);
    // 退场结束后先执行最后一次点播，避免在两个动作之间戴回耳机。
    if (queuedInteraction && isShortIdle(queuedInteraction) && !activeIdle && !idleExit) {
      const kind = queuedInteraction;
      queuedInteraction = null;
      lastActivityAt = now;
      if (requestStartIdle(kind, now, true)) {
        scheduleIdleTick(now);
        deskIdle = currentDeskIdleAt(now);
      }
    }
    if (!headphones.isTransitioning() && advanceRestReminder(now)) {
      fishing = fishingMotionAt(now);
      deskIdle = currentDeskIdleAt(now);
    }
    if (!headphones.isTransitioning() && !peerMode && !fishing && !deskIdle && !activeIdle
      && pendingSleep && !characterSwitch && !isHidden()) {
      if (requestStartIdle('sleep', now, false)) {
        deskIdle = currentDeskIdleAt(now);
        scheduleIdleTick(now);
      }
    }
    if (deskIdle?.kind === 'headStack' && headphones.isVisiblyWorn()) {
      const fallen = headphones.isWearingEarPods()
        ? deskIdle.pose.impactMs >= earPodsFallMs : deskIdle.pose.swatMs >= headphoneFlightMs;
      if (fallen) headphones.resetToOff();
    }
    // Resolve idle exits and queued actions before applying deferred headphone preferences.
    // This may be the last scheduled frame after waking from a long idle.
    if (headphones.onBlockerFinished(now, isHeadphonePutOnBlocked())) {
      clearInput(true, true);
      updateSceneLabel();
      scheduleMotion();
    }
    if (headphones.isTransitioning()) {
      fishingFrameVisible = false;
      hitRegions = runtimeHost.draw(ctx, buildFrame());
      // 戴/摘耳机过渡帧也是真实的头部命中区，帽子继续跟着头走，避免过渡期间帽子消失。
      captureHatAnchor();
      return;
    }
    const amount = isFishingVisible(fishing) ? fishing.amount : 0;
    const facing = gazeKey ? keyPosition(gazeKey, workstation.devicesFacePet).facing : 'left';
    const pinkMouse = runtimeHost.deviceTheme.mouse === 'pink';
    if (characterSwitch) {
      fishingFrameVisible = false;
      const elapsed = now - characterSwitch.startedAt;
      const transition = {
        kind: 'handoff' as const,
        fromMemberId: runtimeHost.memberId,
        toMemberId: legacyCharacterToRef(characterSwitch.to).memberId,
        elapsedMs: elapsed,
      };
      hitRegions = runtimeHost.draw(ctx, buildFrame({ facing, transition }));
      holdUntil = characterSwitch.startedAt + runtimeHost.transitionHoldUntil(transition);
      return;
    }
    if (cheekPinch.amount > 0) {
      fishingFrameVisible = false;
      hitRegions = runtimeHost.draw(ctx, buildFrame({ sweat: sweatMotion, cheekPinch }));
      captureHatAnchor();
      return;
    }
    fishingFrameVisible = amount >= fishingHandoff;
    if (deskIdle?.kind === 'makeup') {
      hitRegions = runtimeHost.draw(ctx, buildFrame({ sweat: sweatMotion, deskIdle }));
      captureHatAnchor();
      return;
    }
    if (deskIdle?.kind === 'cheekRub') {
      const reminder = restReminder;
      const exit = reminder?.phase === 'closing' && idleExit?.kind === 'desk' && idleExit.from.kind === 'cheekRub'
        ? { elapsed: now - idleExit.at, duration: cheekRubExitDuration(idleExit.from.pose) }
        : null;
      const offset = reminder?.phase === 'rubbing' ? restReminderSceneOffset
        : exit ? restReminderSceneOffset * (1 - smoothStep(exit.elapsed / exit.duration)) : 0;
      hitRegions = runtimeHost.draw(ctx, buildFrame({ sweat: sweatMotion, deskIdle, sceneOffsetY: offset }));
      captureHatAnchor();
      if (reminder?.phase === 'rubbing' && activeIdle) {
        drawRestReminderTitle(ctx, now - activeIdle.startedAt, reducedMotion.matches);
        if (reminder.respondBy !== null) {
          const bubbleElapsed = now - reminder.respondBy + restReminderResponseMs;
          drawRestReminderButton(ctx, restButton, reducedMotion.matches, bubbleElapsed);
        }
      } else if (reminder?.phase === 'closing' && exit) {
        drawRestReminderTitle(ctx, reminder.rubbingElapsedMs + exit.elapsed, reducedMotion.matches, exit.elapsed);
      }
      return;
    }
    if (deskIdle?.kind === 'stretch') {
      hitRegions = runtimeHost.draw(ctx, buildFrame({ facing, sweat: sweatMotion, deskIdle }));
      if (!deskIdle.pose.artwork) drawMouseClickEffects(ctx, mouseClickEffects, pinkMouse, now, scene.width);
      captureHatAnchor();
      return;
    }
    if (!fishing || amount === 0) {
      // Music never counts as input or extends a typing/idle deadline. Active
      // interactions already redraw at their own cadence and supersede this timer.
      const canSway = monitoring && headphones.phase === 'wearing'
        && !deskIdle && !activeIdle && !idleExit && !headRub.amount && !pendingSleep;
      const strength = canSway ? music.amount(now) : 0;
      const pose = strength > 0 ? musicPose(character, music.seconds(now), strength, typingReady,
        mouseSwing, sweatMotion?.opacity ?? 0) : undefined;
      wantsMusicFrame = canSway && (music.active || pose !== undefined);
      hitRegions = runtimeHost.draw(ctx, buildFrame({ sweat: sweatMotion, deskIdle, cleanFrame: true, music: pose }));
      drawMouseClickEffects(ctx, mouseClickEffects, pinkMouse, now, scene.width);
      captureHatAnchor();
      // 打字转头是连续的：turn 0 = 朝左 3/4，0.5 = 正面，1 = 朝右 3/4。
      const faceTurn = deskIdle || headRub.amount > 0
        ? 0
        : Math.max(0, Math.min(1, typingGaze.x / 20));
      hatYaw = 2 * faceTurn - 1;
      return;
    }

    hitRegions = runtimeHost.draw(ctx, buildFrame({
      sweat: sweatMotion,
      fishing: { amount, elapsedMs: fishing.elapsedMs, exiting: idleExit?.kind === 'fishing' },
    }));
    captureHatAnchor();
    if (!fishingFrameVisible) {
      drawMouseClickEffects(ctx, mouseClickEffects, pinkMouse, now, scene.width);
      const faceTurn = headRub.amount > 0 ? 0 : Math.max(0, Math.min(1, typingGaze.x / 20));
      hatYaw = 2 * faceTurn - 1;
    } else {
      // 摸鱼原画是正脸朝观众（只把脑袋顺时针歪了约 7°），帽子必须用正面 yaw=0，
      // 否则 3/4 朝左的帽檐会和正脸打架：前旒偏左、右侧露出后旒，看着像帽子扭向一边。
      // 歪头角度由 fishingHatSpace 的旋转负责，这里只管朝向。
      hatYaw = 0;
    }
  }

  function syncCharacter(): Character {
    return characters.querySelector<HTMLInputElement>('input:checked')?.value === '布布' ? '布布' : '一二';
  }

  /**
   * 把本机耳机的可见状态同步给陪伴模式：对端窗口据此播放戴/摘过渡。
   * 只在主窗发；对方窗口的耳机由对端 state 驱动，不反向广播。
   * 戴着/正在戴 = on，摘下/正在摘 = off，对端按自己的时钟补齐过渡动画。
   */
  function publishHeadphones(): void {
    if (peerMode || !tauri) return;
    const on = !activeVectorRuntime && (headphones.phase === 'puttingOn' || headphones.phase === 'wearing');
    const model = headphones.configuredModel;
    const color = headphones.configuredColor ?? '';
    const key = `${on ? 1 : 0}:${model}:${color}`;
    if (key === lastPublishedHeadphones) return;
    lastPublishedHeadphones = key;
    void tauri.core.invoke('set_companion_headphones', { on, model, color }).catch(() => {
      if (lastPublishedHeadphones === key) lastPublishedHeadphones = '';
    });
  }

  /**
   * 把本机「戴着耳机正在听歌」同步给陪伴模式：对端窗口据此播放摇摆和音符。
   * 只在主窗发；对方窗口的状态由对端 state 驱动（applyPeerMusic）。
   */
  function publishMusic(): void {
    if (peerMode || !tauri) return;
    const playing = music.active;
    if (playing === lastPublishedMusic) return;
    lastPublishedMusic = playing;
    void tauri.core.invoke('set_companion_music', { playing }).catch(() => {
      if (lastPublishedMusic === playing) lastPublishedMusic = null;
    });
  }

  function updateSceneLabel(): void {
    publishHeadphones();
    publishMusic();
    if (activeVectorRuntime) {
      canvas.setAttribute('aria-label', runtimeHost.member.name);
      return;
    }
    const label = exitStartedAt !== null || pendingExit ? `${character}正在蹬桌下班`
      : entranceStartedAt !== null ? `${character}正在从键盘后粗现`
      : characterSwitch ? `${character}正在交接给${characterSwitch.to}`
      : headphones.phase === 'puttingOn' ? `${character}正在戴上耳机`
      : headphones.phase === 'takingOff' ? `${character}正在摘下耳机`
      : cheekPinchGesture ? `${character}正在被捏脸`
      : activeIdle === null && music.active && headphones.phase === 'wearing' ? `${character}正在听歌`
      : activeIdle === null
        ? (headphones.isVisiblyWorn() ? `${character}戴着耳机坐在键盘和鼠标前` : `${character}坐在键盘和鼠标前`)
        : `${character}${idleDescription(activeIdle.kind)}`;
    canvas.setAttribute('aria-label', label);
  }

  // 出场动画只在这里结束：播完、切换角色或窗口隐藏时。
  function endEntrance(now = performance.now()): void {
    if (entranceStartedAt === null) return;
    if (!peerMode) sendAnim('entrance', false);
    entranceStartedAt = null;
    lastActivityAt = now;
    updateSceneLabel();
  }

  function updateCharacterSwitch(now: number): void {
    if (!characterSwitch && selectedCharacter === character) return;

    if (characterSwitch && now - characterSwitch.startedAt >= characterSwitchMs) {
      character = characterSwitch.to;
      syncActiveMember(legacyCharacterToRef(character).memberId);
      characterSwitch = null;
      updateSceneLabel();
      status.textContent = `已选择${character}`;
    }
    // 快速切回时先完成当前交接，再按最后一次选择继续。
    if (!characterSwitch && selectedCharacter !== character && !currentDeskIdleAt(now)
      && !isFishingVisible(fishingMotionAt(now))) {
      const targetMemberId = legacyCharacterToRef(selectedCharacter).memberId;
      const handoffPlan = actionRegistry.planHandoff(runtimeHost.memberId, targetMemberId);
      if (!handoffPlan.animate) {
        headphones.resetToOff(true);
        character = selectedCharacter;
        syncActiveMember(targetMemberId);
        updateSceneLabel();
        status.textContent = `已选择${character}`;
        return;
      }
      // The current selection is authoritative even if it changed during take-off.
      if (headphones.pending?.kind === 'characterSwitch') return;
      if (headphones.requestTakeOffFor({ kind: 'characterSwitch' }, now)) {
        updateSceneLabel();
        scheduleMotion();
        return;
      }
      characterSwitch = { to: selectedCharacter, startedAt: now };
      updateSceneLabel();
      status.textContent = `正在切换到${selectedCharacter}`;
    }
  }

  function isHeadphonePutOnBlocked(replaceIdle = false): boolean {
    return (
      (!peerMode && isHidden())
      || exitStartedAt !== null
      || pendingExit
      || entranceStartedAt !== null
      || activeVectorRuntime !== null
      || characterSwitch !== null
      || selectedCharacter !== character
      || restReminder !== null
      || pendingSleep
      || (activeIdle !== null && !replaceIdle)
      || idleExit !== null
      || headRubGesture !== null
      || cheekPinchGesture !== null
      || cheekPinch.amount > 0
    );
  }

  function isInteractionBlocked(): boolean {
    return interactionMode() !== 'normal' || headphones.isTransitioning() || pendingExit;
  }

  function beginExitAnimation(now: number): void {
    pendingExit = false;
    exitStartedAt = now;
    sendAnim('exit', true);
    windowVisible = true;
    syncPassThroughHover();
    updateSceneLabel();
    scheduleMotion();
  }

  function requestStartIdle(kind: IdleKind, now: number, manual = false, aiRequest?: ShortIdleKind): boolean {
    if (actionRequiresHeadphonesOff(kind)
      && headphones.requestTakeOffFor({ kind: 'idle', idleKind: kind, manual }, now)) {
      stopHeadRub();
      stopCheekPinch(true);
      clearInput(true, true);
      updateSceneLabel();
      scheduleMotion();
      return false;
    }
    // AI 唤醒直接替换睡眠，不经过 beginIdleExit。先清掉中继独立保存的待机状态。
    if (aiRequest && activeIdle?.kind === 'sleep') sendIdle(null);
    startIdle(kind, now, manual, { aiRequest });
    return true;
  }

  function applyAccessoryPreferences(prefs: PetPreferences): void {
    accessoryStates = { ...(prefs.accessories ?? {}) };
    // 对方窗口不播放本机耳机偏好（见 initFromPreference）；帽子由对端 state 的 hat 字段驱动。
    if (peerMode) return;
    const nextHat = resolveHatPreference(prefs, accessoryStates);
    const hatChanged = nextHat !== hat;
    if (hatChanged) hat = nextHat;
    const { enabled, color, model } = headphonePreference(accessoryStates, prefs.headphones);
    const colorChanged = headphones.configuredColor !== color;
    const modelChanged = headphones.configuredModel !== model;
    headphones.configuredModel = model;
    headphones.configuredColor = color;
    if (enabled !== headphones.desired || (enabled && modelChanged)) {
      setHeadphonesEnabled(enabled);
    } else if (colorChanged || activeVectorRuntime || hatChanged) {
      // 换色也要让对端窗口跟着换：updateSceneLabel 里会顺带把耳机状态广播出去。
      updateSceneLabel();
      render();
    }
  }

  function setHeadphonesEnabled(enabled: boolean): void {
    const now = performance.now();
    // 独占动作结束后统一应用最新偏好，避免摘戴耳机抢占动画。
    if (activeVectorRuntime || interactionMode() === 'locked') {
      headphones.desired = enabled;
      headphones.pausedForBlocker = enabled;
      return;
    }
    if (exitStartedAt !== null || pendingExit) {
      headphones.desired = enabled;
      return;
    }
    if (activeIdle && !restReminder && !actionRequiresHeadphonesOff(activeIdle.kind)) {
      // 玩手机时已超过长待机阈值，换耳机后重新计时，避免立即轮换到钓鱼。
      if (activeIdle.kind === 'phone') lastActivityAt = now;
      activeIdle = null;
      idleExit = null;
    }
    const blockedNow = isHeadphonePutOnBlocked();
    if (!blockedNow) {
      stopHeadRub();
      stopCheekPinch(true);
      resetInput(true, true);
    }
    headphones.setDesired(enabled, now, blockedNow);
    updateSceneLabel();
    render();
    scheduleMotion();
  }

  function advanceHeadphones(now: number): void {
    if (activeVectorRuntime) return;
    const { readyAction, changed } = headphones.advance(now);
    if (changed) updateSceneLabel();
    if (readyAction?.kind === 'exit') {
      // 主窗戴耳机退场：摘完耳机才开始退场动画；对方窗口同理，只是不广播 anim。
      if (peerMode) startPeerExit(now);
      else beginExitAnimation(now);
      return;
    }
    // Character switches and rest reminders use the latest state in drawFrame.
    if (readyAction?.kind !== 'idle' || (!peerMode && isHidden()) || exitStartedAt !== null || pendingExit
      || characterSwitch || selectedCharacter !== character || restReminder) return;
    // 对方窗口：远端动作排队等摘完耳机时，pending 里带着原帧的时长/进度。
    if (readyAction.manual) {
      stopCheekPinch(true);
      // resetInput would synchronously render again before startIdle establishes the blocker.
      clearInput(true, true);
      idleExit = null;
      lastActivityAt = now;
    }
    startIdle(readyAction.idleKind, now, readyAction.manual, { elapsed: readyAction.elapsed });
    // 自动待机（没带 ms）在对端链路上是 null，不能拿它当「0 毫秒」立刻收尾。
    if (typeof readyAction.ms === 'number' && readyAction.ms > 0 && activeIdle) {
      activeIdle.until = now + readyAction.ms;
    }
    scheduleIdleTick(now);
    scheduleMotion();
  }

  function updateIdleScene(): void {
    window.clearTimeout(idleTimer);
    idleTimer = undefined;
    idleTimerAt = Infinity;
    // 对方窗口同样不看 document.hidden，理由见 scheduleIdleTick 里的实测说明。
    if ((!peerMode && isHidden()) || entranceStartedAt !== null || exitStartedAt !== null || pendingExit) return;

    const now = performance.now();
    if (activeVectorRuntime) {
      render();
      scheduleIdleTick(performance.now());
      return;
    }
    if (headphones.isTransitioning() && !activeIdle) {
      scheduleMotion();
      return;
    }
    if (activeIdle === null) {
      if (peerMode) {
        render();
        return;
      }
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
        if (actionRegistry.hasIdleActions()) requestStartIdle(pickLongIdle(now), now, false);
      } else if (now >= nextShortIdleAt()) {
        shortIdleAttemptedForAt = lastActivityAt;
        shortIdleDelayMs = randomShortIdleDelay();
        if (actionRegistry.hasRandomActions() && Math.random() < shortIdleTriggerChance) {
          const picked = actionRegistry.pickWeightedRandomAction(Math.random, (entry) =>
            isShortIdle(entry.action.id) && !(music.active && entry.action.id === 'whistle'));
          if (picked && isShortIdle(picked.action.id)) {
            requestStartIdle(picked.action.id, now, false);
          } else {
            scheduleIdleTick(now);
            return;
          }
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

  function interactionMode(): InteractionMode {
    if (activeVectorRuntime) return activeVectorRuntime.controller.isTimelineLocked ? 'locked' : 'normal';
    return activeIdle?.mode ?? (idleExit?.kind === 'desk' ? idleExit.mode : 'normal');
  }

  function stopAiAction(): void {
    if (!activeIdle?.aiRequest) return;
    const now = performance.now();
    beginIdleExit(now);
    idleExit = null;
    scheduleIdleTick(now);
    if (!isHidden()) render();
    scheduleMotion();
  }

  // Track the requested slot separately from the actual idle. An approval can
  // interrupt an automatic fallback, but never the same action chosen manually.
  function playAiAction(event: Event): void {
    const requested: unknown = (event as CustomEvent).detail;
    if (typeof requested !== 'string' || activeVectorRuntime) return;
    const slot = isAiAction(requested) ? requested : undefined;
    const team = slot !== undefined && isTeamAction(slot);
    if (team !== (event.type === 'pet-ai-team-action')) return;
    const kind = slot ? resolveAiAction(slot) : requested;
    if (!kind || !isShortIdle(kind)) return;
    const now = performance.now();
    const current = activeIdle?.aiRequest;
    const wakeIdle = activeIdle?.mode === 'normal' && !isShortIdle(activeIdle.kind);
    const playingTeam = current !== undefined && isTeamAction(current);
    const replaceIdle = wakeIdle || current !== undefined;
    if (reducedMotion.matches || lowPowerMode || !inputEnabled || isHeadphonePutOnBlocked(replaceIdle)
      || isInteractionBlocked() || music.active || pendingKeyTap || headRub.amount
      || inputs.size || typingReady || mouseSwing || hasHeldMouseButton()
      || (headphones.isVisiblyWorn() && actionRequiresHeadphonesOff(kind))) return;
    if (team) {
      if (!current && now - lastActivityAt < 2000) return;
      if (current === 'teamHighFive' || (current && !playingTeam && current !== 'aiThink' && current !== 'aiType')) return;
    } else if (playingTeam) {
      // Check the result's binding below before replacing the current pair.
      if (event.type !== 'pet-ai-result') return;
    } else if (current) {
      if (current === requested || slot === 'aiThink') return;
      if (slot === 'aiType' && isAiAction(current) && current !== 'aiThink') return;
    }
    if (!isAiAction(kind)) {
      const binding = actionRegistry.findMenuAction(kind);
      if (!binding || requiresCompletion(binding.action)) return;
    }
    if (!requestStartIdle(kind, now, false, slot ?? kind)) return;
    // Only an accepted paired action suppresses the normal single response.
    if (team) event.preventDefault();
    if (wakeIdle) lastActivityAt = now;
    scheduleIdleTick(now);
    render();
    scheduleMotion();
  }

  if (petWindow && !peerMode) {
    canvas.addEventListener('pet-ai-action', playAiAction);
    canvas.addEventListener('pet-ai-result', playAiAction);
    canvas.addEventListener('pet-ai-team-action', playAiAction);
    canvas.addEventListener('pet-ai-stop', () => {
      if (activeIdle?.aiRequest && !isTeamAction(activeIdle.aiRequest)) stopAiAction();
    });
    canvas.addEventListener('pet-ai-team-stop', () => {
      if (activeIdle?.aiRequest && isTeamAction(activeIdle.aiRequest)) stopAiAction();
    });
    reducedMotion.addEventListener('change', () => {
      if (reducedMotion.matches) stopAiAction();
    });
  }

  function triggerInteraction(kind: string): void {
    if (exitStartedAt !== null || pendingExit || isHidden() || characterSwitch
      || vectorPointerGesture || vectorHandoff || queuedVectorMember) return;
    const binding = actionRegistry.findMenuAction(kind);
    if (!binding) return;
    if (interactionMode() === 'locked') {
      if (activeVectorRuntime || selectedCharacter === character) queuedInteraction = kind;
      return;
    }
    const now = performance.now();
    endEntrance(now);
    finishRestReminder(now);
    lastActivityAt = now;
    if (activeVectorRuntime) {
      vectorIdle = undefined;
      startVectorAction(binding.action, now, 'menu');
      return;
    }
    if (!isShortIdle(kind)) return;
    stopHeadRub();
    stopCheekPinch(true);
    clearInput(true, true);
    if (!actionRequiresHeadphonesOff(kind)) headphones.cancelPendingIdle(now);
    activeIdle = null;
    idleExit = null;
    if (requestStartIdle(kind, now, true)) {
      scheduleIdleTick(now);
    }
    render();
    scheduleMotion();
  }

  if (petWindow && !peerMode) watchTeam(canvas);

  /** 菜单里的互动：短动作走 triggerInteraction，摸鱼/手机/趴睡是手动长动作。 */
  function triggerMenuInteraction(requested: string): void {
    if (requested === 'fishing' || requested === 'phone' || requested === 'sleep') {
      if (exitStartedAt !== null || pendingExit || isHidden() || characterSwitch) return;
      const now = performance.now();
      endEntrance(now);
      finishRestReminder(now);
      stopHeadRub();
      stopCheekPinch(true);
      clearInput(true, true);
      // 摸鱼/手机/趴睡需要先摘耳机（上游 HeadphoneController）：过渡期间不立即起动作，
      // 等摘完耳机后 advanceHeadphones 会按排队的手动动作继续。
      if (!actionRequiresHeadphonesOff(requested)) headphones.cancelPendingIdle(now);
      activeIdle = null;
      idleExit = null;
      lastActivityAt = now;
      if (requestStartIdle(requested, now, true)) scheduleIdleTick(now);
      render();
      scheduleMotion();
      return;
    }
    if (isShortIdle(requested) && actionRegistry.findMenuAction(requested)) {
      triggerInteraction(requested);
      return;
    }
    // 菜单里点的动作当前角色没有（比如刚换过角色、旧菜单还没刷新）：退回到一个
    // 当前角色能演的随机短动作，别让点击悄无声息。
    const picked = actionRegistry.pickWeightedRandomAction(Math.random, (entry) => isShortIdle(entry.action.id));
    if (picked && isShortIdle(picked.action.id)) triggerInteraction(picked.action.id);
  }

  function recordActivity(): void {
    if (!inputEnabled && !peerMode) return;
    if (activeVectorRuntime && !activeVectorRuntime.controller.isTimelineLocked) {
      vectorIdle = undefined;
      if (activeVectorRuntime.controller.activeTimelineActionId && !vectorPointerGesture) {
        activeVectorRuntime.controller.stopTimeline();
        syncVectorAction();
        scheduleMotion();
      }
    }
    wakeFromIdle();
  }

  /// 按键时用：待机的渐进退场期间爪子还被占着（pawFree 压着），
  /// 左手键会只转头不抬手 —— 实测 F6-F8 就是这样。直接收掉，让爪子马上可用。
  function forceWake(): void {
    const now = performance.now();
    lastActivityAt = now;
    // 锁定动作（不可打断的随机动作 / 时间线动作）期间按键不打断。
    if (activeIdle?.mode === 'locked') return;
    pendingSleep = false;
    if (activeIdle !== null) {
      if (!peerMode) {
        if (activeIdle.mode !== 'manual' && activeIdle.kind === 'sleep') sendIdle(null);
        else sendAnim(activeIdle.kind, false);
      }
      activeIdle = null;
    }
    idleExit = null;
    fishingFrameVisible = false;
    updateSceneLabel();
    scheduleIdleTick(now);
  }

  function wakeFromIdle(reason: 'input' | 'handoff' | 'cancel' = 'input'): void {
    const now = performance.now();
    lastActivityAt = now;
    if (reason === 'input' && headphones.cancelAutoPending(now)) {
      updateSceneLabel();
      scheduleMotion();
    }
    if (reason === 'input' && interactionMode() !== 'normal') return;
    if (reason !== 'input') {
      queuedInteraction = null;
      queuedVectorMember = null;
    }
    if (reason === 'handoff' && interactionMode() === 'locked') return;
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

  function selectCharacter(next: Character): void {
    if (selectedCharacter === next) return;
    endEntrance();
    finishRestReminder(performance.now());
    wakeFromIdle('handoff');
    if (stopHeadRub()) scheduleMotion();
    if (stopCheekPinch(true)) scheduleMotion();
    finishKeyTap(false);
    canvas.classList.remove('head-rub-hover');
    selectedCharacter = next;
    clearKeyProjections();
    clearMouseClickEffects();
    render();
    if (characterSwitch || headphones.isTransitioning()) scheduleMotion();
  }

  function resizeCanvas(): void {
    // Resolve pending moves in the coordinate system in which they arrived.
    for (const gesture of [headRubGesture, cheekPinchGesture]) {
      if (!gesture) continue;
      updateGestureOffset(gesture);
      gesture.sample = undefined;
    }
    const box = canvas.getBoundingClientRect();
    mouseScaleX = scene.width / Math.max(1, canvas.clientWidth) * 0.18;
    mouseScaleY = scene.height / Math.max(1, stage.clientHeight) * 0.18;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(box.width * scale));
    const height = Math.max(1, Math.round(box.height * scale));
    sceneToCanvas.a = width / scene.width;
    sceneToCanvas.d = height / (scene.height + sceneTop);
    sceneToCanvas.f = sceneTop * sceneToCanvas.d;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    if (frameBuffer) {
      if (frameBuffer.width !== width) frameBuffer.width = width;
      if (frameBuffer.height !== height) frameBuffer.height = height;
      // Assigning canvas width or height resets the display context state.
      displayContext.globalCompositeOperation = 'copy';
    }
    lastHoverCheckAt = -Infinity;
    render();
  }

  function needsPaw(motion: KeyMotion): boolean {
    return motion.holds > 0 || motion.completingTap || motion.progress > keyReleaseForMouse;
  }

  function mouseTarget(active: boolean, typing: boolean, seconds: number, immediate: boolean): HandTarget | null {
    if (!active && left.target !== 'mouse') {
      mouseSwing = 0;
      return null;
    }
    // 只在切入握鼠的首帧衔接当前抬爪高度，避免过渡弧的下压量反过来拖慢进度。
    if (active && left.target !== 'mouse') mouseSwing = left.pose?.swing ?? 0;
    const duration = !active && typing ? keyPressSeconds : mouseReachSeconds;
    const step = immediate ? 1 : seconds / duration;
    mouseSwing = active ? Math.min(1, mouseSwing + step) : Math.max(0, mouseSwing - step);
    if (!mouseSwing) return null;

    const buttons = workstation.mouseButtons;
    return {
      id: 'mouse',
      pose: {
        aim: mouseGripPoint(mouse, workstation.devicesFacePet, buttons),
        swing: mouseSwing,
        pressDepth: Math.max(buttons.left, buttons.right, buttons.middle) * 0.25,
        mouseGrip: 1,
      },
    };
  }

  function keyTarget(side: Hand, motion: KeyMotion | null): HandTarget | null {
    const { devicesFacePet, keyboardLayout } = workstation;
    // 空闲爪保持稳定悬停，不再随另一只手的按键深度上下抖动；握鼠标时右爪随身体前倾搭在键盘后沿。
    const brace = side === 'right' && left.pose ? (left.pose.mouseGrip ?? 0) * left.pose.swing : 0;
    const hover = Math.max(0.78 * typingReady, 0.70 * brace);
    if (!motion) {
      if (!hover) return null;
      return { id: 'hover', pose: { aim: typingHover(side, typingOffset.x, brace), swing: hover, pressDepth: 0 } };
    }
    const depth = pressDepthAt(motion.progress);
    let aim: { x: number; y: number } = keyPoint(motion.key, depth, devicesFacePet, keyboardLayout);
    const swing = Math.min(1, motion.progress / contactProgress);
    // 抬爪时尽早给另一爪让位，落爪时提前对准键帽，避免连敲 G、H 时挤在一起。
    const travel = motion.holds > 0 || motion.completingTap ? hover : typingReady;
    if (swing < travel) {
      const home = typingHover(side, typingOffset.x, brace);
      const back = smoothStep(1 - swing / travel);
      aim = { x: mix(aim.x, home.x, back), y: mix(aim.y, home.y, back) };
    }
    return { id: motion.key, pose: { aim, swing: Math.max(swing, hover), pressDepth: depth } };
  }

  function updateTypingPose(
    leftKey: KeyMotion | null, rightKey: KeyMotion | null, mouseActive: boolean, seconds: number, immediate: boolean,
  ): boolean {
    const { devicesFacePet, keyboardLayout } = workstation;
    let homeShift = 0;
    if (!mouseActive && !headRubGesture && !cheekPinchGesture) {
      const now = performance.now();
      const activeZone: 'main' | 'side' | null =
        (rightKey && !isMainTypingKey(rightKey.key)) || (leftKey && !isMainTypingKey(leftKey.key)) ? 'side'
        : leftKey || rightKey ? 'main'
        : typingZoneUntil > now ? typingZone : null;
      // 主打字区与副键区（方向键/编辑区/小键盘）各固定一个坐姿中心，同区内单手或双手连续打字不再左右来回挪动。
      if (activeZone === 'main') {
        homeShift = typingShiftFor(keyboardLayout, devicesFacePet);
      } else if (activeZone === 'side') {
        homeShift = devicesFacePet ? -sideZoneShift : sideZoneShift;
      }
    }
    const goalX = homeShift * Math.min(1, typingReady * 2);
    const goalY = typingReady * 4.5;
    const gazePoint = gazeKey && keyPoint(gazeKey, 0, devicesFacePet, keyboardLayout);
    const lookX = gazePoint ? Math.max(-2, Math.min(20, (gazePoint.x - 170) / 15)) : 0;
    const gazeBlend = immediate ? 1 : 1 - Math.exp(-12 * seconds);
    typingGaze.x = approach(typingGaze.x, lookX, gazeBlend, 0.04);
    typingGaze.y = 2 * typingReady;
    const typingBlend = immediate ? 1 : 1 - Math.exp(-(motions.size ? 16 : 8) * seconds);
    typingOffset.x = approach(typingOffset.x, goalX, typingBlend, 0.05);
    typingOffset.y = approach(typingOffset.y, goalY, typingBlend, 0.05);
    return typingOffset.x !== goalX || typingOffset.y !== goalY || typingGaze.x !== lookX;
  }

  function updatePaws(seconds: number, immediate: boolean): boolean {
    const mouseHeld = hasHeldMouseButton();
    const mouseActive = mouseHeld || mouseIdleTimer !== undefined;
    for (const button of mouseButtonOrder) workstation.mouseButtons[button] = mouseButtons[button].progress;

    let leftKey: KeyMotion | null = null;
    let rightKey: KeyMotion | null = null;
    let activeKey: KeyPlacement | undefined;
    depths.clear();
    for (const [key, motion] of motions) {
      // 左右以画面为准。正在握/动鼠标时左爪留在鼠标上，由右爪接管按键，避免鼠标凭空移动或无法同时操作。
      if (mouseActive || keyPosition(key, workstation.devicesFacePet).hand === 'right') {
        rightKey = motion;
      } else if (needsPaw(motion) || left.target === key) {
        leftKey = motion;
      }
      if (motion.holds > 0 || motion.completingTap) activeKey = key;
      const depth = pressDepthAt(motion.progress);
      if (depth > 0) depths.set(key, depth);
    }
    // 松键回弹时保持原朝向，避免在连续敲键之间闪回左侧。
    if (activeKey || motions.size === 0) gazeKey = activeKey;

    const now = performance.now();
    const readyGoal = activeKey || (!mouseActive && hoverHoldUntil > now) ? 1 : 0;
    const rate = readyGoal ? hoverRate.raise : hoverRate.release;
    typingReady = approach(typingReady, readyGoal, immediate ? 1 : 1 - Math.exp(-rate * seconds), 0.008);

    // 先更新身体侧移再算两爪目标，消除空闲爪悬停坐标落后一帧产生的微抖。
    const bodyMoving = updateTypingPose(leftKey, rightKey, mouseActive, seconds, immediate);
    let grip: HandTarget | null = null;
    if (leftKey) mouseSwing = 0;
    else grip = mouseTarget(mouseActive, !!rightKey, seconds, immediate);
    const mouseMoving = grip !== null && mouseSwing !== (mouseActive ? 1 : 0);
    // 右爪的支撑高度取决于本帧左爪的握鼠进度，先更新左爪。
    const leftMoving = updateHand(left, grip ?? keyTarget('left', leftKey), seconds);
    const rightMoving = updateHand(right, keyTarget('right', rightKey), seconds);
    return leftMoving || rightMoving || mouseMoving || bodyMoving || typingReady !== readyGoal;
  }

  function updateScene(seconds: number, immediate = false): boolean {
    const pawsMoving = updatePaws(seconds, immediate);
    updateGestureOffset(headRubGesture);
    updateGestureOffset(cheekPinchGesture);
    const now = performance.now();
    // 对端的手和本机的手共用同一套缓动；远端手势只在“对方动了我的宠物”时生效。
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
    if (!peerMode) {
      sendTouch('self', 'rub', headRubGesture?.offset.x ?? 0, headRubGesture?.offset.y ?? 0, headRubGesture !== null);
      sendTouch('self', 'pinch', cheekPinchGesture?.offset.x ?? 0, cheekPinchGesture?.offset.y ?? 0, cheekPinchGesture !== null);
    } else if (peerId) {
      sendTouch('peer', 'rub', headRubGesture?.offset.x ?? 0, headRubGesture?.offset.y ?? 0, headRubGesture !== null, peerId);
      sendTouch('peer', 'pinch', cheekPinchGesture?.offset.x ?? 0, cheekPinchGesture?.offset.y ?? 0, cheekPinchGesture !== null, peerId);
    }
    render();
    return pawsMoving || headMoving || pinchMoving;
  }

  function updateKeyMotions(seconds: number): boolean {
    let keysMoving = false;
    // 单敲留出抬腕的时间，多键同按时沿用较短的落键时长，让两爪能同时按实。
    const pressSeconds = inputs.size > 1 ? chordPressSeconds : keyPressSeconds;
    const releaseSeconds = motions.size > 1 ? keyPressSeconds : keyReleaseSeconds;
    for (const [key, motion] of motions) {
      const held = motion.holds > 0 ? 1 : 0;
      // 即使在首帧前松手，短敲也会先碰一次键帽，再开始回弹。
      if (motion.lifting) {
        // 重敲同一个键时先离开键面，再落下第二拍。
        motion.progress = Math.max(repeatLiftProgress, motion.progress - seconds / repeatLiftSeconds);
        motion.lifting = motion.progress > repeatLiftProgress;
      } else if (motion.completingTap || held) {
        // 轻点已经松开时，让剩下的落爪动作加快，在下一键前完成这一拍。
        const speed = held ? 1 : 1 + 4 * motion.progress;
        motion.progress = Math.min(1, motion.progress + speed * seconds / pressSeconds);
        if (motion.progress === 1) motion.completingTap = false;
      } else {
        motion.progress = Math.max(0, motion.progress - seconds / releaseSeconds);
      }
      if (motion.progress === 0 && !motion.completingTap && !held) motions.delete(key);
      keysMoving ||= motion.completingTap || motion.progress !== held;
    }
    return keysMoving;
  }

  function animate(time: number): void {
    frameId = null;
    if (isHidden() && exitStartedAt === null && !pendingExit) {
      previousTime = 0;
      return;
    }
    if (paceMotion && !cadence.due(time, lowPowerMode)) {
      scheduleMotion();
      return;
    }
    const seconds = previousTime === 0 ? 1 / 60 : Math.min((time - previousTime) / 1_000, 0.05);
    previousTime = time;
    const keysMoving = updateKeyMotions(seconds);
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
      && time - activeIdle.startedAt < idleEnterDuration(activeIdle.kind, character);
    const interacting = keysMoving || mouseButtonsMoving || handsMoving || glidingMouse || sweat !== null
      || canvasProjections.length > 0 || mouseClickEffects.length > 0
      || Boolean(activeVectorRuntime?.controller.isAnimating);
    // Once exit has taken over, an interrupted switch or idle action must
    // not keep the animation loop running after the last exit frame.
    const exitElapsed = exitStartedAt !== null ? performance.now() - exitStartedAt : 0;
    if (exitStartedAt !== null && exitElapsed >= exitDuration && !exitConfirmed) {
      exitConfirmed = true;
      void tauri?.core.invoke('confirm_pet_exit').catch(console.error);
    }
    const moving = exitStartedAt !== null
      ? exitElapsed < exitDuration
      : pendingExit
        || (!isHidden() && (interacting || idleExit || idleEntering || pendingSleep || characterSwitch
          || vectorHandoff || entranceStartedAt !== null || headphones.isTransitioning()));
    if (moving) {
      // Only sleep on a known static pose. Any input can preempt this wait.
      const wait = holdUntil && holdUntil - performance.now();
      if (wait > 0 && frameId === null && !interacting) {
        previousTime = 0;
        heldFrameTimer = window.setTimeout(() => {
          heldFrameTimer = undefined;
          scheduleMotion();
        }, Math.ceil(wait));
      } else {
        scheduleMotion();
      }
    } else {
      previousTime = 0;
      if (exitStartedAt === null && !pendingExit && !isHidden()) {
        scheduleMusicFrame();
        scheduleTypingIdle();
        if (!activeIdle && !idleExit && !pendingSleep && !headphones.isTransitioning()) {
          scheduleIdleTick(performance.now());
        }
      }
    }
  }

  function cancelMotion(): void {
    window.clearTimeout(heldFrameTimer);
    heldFrameTimer = undefined;
    if (frameId !== null) cancelAnimationFrame(frameId);
    frameId = null;
    previousTime = 0;
  }

  function finishMotion(): void {
    cancelMotion();
    updateScene(0, true);
    const idleEntering = !isHidden() && activeIdle !== null
      && performance.now() - activeIdle.startedAt < idleEnterDuration(activeIdle.kind, character);
    if ((!isHidden() && (canvasProjections.length || mouseClickEffects.length || idleExit || idleEntering
      || pendingSleep || characterSwitch || vectorHandoff || entranceStartedAt !== null
      || headphones.isTransitioning() || activeVectorRuntime?.controller.isAnimating))
      || exitStartedAt !== null || pendingExit) {
      scheduleMotion();
    }
  }

  function scheduleMotion(): void {
    if (isHidden() && exitStartedAt === null && !pendingExit) return;
    if (heldFrameTimer !== undefined) cancelMotion();
    if (frameId === null) {
      if (previousTime === 0) cadence.reset();
      frameId = requestAnimationFrame(animate);
    }
  }

  function updateInput(motion: KeyMotion): void {
    status.textContent = `${character}${motion.holds > 0 ? '按下' : '松开'} ${motion.key.label} 键`;
    scheduleMotion();
  }

  function clearTypingIdle(): void {
    window.clearTimeout(typingIdleTimer);
    typingIdleTimer = undefined;
    typingZone = null;
    typingZoneUntil = -Infinity;
    hoverHoldUntil = -Infinity;
  }

  function nextTypingIdleAt(now: number): number {
    let next = Infinity;
    for (const deadline of [typingZoneUntil, hoverHoldUntil]) {
      if (deadline > now && deadline < next) next = deadline;
    }
    return next;
  }

  function noteHandKey(key: KeyPlacement): void {
    const now = performance.now();
    const mouseBusy = mouseIdleTimer !== undefined || hasHeldMouseButton();
    if (!mouseBusy) {
      hoverHoldUntil = now + hoverHoldMs;
      typingZone = isMainTypingKey(key) ? 'main' : 'side';
      typingZoneUntil = now + typingIdleDelayMs;
    } else {
      hoverHoldUntil = -Infinity;
      typingZone = null;
      typingZoneUntil = -Infinity;
    }
    if (typingIdleTimer !== undefined) {
      window.clearTimeout(typingIdleTimer);
      typingIdleTimer = undefined;
    }
  }

  // Active frames already check the typing pose. Only wake a sleeping loop.
  function scheduleTypingIdle(): void {
    if (typingIdleTimer !== undefined) return;
    const now = performance.now();
    const next = nextTypingIdleAt(now);
    if (!Number.isFinite(next)) return;
    typingIdleTimer = window.setTimeout(() => {
      typingIdleTimer = undefined;
      scheduleMotion();
    }, Math.max(0, Math.ceil(next - now)));
  }

  function recordKeyPress(): void {
    const now = performance.now();
    if (now - lastKeyPressAt > rapidKeyGapMs) typingStartedAt = now;
    lastKeyPressAt = now;
    if (now - typingStartedAt <= sweatDelayMs) return;

    if (sweat) sweat.lastPressAt = now;
    else sweat = { startedAt: now, lastPressAt: now };
  }

  function hold(source: string, key: KeyPlacement, fromKeyboard = false): void {
    if (inputs.has(source)) return;
    cadence.input();
    if (fromKeyboard) {
      forceWake();
      recordKeyPress();
    }
    const motion = motions.get(key) ?? { key, holds: 0, progress: 0, completingTap: false, lifting: false };
    inputs.set(source, motion);
    if (motion.holds++ > 0) {
      if (fromKeyboard) scheduleMotion();
      return;
    }
    // 鼠标已经停下后再敲键，及时收回鼠标爪恢复双手打字；若正在同步晃动鼠标则保留握鼠。
    if (mouseIdleTimer !== undefined && !hasHeldMouseButton() && performance.now() - lastMouseMoveAt > activeMouseGraceMs) {
      resetPointer();
    }
    motion.lifting = motion.progress > repeatLiftProgress;
    motion.completingTap = true;
    noteHandKey(key);
    motions.delete(key);
    motions.set(key, motion);
    if (projectionEnabled && !fishingFrameVisible && !characterSwitch && entranceStartedAt === null) {
      if (frameBuffer && nativeFrameEnabled) {
        addCanvasKeyProjection(canvasProjections, key, runtimeHost.deviceTheme, workstation.devicesFacePet, workstation.keyboardLayout);
      } else {
        showKeyProjection(projectionLayer, key, runtimeHost.deviceTheme, workstation.devicesFacePet, workstation.keyboardLayout);
      }
    }
    updateInput(motion);
  }

  function release(source: string): void {
    const motion = inputs.get(source);
    if (!motion) return;
    inputs.delete(source);
    if (--motion.holds === 0) {
      noteHandKey(motion.key);
      updateInput(motion);
    }
  }

  function preserveBrowserShortcut(event: KeyboardEvent): boolean {
    return event.code === 'Tab' || event.code === 'Escape' || event.metaKey || event.ctrlKey || event.altKey;
  }

  if (!peerMode) {
  window.addEventListener('keydown', (event) => {
    if (!inputEnabled || exitStartedAt !== null || pendingExit) return;
    recordActivity();
    if (isInteractionBlocked()) return;
    if (event.target instanceof Element && header.contains(event.target)
      && (event.code === 'Space' || event.code === 'Enter' || event.code.startsWith('Arrow'))) return;
    const key = keyForCode(event.code, workstation.keyboardLayout);
    if (!key) return;
    if (!preserveBrowserShortcut(event)) event.preventDefault();
    if (!event.repeat) hold(`key:${event.code}`, key, true);
  });

  window.addEventListener('keyup', (event) => {
    if (!inputEnabled || exitStartedAt !== null) return;
    recordActivity();
    const source = `key:${event.code}`;
    if (!inputs.has(source)) return;
    if (!preserveBrowserShortcut(event)) event.preventDefault();
    release(source);
  });
  }

  function resetPointer(): void {
    pointer = null;
    window.clearTimeout(mouseIdleTimer);
    mouseIdleTimer = undefined;
  }

  function checkMouseIdle(): void {
    const remaining = mouseIdleAt - performance.now();
    if (remaining > 0) {
      mouseIdleTimer = window.setTimeout(checkMouseIdle, Math.ceil(remaining));
      return;
    }
    mouseIdleTimer = undefined;
    scheduleMotion();
  }

  function refreshMouseIdleTimer(): void {
    mouseIdleAt = performance.now() + mouseIdleDelayMs;
    if (mouseIdleTimer === undefined) mouseIdleTimer = window.setTimeout(checkMouseIdle, mouseIdleDelayMs);
  }

  // 滚轮：手放到鼠标上握着，鼠标本身不位移。
  // 不借 moveMouse —— 零位移不伸手，本机和对端会不一致。
  function scrollWheel(): void {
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
        cadence.input();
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
    lastMouseMoveAt = performance.now();
    const wasIdle = mouseIdleTimer === undefined;
    const previousX = mouse.x;
    const previousY = mouse.y;
    if (wasIdle) clearTypingIdle();
    // 换算桌面上的相对位移，在键盘左侧给鼠标留一小块活动范围；键鼠反向时轨迹同步旋转 180°。
    const home = mouseHomeFor(workstation.keyboardLayout);
    const direction = workstation.devicesFacePet ? -1 : 1;
    const dx = direction * deltaX * mouseScaleX;
    const dy = direction * deltaY * mouseScaleY;
    if (peerMode) {
      // 对方窗口：把这一步加到目标上，实际位置由 animate 在一条 op 的时长内匀速走过去。
      mouseGoal.x = Math.max(home.x - 10, Math.min(home.x + 10, mouseGoal.x + dx));
      mouseGoal.y = Math.max(home.y - 12, Math.min(home.y + 12, mouseGoal.y + dy));
      mouseFrom.x = mouse.x;
      mouseFrom.y = mouse.y;
      mouseGlideProgress = 0;
      mouseGliding = 1;
    } else {
      mouse.x = Math.max(home.x - 10, Math.min(home.x + 10, mouse.x + dx));
      mouse.y = Math.max(home.y - 12, Math.min(home.y + 12, mouse.y + dy));
    }
    refreshMouseIdleTimer();
    if (wasIdle || mouseGliding || mouse.x !== previousX || mouse.y !== previousY) scheduleMotion();
  }

  /** 对方窗口：收到一条 op 就在 op 间隔内匀速走到目标，到点即停。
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

  if (!peerMode) {
  window.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse' || !inputEnabled) return;
    const gesture = cheekPinchGesture?.pointerId === event.pointerId ? cheekPinchGesture
      : headRubGesture?.pointerId === event.pointerId ? headRubGesture : null;
    // Capture and activity have already been handled for this frame.
    // A release must still end the gesture even with a pending sample.
    if (gesture?.sample?.pending && frameId !== null && (event.buttons & 1)) {
      gesture.sample.clientX = event.clientX;
      gesture.sample.clientY = event.clientY;
      return;
    }
    recordActivity();
    if (isInteractionBlocked()) return;
    if (gesture) {
      if ((event.buttons & 1) === 0) {
        const stopped = gesture === cheekPinchGesture ? stopCheekPinch() : stopHeadRub();
        if (stopped) scheduleMotion();
        return;
      }
      if (!canvas.hasPointerCapture(event.pointerId)) canvas.setPointerCapture(event.pointerId);
      // Multiple pointer samples can arrive between two animation frames.
      // Keep the last coordinates without retaining the DOM event or its target.
      // The original stage stays fixed until resizeCanvas invalidates it.
      // A browser preview may have scrolled between animation frames.
      const sample = gesture.sample ??= {
        clientX: event.clientX, clientY: event.clientY, bounds: stage.getBoundingClientRect(), pending: true,
      };
      if (!sample.pending && !petWindow) sample.bounds = stage.getBoundingClientRect();
      sample.clientX = event.clientX;
      sample.clientY = event.clientY;
      sample.pending = true;
      // A settled pose can receive identical points, including at the drag limit.
      if (frameId === null && !updateGestureOffset(gesture)) return;
      scheduleMotion();
      return;
    }
    if (pendingKeyTap?.pointerId === event.pointerId) {
      if ((event.buttons & 1) === 0) {
        finishKeyTap(false);
      } else if (movedPastTap(event, pendingKeyTap.start)) {
        finishKeyTap(false);
        startPetDragging();
      }
      return;
    }
    if (vectorPointerGesture?.pointerId === event.pointerId && activeVectorRuntime) {
      const current = vectorPointerGesture;
      if ((event.buttons & 1) === 0) {
        finishVectorGesture(true);
        return;
      }
      if (!current.active && movedPastTap(event, current.clientStart)) {
        window.clearTimeout(current.holdTimer);
        const drag = actionRegistry.matchPointerGesture(current.area, 'drag');
        if (!drag) {
          finishVectorGesture(true);
          startPetDragging();
          return;
        }
        beginVectorGesture(current, drag);
      }
      const pt = scenePoint(event);
      const scale = activeVectorRuntime.modelScale(runtimeHost.memberId);
      if (current.active && activeVectorRuntime.controller.updatePointer({
        dx: (pt.x - current.start.x) / scale,
        dy: (pt.y - current.start.y) / scale,
      })) scheduleMotion();
      return;
    }
    if (!petWindow && event.target === canvas) {
      const hovered = scenePoint(event);
      const canHover = activeVectorRuntime
        ? actionRegistry.hasAnyPointerGesture() && Boolean(findHitRegionAt(ctx, hitRegions, sceneToCanvas.transformPoint(hovered)))
        : actionRegistry.hasAnyPointerGesture() && (
            (Boolean(actionRegistry.matchPointerGesture('head', 'drag')) && isOnHead(hovered))
            || (Boolean(actionRegistry.matchPointerGesture('cheek', 'drag')) && isOnCheek(hovered))
          );
      canvas.classList.toggle('head-rub-hover', canHover);
    }
    if (nativeMouse) return;
    const next = { x: event.clientX, y: event.clientY };
    if (pointer && next.x === pointer.x && next.y === pointer.y) return;
    moveMouse(pointer ? next.x - pointer.x : 0, pointer ? next.y - pointer.y : 0);
    pointer = next;
  });

  document.documentElement.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'mouse') return;
    recordActivity();
    if (nativeMouse || !pointer) return;
    resetPointer();
    scheduleMotion();
  });
  }

  function scenePoint(
    { clientX, clientY }: Pick<PointerEvent, 'clientX' | 'clientY'>, box = stage.getBoundingClientRect(),
  ): MousePosition {
    const scale = box.width / scene.width;
    const top = box.height - scale * scene.height;
    return {
      x: (clientX - box.left) / scale,
      y: (clientY - box.top - top) / scale,
    };
  }

  function updateGestureOffset(gesture: HeadRubGesture | null): boolean {
    if (!gesture?.sample?.pending) return false;
    const sample = gesture.sample;
    sample.pending = false;
    const box = sample.bounds;
    const scalePx = box.width / scene.width;
    const top = box.height - scalePx * scene.height;
    const dx = (sample.clientX - box.left) / scalePx - gesture.start.x;
    const dy = (sample.clientY - box.top - top) / scalePx - gesture.start.y;
    // 保留鼠标移动方向，限制拖出头部后颈部的摆幅。
    const scale = Math.max(1, Math.hypot(dx, dy) / headRubRadius);
    const x = dx / scale;
    const y = dy / scale;
    if (gesture.offset.x === x && gesture.offset.y === y) return false;
    gesture.offset.x = x;
    gesture.offset.y = y;
    return true;
  }

  function hitTestRegion(regionId: string, point: MousePosition): boolean {
    if (!hitRegions.length) return false;
    return hitTestRegionById(ctx, hitRegions, regionId, sceneToCanvas.transformPoint(point));
  }

  function isOnHead(point: MousePosition): boolean {
    return hitTestRegion('head', point);
  }

  function isOnCheek(point: MousePosition): boolean {
    return hitTestRegion('cheek', point);
  }

  function noteGestureActive(active: boolean): void {
    // 对方窗口的手势不该动主窗的钩子上报开关：set_gesture_active 是全局的，
    // 对方窗口拖头/捏脸期间会把主窗的「移动鼠标」op 一起压掉。
    if (peerMode) return;
    void tauri?.core.invoke('set_gesture_active', { active }).catch(() => {});
  }

  function noteGestureEnded(): void {
    if (!headRubGesture && !cheekPinchGesture) noteGestureActive(false);
  }

  function stopHeadRub(): boolean {
    if (!headRubGesture) return false;
    const { pointerId } = headRubGesture;
    headRubGesture = null;
    noteGestureEnded();
    if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
    canvas.classList.remove('head-rubbing');
    status.textContent = '';
    return true;
  }

  function stopCheekPinch(immediate = false): boolean {
    const hadGesture = cheekPinchGesture !== null;
    if (cheekPinchGesture) {
      const { pointerId } = cheekPinchGesture;
      cheekPinchGesture = null;
      noteGestureEnded();
      if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
      canvas.classList.remove('head-rubbing');
      if (status.textContent === `正在捏${character}的脸`) status.textContent = '';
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

  function beginVectorGesture(gesture: VectorGesture, action: ActionRegistration): void {
    if (gesture !== vectorPointerGesture || !activeVectorRuntime) return;
    const controller = activeVectorRuntime.controller;
    controller.stopTimeline();
    if (controller.startPointer(action) || controller.startTimeline(action, performance.now())) {
      gesture.active = action;
      canvas.classList.add('head-rubbing');
      syncVectorAction();
      scheduleMotion();
    } else {
      syncVectorAction();
    }
  }

  function finishVectorGesture(cancelled: boolean, event?: PointerEvent): void {
    const gesture = vectorPointerGesture;
    if (!gesture || !activeVectorRuntime) return;
    window.clearTimeout(gesture.holdTimer);
    const controller = activeVectorRuntime.controller;
    const pressedAction = gesture.active;
    if (!cancelled && !pressedAction && event && !movedPastTap(event, gesture.clientStart)) {
      const click = actionRegistry.matchPointerGesture(gesture.area, 'click');
      if (click) {
        beginVectorGesture(gesture, click);
        if (controller.isPointerActive) render();
      }
    }
    vectorPointerGesture = null;
    if (canvas.hasPointerCapture(gesture.pointerId)) canvas.releasePointerCapture(gesture.pointerId);
    canvas.classList.remove('head-rubbing');
    if (cancelled) {
      controller.reset();
    } else if (controller.isPointerActive) {
      controller.releasePointer(performance.now());
    } else if (pressedAction && isTimelineBehavior(pressedAction.behavior) && pressedAction.behavior.loop) {
      controller.stopTimeline();
    }
    syncVectorAction();
    scheduleMotion();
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

  if (!peerMode) {
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || (event.ctrlKey && navigator.platform.startsWith('Mac')) || exitStartedAt !== null || pendingExit) return;
    if (!inputEnabled || isInteractionBlocked()) {
      if (event.isPrimary) startPetDragging();
      return;
    }
    const point = scenePoint(event);
    const key = fishingFrameVisible || characterSwitch || entranceStartedAt !== null
      ? undefined : keyAtPoint(point.x, point.y, workstation.devicesFacePet, workstation.keyboardLayout);
    if (!key) {
      if (activeVectorRuntime && event.isPrimary && event.pointerType === 'mouse' && actionRegistry.hasAnyPointerGesture()) {
        const hit = findHitRegionAt(ctx, hitRegions, sceneToCanvas.transformPoint(point));
        if (hit && actionRegistry.hasPointerArea(hit.id)) {
          cadence.input();
          canvas.setPointerCapture(event.pointerId);
          const gesture: VectorGesture = {
            pointerId: event.pointerId, start: point, area: hit.id,
            clientStart: { x: event.clientX, y: event.clientY },
          };
          vectorPointerGesture = gesture;
          resetPointer();
          resetMouseButtons();
          clearMouseClickEffects(80);
          canvas.classList.remove('head-rub-hover');
          const hold = actionRegistry.matchPointerGesture(hit.id, 'hold');
          const drag = actionRegistry.matchPointerGesture(hit.id, 'drag');
          if (hold) {
            gesture.holdTimer = window.setTimeout(() => beginVectorGesture(gesture, hold), vectorHoldMs);
          } else if (drag && !actionRegistry.matchPointerGesture(hit.id, 'click')) {
            beginVectorGesture(gesture, drag);
          }
          return;
        }
      }
      const canPinch = !activeVectorRuntime && Boolean(actionRegistry.matchPointerGesture('cheek', 'drag'));
      const canRub = !activeVectorRuntime && Boolean(actionRegistry.matchPointerGesture('head', 'drag'));
      if (event.isPrimary && event.pointerType === 'mouse' && canPinch && !activeIdle && !idleExit && isOnCheek(point)) {
        cadence.input();
        canvas.setPointerCapture(event.pointerId);
        cheekPinchGesture = { pointerId: event.pointerId, start: point, offset: { x: 0, y: 0 } };
        cheekPinch.returning = false;
        noteGestureActive(true);
        resetPointer();
        resetMouseButtons();
        clearMouseClickEffects(80);
        canvas.classList.remove('head-rub-hover');
        canvas.classList.add('head-rubbing');
        status.textContent = `正在捏${character}的脸`;
        updateSceneLabel();
        scheduleMotion();
      } else if (event.isPrimary && event.pointerType === 'mouse' && canRub && isOnHead(point)) {
        cadence.input();
        canvas.setPointerCapture(event.pointerId);
        headRubGesture = { pointerId: event.pointerId, start: point, offset: { x: 0, y: 0 } };
        noteGestureActive(true);
        resetPointer();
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
    if (vectorPointerGesture?.pointerId === event.pointerId) {
      finishVectorGesture(event.type !== 'pointerup', event);
    }
    if (cheekPinchGesture?.pointerId === event.pointerId && stopCheekPinch()) scheduleMotion();
    if (headRubGesture?.pointerId === event.pointerId && stopHeadRub()) scheduleMotion();
    if (pendingKeyTap?.pointerId === event.pointerId) {
      finishKeyTap(event.type === 'pointerup' && event.button === 0 && !movedPastTap(event, pendingKeyTap.start));
    }
    release(`pointer:${event.pointerId}`);
    if (!nativeMouse && event.pointerType === 'mouse') {
      // 指针取消时不一定带有具体键号，结束整次握鼠动作。
      if (event.type === 'pointercancel') {
        resetPointer();
        resetMouseButtons();
        scheduleMotion();
        return;
      }
      const button = mouseButtonFromDom(event.button);
      if (button) setMouseButton(button, false);
    }
  };
  window.addEventListener('pointerup', endPointer);
  window.addEventListener('pointercancel', endPointer);
  window.addEventListener('pointerdown', (event) => {
    recordActivity();
    if (nativeMouse || event.pointerType !== 'mouse' || !inputEnabled || exitStartedAt !== null || interactionMode() !== 'normal') return;
    if (event.target instanceof Element && header.contains(event.target)) return;
    if (cheekPinchGesture || headRubGesture || pendingKeyTap || inputs.has(`pointer:${event.pointerId}`)) return;
    if (petWindow && event.button === 0 && event.target === canvas) return;
    const button = mouseButtonFromDom(event.button);
    if (!button) return;
    if (button === 'middle' && event.target === canvas) event.preventDefault();
    setMouseButton(button, true);
  });
  window.addEventListener('pointerup', recordActivity, true);
  window.addEventListener('wheel', recordActivity, { passive: true });
  canvas.addEventListener('lostpointercapture', (event) => {
    const isGesture = cheekPinchGesture?.pointerId === event.pointerId || headRubGesture?.pointerId === event.pointerId || pendingKeyTap?.pointerId === event.pointerId;
    if (!isGesture || (event.buttons & 1) === 0) endPointer(event);
  });
  window.addEventListener('mouseup', (event) => {
    if (event.button !== 0) return;
    if (stopCheekPinch()) scheduleMotion();
    if (stopHeadRub()) scheduleMotion();
    if (pendingKeyTap) finishKeyTap(!movedPastTap(event, pendingKeyTap.start));
  });
  }

  function clearInput(cancelGestures: boolean, resetNativeMouse: boolean): void {
    if (cancelGestures) finishVectorGesture(true);
    // 失焦或进入独占动作时清空输入来源，避免按键一直停在按下的状态。
    inputs.clear();
    motions.clear();
    typingStartedAt = -Infinity;
    lastKeyPressAt = -Infinity;
    sweat = null;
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

  const activation: ActivationCoordinator = new ActivationCoordinator({
    isHidden: () => isHidden(),
    getCurrentRef: () => runtimeHost.ref,
    getCurrentPackId: () => runtimeHost.packId,
    async prepareRuntime(selection) {
      if (selection.packId === runtimeHost.packId) return null;
      if (selection.packId === BUILTIN_PACK_ID) {
        const builtinRt = createBuiltinPackRuntime();
        return builtinRt;
      }
      if (!tauri) throw new Error('浏览器演示模式不支持加载外置角色包');
      const payload = await tauri.core.invoke<ValidatedPackPayload>('load_character_pack', {
        packId: selection.packId,
      });
      const vectorRt = createVectorPackRuntime(payload);
      try {
        trialDrawRuntime(vectorRt, selection.memberId);
      } catch (err) {
        vectorRt.dispose();
        throw err;
      }
      return vectorRt;
    },
    async commitSelection(selection, requestSeq): Promise<CharacterSelectionSnapshot> {
      if (!tauri) {
        return { selection, version: activation.version + 1 };
      }
      return tauri.core.invoke<CharacterSelectionSnapshot>('set_character_selection', { selection, requestSeq });
    },
    applyCommitted(selection, preparedRuntime, version) {
      endEntrance();
      finishRestReminder(performance.now());
      wakeFromIdle(preparedRuntime ? 'cancel' : 'handoff');
      finishVectorGesture(true);
      vectorIdle = undefined;
      vectorHandoff = null;
      if (stopHeadRub()) scheduleMotion();
      if (stopCheekPinch(true)) scheduleMotion();
      finishKeyTap(false);
      clearKeyProjections();
      clearMouseClickEffects();
      hitRegions = [];
      canvas.classList.remove('head-rub-hover', 'head-rubbing');

      if (preparedRuntime) {
        characterSwitch = null;
        idleExit = null;
        fishingFrameVisible = false;
        activeVectorRuntime?.controller.reset();
        runtimeHost.activateRuntime(preparedRuntime, selection.memberId);
        activeVectorRuntime = isVectorRuntime(preparedRuntime) ? preparedRuntime : null;
        actionRegistry.bind(runtimeHost.runtime, runtimeHost.memberId);
        headphones.resetToOff(true);
        syncVectorAction();
        const legacy = refToLegacyCharacter(selection);
        if (legacy) {
          character = legacy;
          selectedCharacter = legacy;
        }
        if (version === startupSelectionVersion && actionRegistry.planEntrance().animate && !isHidden()) {
          entranceStartedAt = performance.now();
          scheduleMotion();
        }
        updateSceneLabel();
        render();
        scheduleIdleTick(performance.now());
        return;
      }

      if (selection.packId === BUILTIN_PACK_ID) {
        const legacy = refToLegacyCharacter(selection);
        if (legacy) selectCharacter(legacy);
        return;
      }

      if (activeVectorRuntime?.controller.isTimelineLocked) {
        if (selection.memberId !== runtimeHost.memberId) queuedVectorMember = selection.memberId;
        return;
      }
      switchVectorMember(selection.memberId, performance.now());
      render();
      scheduleIdleTick(performance.now());
    },
    async fetchSnapshot() {
      const settings = await tauri!.core.invoke<PetSettings>('get_pet_settings');
      return {
        selection: settings.characterSelection ?? legacyCharacterToRef(settings.preferences.character),
        version: settings.selectionVersion ?? 0,
      };
    },
  }, startupSelectionVersion);

  window.addEventListener('blur', () => resetInput());
  if (petWindow && !peerMode) {
    void reminders.connect().catch(() => { /* Optional on older desktop builds. */ });
    void petWindow.listen<CharacterActivationRequest>('pet-activate-selection', ({ payload }) => {
      void activation.request(payload.selection, { requestSeq: payload.requestSeq }).catch(console.error);
    });
    void petWindow.listen<CharacterSelectionSnapshot>('pet-character-selection', ({ payload }) => {
      void activation.reconcileFromBroadcast(payload).catch(console.error);
    });
    void petWindow.listen<boolean>('pet-input-enabled', ({ payload }) => {
      if (inputEnabled === payload) return;
      inputEnabled = payload;
      resetInput(true, true);
      clearKeyProjections();
      clearMouseClickEffects();
    });
    void petWindow.listen<PetPreferences>('pet-preferences', ({ payload }) => {
      if (payload.powerSaving !== undefined && payload.powerSaving !== lowPowerMode) {
        lowPowerMode = payload.powerSaving;
        cadence.reset();
        if (musicTimer !== undefined) {
          cancelMusicFrame();
          scheduleMusicFrame();
        }
        if (activeIdle) scheduleIdleTick(performance.now());
      }
      setBaseOpacity(payload.opacity);
      if (workstation.devicesFacePet !== payload.devicesFacePet) {
        workstation.devicesFacePet = payload.devicesFacePet;
        const home = mouseHomeFor(workstation.keyboardLayout);
        mouse.x = 2 * home.x - mouse.x;
        mouse.y = 2 * home.y - mouse.y;
        finishKeyTap(false);
        clearKeyProjections();
        clearMouseClickEffects();
        if (left.target === 'mouse') left.from = null;
        else updateHand(left, null, 0);
        updateHand(right, null, 0);
        clearTypingIdle();
        scheduleMotion();
      }
      if (isKeyboardLayout(payload.keyboardLayout)) {
        setKeyboardLayout(payload.keyboardLayout);
      }
      setProjectionEnabled(payload.keyProjection);
      applyAccessoryPreferences(payload);
      setRestPreferences(payload.restReminder);
    });
    void petWindow.listen<PassThroughCursor | null>('pet-pass-through-cursor', ({ payload }) => {
      passThroughCursor = payload;
      const before = passThroughHovered;
      syncPassThroughHover(true);
      if (before !== passThroughHovered && reminders.hasSessions) render();
    });
    void petWindow.listen<boolean>('pet-visible', ({ payload }) => {
      if (windowVisible === payload) return;
      windowVisible = payload;
      if (!windowVisible) stopAiAction();
      nativeReveal = false;
      syncVisibility();
    });
    if (macWindow) {
      // AppKit can expose the pet before WebKit delivers visibilitychange.
      // Bridge only that gap. An explicit hide always takes precedence.
      void petWindow.listen<boolean>('pet-exposed', ({ payload }) => {
        if (!windowVisible || !document.hidden || nativeReveal === payload) return;
        nativeReveal = payload;
        syncVisibility();
      });
    }
    void petWindow.listen<PetAction>('pet-input', ({ payload }) => {
      if (payload.kind === 'reset') {
        nativeMouse = false;
        if (!inputEnabled || exitStartedAt !== null || pendingExit) return;
        if (isHidden() || isInteractionBlocked()) clearInput(true, true);
        else resetInput(true, true);
        return;
      }
      if (!inputEnabled || isHidden() || exitStartedAt !== null || pendingExit) return;
      recordActivity();
      if (isInteractionBlocked()) return;
      if (payload.kind === 'mouse') {
        nativeMouse = true;
        moveMouse(payload.dx, payload.dy);
      } else if (payload.kind === 'mouseButton') {
        nativeMouse = true;
        setMouseButton(payload.button, payload.down);
      } else if (payload.kind === 'scroll') {
        nativeMouse = true;
        scrollWheel();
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
    void petWindow.listen<string | { actionId: string; version: number }>('pet-interact', ({ payload }) => {
      if (typeof payload === 'string') {
        if (!activeVectorRuntime) triggerMenuInteraction(payload);
        return;
      }
      if (payload.version === activation.version) triggerInteraction(payload.actionId);
    });
    void petWindow.listen<{ kind?: string; ms?: number | null }>('peer-action', ({ payload }) => {
      // 对方在右键菜单里对我触发的动作（叠叠乐）：像本机点菜单一样演；startIdle 会广播 anim 给对方。
      if (payload?.kind === 'headStack') triggerInteraction('headStack');
    });
    void petWindow.listen('pet-exit', () => {
      if (exitStartedAt !== null || pendingExit) return;
      activation.beginExit();
      const now = performance.now();
      const exitPlan = actionRegistry.planExit();
      exitDuration = exitPlan.durationMs;
      pendingExit = true;
      syncMusicMonitor();
      vectorHandoff = null;
      activeVectorRuntime?.controller.reset();
      syncVectorAction();
      endEntrance(now);
      finishRestReminder(now);
      wakeFromIdle('cancel');
      // 下班跳过退场。用取消时的姿势判断耳机是否已被拍落，避免重复摘下。
      const from = idleExit?.kind === 'desk' ? idleExit.from : null;
      if (from?.kind === 'headStack' && headphones.isVisiblyWorn()) {
        const contact = headphones.isWearingEarPods() ? from.pose.impactMs : from.pose.swatMs;
        if (contact >= 0) headphones.resetToOff();
      }
      idleExit = null;
      stopHeadRub();
      stopCheekPinch(true);
      resetInput(true, true);
      clearKeyProjections();
      clearMouseClickEffects();
      clearRestTimer();
      if (!exitPlan.animate) {
        pendingExit = false;
        headphones.resetToOff(true);
        exitStartedAt = now;
        sendAnim('exit', true);
        cancelMotion();
        clearScene();
        runtimeHost.releaseLayers(false);
        return;
      }
      if (!activeVectorRuntime && headphones.requestTakeOffFor({ kind: 'exit' }, now)) {
        windowVisible = true;
        syncPassThroughHover();
        updateSceneLabel();
        scheduleMotion();
        return;
      }
      beginExitAnimation(now);
    });
    void onPeerTouch((payload) => {
      if (payload.target !== 'peer') return;
      setRemoteTouch(payload.kind === 'rub' ? 'head' : 'cheek', payload.x, payload.y, payload.on);
    });
    window.addEventListener('focus', () => resetInput(false));
  }

  // ---- 对方窗口（peer mode）----
  function applyPeerPrefs(prefs: PetPreferences): void {
    setBaseOpacity(prefs.opacity);
    if (workstation.devicesFacePet !== prefs.devicesFacePet) {
      workstation.devicesFacePet = prefs.devicesFacePet;
      const home = mouseHomeFor(workstation.keyboardLayout);
      mouse.x = 2 * home.x - mouse.x;
      mouse.y = 2 * home.y - mouse.y;
      finishKeyTap(false);
      clearKeyProjections();
      clearMouseClickEffects();
      if (left.target === 'mouse') left.from = null;
      else updateHand(left, null, 0);
      updateHand(right, null, 0);
      clearTypingIdle();
      scheduleMotion();
    }
    setProjectionEnabled(prefs.keyProjection);
  }

  function setPeerCharacterInstant(next: Character): void {
    character = next;
    selectedCharacter = next;
    characterSwitch = null;
    syncActiveMember(legacyCharacterToRef(next).memberId);
    updateSceneLabel();
  }

  interface PeerHeadphones {
    on: boolean;
    model: HeadphoneModel;
    color: OverEarColor | null;
  }

  function readPeerHeadphones(payload: Record<string, unknown>): PeerHeadphones | null {
    const raw = payload.headphones;
    if (!raw || typeof raw !== 'object') return null;
    const record = raw as { on?: unknown; color?: unknown; model?: unknown };
    if (typeof record.on !== 'boolean') return null;
    // 旧客户端不带 model：按默认的 BearPods Max 处理，配色仍按 Max 的白名单校验。
    const model = isHeadphoneModel(record.model) ? record.model : BUILTIN_AIRPODS_MAX_ID;
    return { on: record.on, model, color: resolveHeadphoneColor(model, record.color) };
  }

  /**
   * 对端耳机状态：首帧直接到位（和角色/帽子一样不播过渡）；
   * 之后变化按本机时钟播戴/摘过渡，和主窗的节奏一致。
   * 型号也随 state 同步：北海巨熊 / BearPods 在对方窗口上按同一型号和配色绘制。
   */
  function applyPeerHeadphones(next: PeerHeadphones, first: boolean): void {
    const { on: nextOn, model, color } = next;
    const modelChanged = headphones.configuredModel !== model;
    const colorChanged = headphones.configuredColor !== color;
    headphones.configuredModel = model;
    headphones.configuredColor = color;
    if (first) {
      headphones.snapTo(nextOn, model, color);
      return;
    }
    if (nextOn !== headphones.desired) {
      if (nextOn && activeIdle && !actionRequiresHeadphonesOff(activeIdle.kind)) {
        // 和主窗 setHeadphonesEnabled 一致：打开耳机时收起可直接戴着演的动作（喝茶等），马上戴耳机。
        activeIdle = null;
        idleExit = null;
      }
      headphones.setDesired(nextOn, performance.now(), isHeadphonePutOnBlocked());
      updateSceneLabel();
      render();
      scheduleMotion();
      return;
    }
    if (nextOn && modelChanged) {
      // 戴着时远端换了型号：和主窗一致，先摘下旧型号再用新型号戴上。
      headphones.setDesired(true, performance.now(), isHeadphonePutOnBlocked());
      updateSceneLabel();
      render();
      scheduleMotion();
      return;
    }
    if (nextOn && colorChanged) {
      // 只换配色（未戴时只记配置）：戴着时立即重画（带 selection 的 state 分支不会主动 render）。
      updateSceneLabel();
      render();
      scheduleMotion();
    }
  }

  /** 听歌状态过渡：本机媒体事件和对端 state 共用。 */
  function applyMusicState(playing: boolean): void {
    // 已经在这个状态：取消任何反向的待生效过渡（比如正在淡出时又收到 playing=true）。
    if (playing === music.active) {
      if (playbackTimer !== undefined) {
        window.clearTimeout(playbackTimer);
        playbackTimer = undefined;
      }
      playbackTarget = null;
      return;
    }
    // 已经在往同一目标过渡：不要重置计时。对端每条 state 都带 music，
    // 重复的相同值会把起步延迟一帧帧往后推，摇摆永远起不来。
    if (playbackTarget === playing) return;
    window.clearTimeout(playbackTimer);
    playbackTarget = playing;
    const delay = music.transitionDelay(playing, performance.now());
    playbackTimer = window.setTimeout(() => {
      playbackTimer = undefined;
      playbackTarget = null;
      music.setActive(playing, performance.now());
      updateSceneLabel();
      if (!activeIdle && !idleExit) render();
    }, delay);
  }

  /** 对端听歌状态：和主窗的 pet-music 过渡一致，首帧直接到位。 */
  function applyPeerMusic(playing: boolean, first: boolean): void {
    if (first) {
      window.clearTimeout(playbackTimer);
      playbackTimer = undefined;
      playbackTarget = null;
      music.reset();
      if (playing) music.setActive(true, performance.now());
      updateSceneLabel();
      return;
    }
    applyMusicState(playing);
  }

  /** 对端窗口切运行时（换外部包 / 切回内置）时，清掉上一个运行时留下的待机与过渡状态。 */
  function resetPeerRuntimeState(next: Character | null): void {
    window.clearTimeout(idleTimer);
    idleTimer = undefined;
    idleTimerAt = Infinity;
    activeIdle = null;
    idleExit = null;
    pendingSleep = false;
    vectorIdle = undefined;
    vectorHandoff = null;
    fishingFrameVisible = false;
    characterSwitch = null;
    if (headphones.pending?.kind === 'idle' || headphones.pending?.kind === 'exit') headphones.pending = null;
    if (next) {
      character = next;
      selectedCharacter = next;
    }
    status.textContent = '';
    updateSceneLabel();
  }

  function applyPeerBuiltinCharacter(next: Character, first: boolean): void {
    if (runtimeHost.packId !== BUILTIN_PACK_ID) {
      const builtinRt = createBuiltinPackRuntime();
      runtimeHost.activateRuntime(builtinRt, legacyCharacterToRef(next).memberId);
      activeVectorRuntime = null;
      actionRegistry.bind(runtimeHost.runtime, runtimeHost.memberId);
      resetPeerRuntimeState(next);
      render();
      scheduleIdleTick(performance.now());
      scheduleMotion();
      return;
    }
    if (first) {
      setPeerCharacterInstant(next);
      updateSceneLabel();
      render();
      scheduleIdleTick(performance.now());
    } else if (next !== selectedCharacter) {
      selectCharacter(next);
    }
  }

  const peerState = new PeerState({
    current: () => runtimeHost.ref,
    appearance(payload, first) {
      const layout = typeof payload.keyboardLayout === 'string' ? payload.keyboardLayout : '';
      const nextHat: HatId = isHat(payload.hat) ? payload.hat : 'none';
      const layoutChanged = isKeyboardLayout(layout) && layout !== workstation.keyboardLayout;
      if (layoutChanged) setKeyboardLayout(layout);
      const hatChanged = nextHat !== hat;
      if (hatChanged) hat = nextHat;
      const nextHeadphones = readPeerHeadphones(payload);
      if (nextHeadphones) applyPeerHeadphones(nextHeadphones, first);
      if (typeof payload.music === 'boolean') applyPeerMusic(payload.music, first);
      if (!first && (hatChanged || layoutChanged)) render();
    },
    builtin: applyPeerBuiltinCharacter,
    external(selection, fallback, pack) {
      if (pack) {
        const runtime = createVectorPackRuntime(pack);
        try {
          runtimeHost.activateRuntime(runtime, selection.memberId);
        } catch (error) {
          runtime.dispose();
          throw error;
        }
        activeVectorRuntime = isVectorRuntime(runtime) ? runtime : null;
        actionRegistry.bind(runtimeHost.runtime, runtimeHost.memberId);
      } else {
        syncActiveMember(selection.memberId);
      }
      resetPeerRuntimeState(fallback);
      render();
      scheduleIdleTick(performance.now());
      scheduleMotion();
    },
    reveal: () => { canvas.style.visibility = ''; },
    anim: applyPeerAnim,
    idle: applyPeerIdleState,
  });

  function setPeerEntrance(on: boolean): void {
    if (on) {
      entranceStartedAt = performance.now();
      // 出场压过还在排队的退场（远端退场中途又进场属于异常帧，保持和主窗一样单一过渡）。
      if (headphones.pending?.kind === 'exit') headphones.pending = null;
      // 和主窗一致：出场期间不戴耳机，出场结束后再播戴耳机过渡。
      // 虚拟用户带耳机加入时会先发 state(on) 再发 entrance，首帧补入场也是同一形态，
      // 这里把耳机退回 off 并记为「被出场阻塞」，等出场结束 onBlockerFinished 自动戴回。
      if (headphones.desired || headphones.phase !== 'off' || headphones.pending) {
        headphones.resetToOff(true);
      }
    } else {
      // 必须先让 endEntrance 看到非空的 entranceStartedAt，否则它直接 early return，
      // lastActivityAt / 场景标签都不会收尾。
      endEntrance(performance.now());
      entranceStartedAt = null;
    }
    fishingFrameVisible = false;
    updateSceneLabel();
    scheduleMotion();
  }

  function startPeerExit(now: number): void {
    exitStartedAt = now;
    if (headphones.pending?.kind === 'idle') headphones.pending = null;
    stopCheekPinch(true);
    resetInput();
    clearKeyProjections();
    syncPassThroughHover();
    updateSceneLabel();
    scheduleMotion();
  }

  function setPeerExit(on: boolean): void {
    if (on) {
      const now = performance.now();
      exitDuration = actionRegistry.planExit().durationMs;
      endEntrance(now);
      wakeFromIdle('cancel');
      idleExit = null;
      activeVectorRuntime?.controller.reset();
      vectorIdle = undefined;
      // 和主窗一致：戴着耳机退场先摘耳机（1.55s），摘完再播退场动画。
      // 真实客户端会先发 off 状态；虚拟用户直接发 anim exit，所以在这里本地排队。
      if (!activeVectorRuntime && headphones.requestTakeOffFor({ kind: 'exit' }, now)) {
        fishingFrameVisible = false;
        updateSceneLabel();
        scheduleMotion();
        return;
      }
      startPeerExit(now);
      return;
    }
    // 远端取消退场：撤掉排队，若远端仍要求戴着则反向戴回（和主窗取消排队的语义一致）。
    if (headphones.pending?.kind === 'exit') {
      headphones.pending = null;
      if (headphones.desired) headphones.setDesired(true, performance.now(), isHeadphonePutOnBlocked());
    }
    exitStartedAt = null;
    updateSceneLabel();
    scheduleMotion();
  }

  function setPeerIdle(kind: IdleKind, on: boolean, ms?: number | null, elapsed?: number | null): void {
    if (kind !== 'fishing' && kind !== 'phone' && kind !== 'sleep' && !isShortIdle(kind)) return;
    if (isShortIdle(kind) && !actionRegistry.findMenuAction(kind)) return;
    const now = performance.now();
    if (on) {
      // Rust 的 anim 帧把缺省的 ms/elapsed 序列化成 null（不是 undefined）；先归一化，
      // 免得 null 被当成「有 ms」而在排队结束后算出 until = now 立刻收尾。
      const remainingMs = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : undefined;
      const manualNow = remainingMs !== undefined;
      const already = typeof elapsed === 'number' && Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0;
      const needsOff = actionRequiresHeadphonesOff(kind);
      // 和主窗 triggerInteraction / triggerMenuInteraction 一致：远端动作到来就收掉出场，
      // 不让人物顶着「粗现」把动作演在出场动画后面（真实客户端在触发时也会先 endEntrance）。
      endEntrance(now);
      // 对方窗口沿用主窗的展示规则：需要摘耳机的动作先摘，摘完再开始。
      // 虚拟用户会直接发 anim，不先发 off 状态，所以在这里本地排队；
      // 若远端仍要求戴着（desired=true），动作结束后 onBlockerFinished 会自动戴回。
      if (needsOff && headphones.phase === 'takingOff' && headphones.pending?.kind === 'idle') {
        // 上一个远端动作还在等摘耳机：换成新动作，不打断摘耳机过渡。
        headphones.pending = { kind: 'idle', idleKind: kind, manual: manualNow, ms: remainingMs, elapsed: already };
        updateSceneLabel();
        scheduleMotion();
        return;
      }
      // 不需要摘耳机的动作（喝茶等）来了：取消还在排队的摘耳机动作，若远端仍要戴则反向戴回，
      // 和主窗 triggerInteraction 里的 cancelPendingIdle 一致。
      if (!needsOff && headphones.pending?.kind === 'idle') {
        headphones.cancelPendingIdle(now);
      }
      // 同一种动作的重复上报（anim 帧后紧跟带 elapsed 的 state 回传、对方主窗广播回来的
      // 同一动作，或远端重发）：有 elapsed 才对已演进度；没有就保持当前进度不重新开始。
      // locked 的短动作（叠叠乐、揉脸等）也走这里 —— 以前只放行 manual，会把 activeIdle
      // 置空又不重启，对端的动作直接丢了。
      if (activeIdle?.kind === kind) {
        if (already > 0) activeIdle.startedAt = now - already;
        if (manualNow && remainingMs !== undefined && activeIdle.mode === 'manual') activeIdle.until = now + remainingMs;
        scheduleIdleTick(now);
        scheduleMotion();
        return;
      }
      // 远端动作到来时收起正在演的动作，但不要像本机输入那样取消摘耳机排队。
      lastActivityAt = now;
      pendingSleep = false;
      if (activeIdle !== null) beginIdleExit(now, false, false);
      idleExit = null;
      updateSceneLabel();
      if (needsOff && headphones.requestTakeOffFor({ kind: 'idle', idleKind: kind, manual: manualNow, ms: remainingMs, elapsed: already }, now)) {
        updateSceneLabel();
        scheduleMotion();
        return;
      }
      startIdle(kind, now, manualNow, { elapsed: already });
      // ms 是剩余时长（state 回传 / 补帧带的）：短动作按 durationMs 自己算，长动作手动模式靠 until 收尾。
      if (manualNow && remainingMs !== undefined && activeIdle) activeIdle.until = now + remainingMs;
      scheduleIdleTick(now);
      scheduleMotion();
      return;
    }
    if (headphones.pending?.kind === 'idle' && headphones.pending.idleKind === kind) {
      // 还没开始就收到 animOff：取消排队，让耳机按当前 desired 收尾（desired=true 时摘完自动戴回）。
      headphones.pending = null;
      updateSceneLabel();
      scheduleMotion();
      return;
    }
    if (activeIdle?.kind === kind) {
      beginIdleExit(now);
      scheduleMotion();
    }
  }

  /**
   * 外部角色包的时间线动作：对端主窗把 action id 当 kind 发过来，这里按 id 找当前
   * 角色的同名动作重播。循环待机（idle trigger 带 loop）和主窗一样强制 loop，
   * 其余动作按 ms/elapsed 对齐进度；收到 off 时停掉当前时间线。
   */
  function setPeerVectorAction(actionId: string, on: boolean, ms?: number | null, elapsed?: number | null): void {
    const runtime = activeVectorRuntime;
    if (!runtime) return;
    const controller = runtime.controller;
    if (!on) {
      if (controller.activeTimelineActionId === actionId) {
        controller.stopTimeline();
        scheduleMotion();
      }
      return;
    }
    const base = actionRegistry.getAction(actionId);
    if (!base) return;
    const behavior = base.behavior;
    if (!isTimelineBehavior(behavior)) return;
    if (controller.activeTimelineActionId === actionId) return;
    const loop = base.triggers.some((trigger) => trigger.type === 'idle' && trigger.loop === true);
    const action: ActionRegistration = loop ? { ...base, behavior: { ...behavior, loop: true } } : base;
    const now = performance.now();
    const total = timelineDurationMs(behavior);
    const already = typeof elapsed === 'number' && elapsed > 0
      ? elapsed
      : typeof ms === 'number' && ms > 0 && total > ms ? total - ms : 0;
    wakeFromIdle();
    idleExit = null;
    if (controller.startTimeline(action, now - already)) scheduleMotion();
  }

  function applyPeerAnim(payload: AnimPayload): void {
    const kind = String(payload?.kind ?? '');
    const on = Boolean(payload?.on);
    if (kind === 'entrance') {
      setPeerEntrance(on);
      return;
    }
    if (kind === 'exit') {
      setPeerExit(on);
      return;
    }
    if (activeVectorRuntime) {
      setPeerVectorAction(kind, on, payload.ms, payload.elapsed);
      return;
    }
    if (kind === 'fishing' || kind === 'phone' || kind === 'sleep' || isShortIdle(kind)) {
      setPeerIdle(kind as IdleKind, on, payload.ms, payload.elapsed);
    }
  }

  function applyPeerIdleState(elapsedMs: number | null): void {
    if (elapsedMs === null) {
      if (activeIdle?.kind === 'sleep' && activeIdle.mode !== 'manual') {
        beginIdleExit(performance.now());
        scheduleMotion();
      }
      return;
    }
    const now = performance.now();
    if (activeIdle?.kind === 'sleep' && activeIdle.mode !== 'manual') return;
    wakeFromIdle();
    idleExit = null;
    const already = Math.max(0, elapsedMs);
    // 和主窗自动趴睡一致：趴睡要摘耳机，戴着时先摘完再睡（真实客户端会先发 off 状态，
    // 这里通常已经摘完；旧客户端/顺序颠倒时仍按同一展示规则排队）。
    if (headphones.requestTakeOffFor({ kind: 'idle', idleKind: 'sleep', manual: false, elapsed: already }, now)) {
      updateSceneLabel();
      scheduleMotion();
      return;
    }
    startIdle('sleep', now, false, { elapsed: already });
    scheduleIdleTick(now);
  }

  function setRemoteTouch(target: 'head' | 'cheek', x: number, y: number, on: boolean): void {
    const state = on ? { x, y, expires: performance.now() + touchTtlMs } : null;
    if (target === 'head') remoteRub = state;
    else remotePinch = state;
    scheduleMotion();
  }

  function peerMouseButton(name: string): MouseButton | null {
    return name === '左键' ? 'left' : name === '右键' ? 'right' : name === '中键' ? 'middle' : null;
  }

  function applyPeerOp(op: string): void {
    recordActivity();
    // 松开帧不受手动动作/退场影响：先把按住状态收掉，否则手会一直按着。
    if (op.startsWith('松开 ')) {
      release(`peer:按 ${op.slice(3)}`);
      return;
    }
    if (op.startsWith('松开')) {
      const released = peerMouseButton(op.slice(2));
      if (released) setMouseButton(released, false);
      return;
    }
    if (interactionMode() !== 'normal') return;
    if (op.startsWith('移动鼠标')) {
      const match = /([+-]\d+),([+-]\d+)/.exec(op);
      if (match) moveMouse(Number(match[1]), Number(match[2]));
      return;
    }
    if (op.startsWith('按下')) {
      const pressed = peerMouseButton(op.slice(2));
      if (pressed) setMouseButton(pressed, true);
      return;
    }
    if (op === '滚轮') {
      scrollWheel();
      return;
    }
    if (!op.startsWith('按 ')) return;
    const code = op.slice(2);
    const key = keyForCode(code, workstation.keyboardLayout);
    if (!key) return;
    hold(`peer:按 ${code}`, key);
  }

  function playTouchFromMenu(kind: 'rub' | 'pinch' | 'headStack'): void {
    if (exitStartedAt !== null) return;
    if (kind === 'headStack') {
      // 右键对方窗口点的叠叠乐：和收到远端 anim 一样走 setPeerIdle —— 对对方角色触发，
      // 耳机被拍落、不可打断、退场与主窗一致；对端主窗由定向帧自己演，再广播回来对齐。
      setPeerIdle('headStack', true, builtinShortIdleActions.headStack.durationMs);
      return;
    }
    const gesture: HeadRubGesture = { pointerId: -1, start: { x: 0, y: 0 }, offset: { x: 0, y: 0 } };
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
    const startedAt = performance.now();
    const swing = (now: number): void => {
      const elapsed = now - startedAt;
      if (elapsed >= menuTouchMs) {
        if (headRubGesture === gesture) stopHeadRub();
        if (cheekPinchGesture === gesture) stopCheekPinch();
        scheduleMotion();
        return;
      }
      const progress = elapsed / menuTouchMs;
      const phase = Math.sin(progress * Math.PI * 4);
      gesture.offset.x = kind === 'rub' ? phase * 16 : phase * 8;
      gesture.offset.y = kind === 'rub' ? Math.sin(progress * Math.PI * 2) * 6 : 0;
      scheduleMotion();
      window.requestAnimationFrame(swing);
    };
    window.requestAnimationFrame(swing);
  }

  if (peerMode) {
    canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || (event.ctrlKey && navigator.platform.startsWith('Mac')) || exitStartedAt !== null) return;
      const point = scenePoint(event);
      const mouse = event.isPrimary && event.pointerType === 'mouse';
      if (mouse && isOnCheek(point)) {
        cadence.input();
        canvas.setPointerCapture(event.pointerId);
        cheekPinchGesture = { pointerId: event.pointerId, start: point, offset: { x: 0, y: 0 } };
        cheekPinch.returning = false;
        noteGestureActive(true);
        resetPointer();
        resetMouseButtons();
        clearMouseClickEffects(80);
        canvas.classList.remove('head-rub-hover');
        canvas.classList.add('head-rubbing');
        status.textContent = `正在捏${character}的脸`;
        updateSceneLabel();
        scheduleMotion();
      } else if (mouse && isOnHead(point)) {
        cadence.input();
        canvas.setPointerCapture(event.pointerId);
        headRubGesture = { pointerId: event.pointerId, start: point, offset: { x: 0, y: 0 } };
        noteGestureActive(true);
        resetPointer();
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
    });
    window.addEventListener('pointermove', (event) => {
      const gesture = cheekPinchGesture?.pointerId === event.pointerId ? cheekPinchGesture
        : headRubGesture?.pointerId === event.pointerId ? headRubGesture : null;
      if (!gesture) return;
      if ((event.buttons & 1) === 0) {
        const stopped = gesture === cheekPinchGesture ? stopCheekPinch() : stopHeadRub();
        if (stopped) scheduleMotion();
        return;
      }
      if (!canvas.hasPointerCapture(event.pointerId)) canvas.setPointerCapture(event.pointerId);
      const sample = gesture.sample ??= {
        clientX: event.clientX, clientY: event.clientY, bounds: canvas.getBoundingClientRect(), pending: true,
      };
      sample.clientX = event.clientX;
      sample.clientY = event.clientY;
      sample.pending = true;
      if (frameId === null && !updateGestureOffset(gesture)) return;
      scheduleMotion();
    });
    const endPeerPointer = (event: PointerEvent) => {
      if (cheekPinchGesture?.pointerId === event.pointerId && stopCheekPinch()) scheduleMotion();
      if (headRubGesture?.pointerId === event.pointerId && stopHeadRub()) scheduleMotion();
    };
    window.addEventListener('pointerup', endPeerPointer);
    window.addEventListener('pointercancel', endPeerPointer);
    canvas.addEventListener('lostpointercapture', (event) => {
      const isGesture = cheekPinchGesture?.pointerId === event.pointerId || headRubGesture?.pointerId === event.pointerId;
      if (!isGesture || (event.buttons & 1) === 0) endPeerPointer(event);
    });
    window.addEventListener('blur', () => resetInput());
  }
  let hiddenLayerTimer: number | undefined;
  function syncVisibility(): void {
    window.clearTimeout(hiddenLayerTimer);
    hiddenLayerTimer = undefined;
    if (isHidden()) {
      syncMusicMonitor();
      if (pendingExit || exitStartedAt !== null) return;
      const transient = macWindow && windowVisible;
      reminders.hide(transient);
      cancelMotion();
      if (activeVectorRuntime && !activeVectorRuntime.controller.isTimelineLocked) activeVectorRuntime.controller.reset();
      syncVectorAction();
      vectorIdle = undefined;
      vectorHandoff = null;
      if (headphones.isTransitioning()) {
        headphones.finishTransition();
        updateSceneLabel();
      }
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
      // WebKit may briefly occlude a window during a Space transition.
      // Drop scratch buffers immediately, but keep the released keyboard
      // warm through a short occlusion. Explicit hide always frees it.
      runtimeHost.releaseLayers(transient);
      if (transient) hiddenLayerTimer = window.setTimeout(() => runtimeHost.releaseLayers(false), 3000);
      return;
    }
    armRestTimer(restDueAt);
    reminders.reveal();
    void activation.flushDeferredOnVisible().catch(console.error);
    // updateIdleScene paints an active idle animation itself.
    if (!activeIdle || exitStartedAt !== null) render();
    updateIdleScene();
    if (characterSwitch || vectorHandoff || activeVectorRuntime?.controller.isAnimating
      || idleExit || pendingSleep || exitStartedAt !== null || pendingExit || headphones.isTransitioning()) {
      scheduleMotion();
    }
  }
  document.addEventListener('visibilitychange', () => {
    const alreadyShown = nativeReveal && !document.hidden;
    nativeReveal = false;
    if (!alreadyShown) syncVisibility();
  });
  // A display change can change backing pixels without resizing the CSS box.
  function watchPixelRatio(): void {
    const query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener('change', () => {
      watchPixelRatio();
      resizeCanvas();
    }, { once: true });
  }
  if (macWindow) watchPixelRatio();
  if (!peerMode && startupSelection && restoreExternal) {
    const outcome = await activation.request(startupSelection, {
      skipCommit: true,
      incomingVersion: startupSelectionVersion,
    });
    if (outcome.status === 'failed') console.error(outcome.error);
  }
  new ResizeObserver(resizeCanvas).observe(canvas);
  window.addEventListener('resize', resizeCanvas);
  restartRestTimer(performance.now());
  updateSceneLabel();
  resizeCanvas();
  if (entranceStartedAt !== null) {
    if (!peerMode) sendAnim('entrance', true);
    scheduleMotion();
  } else if (headphones.isTransitioning()) {
    scheduleMotion();
  }
  updateIdleScene();
  peerReady = true;
  for (const task of peerQueue.splice(0)) task();
  if (peerMode && peerId) await peerState.restore(peerId);
}
