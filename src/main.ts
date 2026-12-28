import { BUILTIN_HAT_ID, accessoryStorageKey, type SavedAccessoryState } from './accessories';
import { aiAnimations } from './aiMotion';
import './style.css';
import { AiReminders, AiReactionEvent } from './aiReminders';
import { idleInterval, MotionCadence } from './renderCadence';
import {
  defaultKeyboardLayout, isKeyboardLayout, keyAtPoint, keyForCode,
  type KeyboardLayout, type KeyPlacement,
} from './keyboard';
import {
  addMouseClickEffect, drawMouseClickEffects, emptyMouseButtonDepths, mouseHomeFor,
  type MouseButton, type MouseClickEffect, type MousePosition,
} from './mouse';
import {
  bearToScene, scene,
  type Character, type HeadRubMotion,
} from './bearScene';
import {
  advanceKeyMotions, advanceMouseButtons, approach, mouseButtonFromDom, mouseButtonLabels,
  repeatLiftProgress, type KeyMotion,
} from './pawSolver';
import { createPawController } from './pawController';
import { NativeFramePresenter } from './nativeFramePresenter';
import { isTimelineBehavior, requiresCompletion, timelineDurationMs } from './characters/behavior';
import { ActionRegistry, type IdleActionBinding } from './characters/actions';
import { ActivationCoordinator } from './characters/activation';
import { createBuiltinPackRuntime, preloadBuiltinArtwork } from './characters/builtin/runtime';
import { BUILTIN_PACK_ID, legacyCharacterToRef, refToLegacyCharacter } from './characters/builtin/catalog';
import { CharacterRuntimeHost, findHitRegionAt, hitTestRegion as hitTestCanvasRegion, hitTestRegionById } from './characters/runtime';
import type { ActionRegistration, CharacterRef, CollaborationSession, HitRegion, MemberFrame, PackRuntime } from './characters/types';
import type { VectorPackRuntime } from './characters/vector/runtime';
import { fishingHandoff } from './fishingChairMotion';
import { smoothStep } from './drawUtils';
import { deskIdleFrameMs, type IdleKind } from './idleActions';
import { drawHat, loadHats, isHat, type HatId } from './hat';
import { createPeerBridge } from './companion/peerBridge';
import { readPeerHeadphones, type PeerHeadphones } from './companion/peerHeadphones';
import { sendAnim, sendIdle, sendTouch, onPeerTouch, type AnimPayload } from './companion/touchRelay';
import { PeerState } from './companion/peerState';
import {
  IdleController, builtinShortIdleActions, isAway, isMenuIdle, idleDescription, isFishingVisible, isShortIdle, type InteractionMode, type ShortIdleKind,
} from './idleController';
import { InteractionController } from './interactionController';
import { earPodsFallMs, headphoneFlightMs } from './headStackMotion';
import { cheekRubExitDuration } from './cheekRubMotion';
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
  drawRestReminderButton, drawRestReminderTitle, positionRestReminderButton,
  restReminderResponseMs, restReminderSceneOffset, restReminderTitleFrameMs,
} from './restReminder';
import { RestReminderController } from './restReminderController';
import { SceneAccessories } from './sceneAccessories';
import { isAiAction, isTeamAction, resolveAiAction } from './aiMotion';
import { actionRequiresHeadphonesOff } from './headphoneState';
import { SceneMusic } from './sceneMusic';
import { watchTeam } from './aiTeam';

const mouseIdleDelayMs = 350;
const activeMouseGraceMs = 120;
const headRubRadius = 78;
const windowDragThreshold = 4;
const vectorHoldMs = 400;
const rapidKeyGapMs = 300;
const sweatDelayMs = 3_000;
const sweatFadeMs = 240;
const passThroughHoverOpacity = 50;
const passThroughHoverRecheckMs = 100;
const restReminderAnnouncement = '休息时间到';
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
const canvas = document.querySelector<HTMLCanvasElement>('#bear-scene');
const status = document.querySelector<HTMLParagraphElement>('#press-status');
const characters = document.querySelector<HTMLFieldSetElement>('#characters');
const context = canvas?.getContext('2d');

if (!canvas || !status || !context || !characters) {
  throw new Error('一二和布布的画面需要 Canvas 2D、角色选择和按键状态提示。');
}

void startBearScene(canvas, context, status, characters);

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
  const bridge = peerMode ? createPeerBridge() : null;
  if (bridge) {
    canvas.style.visibility = 'hidden';
    Object.assign(window, { __peer: bridge.api });
  }
  const canvasProjections: CanvasKeyProjection[] = [];
  let inputEnabled = true;
  let petMenuOpen = false;
  let lowPowerMode = false;
  const idle = new IdleController(performance.now());
  const cadence = new MotionCadence();
  const reminders = new AiReminders(canvas, document.querySelector('#ai-announcement')!, render,
    // The action listener decides whether a running motion can be replaced.
    () => !isInteractionBlocked() && !isHidden() && !headRub.amount && !paws.typingReady);
  let paceMotion = false;
  let macWindow = false;
  const displayContext = ctx;
  let hitRegions: readonly HitRegion[] = [];
  const sceneToBear = bearToScene.inverse();
  let nativePresenter: NativeFramePresenter | undefined;
  let baseOpacity = 100;
  let sceneOpacity = 100;
  let passThroughCursor: PassThroughCursor | null = null;
  let passThroughHovered = false;
  let lastHoverCheckAt = -Infinity;
  let exitStartedAt: number | null = null;
  let pendingExit = false;
  const accessories = new SceneAccessories();
  const { headphones } = accessories;
  const music = new SceneMusic(updateSceneLabel, render, () => frameId !== null);
  let startupPreferences: PetPreferences | undefined;
  /** 最近一次同步给陪伴中继的耳机状态（`on:model:color`），用来去重。 */
  let lastPublishedHeadphones = '';
  /** 最近一次同步给陪伴中继的听歌状态，用来去重。 */
  let lastPublishedMusic: boolean | null = null;
  let projectionEnabled = projectionControl.checked;
  const initialLayout: KeyboardLayout = layoutControl && isKeyboardLayout(layoutControl.value)
    ? layoutControl.value : defaultKeyboardLayout;
  const paws = createPawController(initialLayout, scheduleMotion);
  const { workstation, motions, mouseButtons, left, right, typingGaze, typingOffset, depths,
    hasHeldMouseButton, resetMouseButtons, clearTypingIdle, scheduleTypingIdle } = paws;
  const { mouse } = workstation;
  // 对方窗口：收到一条「移动鼠标」op 时从 mouseFrom 匀速滑到 mouseGoal（一条 op 的时长），
  // 否则 20 步/秒的 op 会让鼠标在键盘上跳着走。主窗直接落位。
  const mouseGoal = { ...mouse };
  const mouseFrom = { ...mouse };
  let mouseGliding = 0;
  let mouseGlideProgress = 1;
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

  let unwatchTeam: (() => void) | undefined;
  function bindTeamEvents(): void {
    unwatchTeam?.();
    unwatchTeam = petWindow && !peerMode && runtimeHost.canCollaborate ? watchTeam(canvas) : undefined;
  }

  function syncActiveMember(memberId: string): void {
    runtimeHost.selectMember(memberId);
    bindTeamEvents();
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
    // Cursor coordinates include the extra strip above the scene on macOS.
    const x = cursor.x * scene.width;
    const y = cursor.y * (scene.height + sceneTop) - sceneTop;
    const canvasPoint = sceneToCanvas.transformPoint({ x, y });
    if (hitRegions.some(region => hitTestCanvasRegion(ctx, region, canvasPoint))
      || activeVectorRuntime?.hoverRegions.some(region => hitTestCanvasRegion(ctx, region, canvasPoint))) return true;
    if (keyAtPoint(x, y, workstation.devicesFacePet, workstation.keyboardLayout)) return true;
    if (((x - mouse.x) / 33) ** 2 + ((y - mouse.y) / 40) ** 2 <= 1) return true;
    // Builtin hit regions only describe the face. Approximate the seated body
    // and chair in bear coordinates without sampling the GPU canvas.
    const point = sceneToBear.transformPoint({ x, y });
    return !activeVectorRuntime && ((point.x - 130) / 85) ** 2 + ((point.y - 142) / 52) ** 2 <= 1;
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

  function stopAiReactions(): void {
    const hadAiTeam = teamSession !== null && teamSource === 'ai';
    if (hadAiTeam) endTeam();
    stopAiAction();
    if (hadAiTeam && !isHidden()) render();
  }

  if (tauri) {
    const { core } = tauri;
    if (!peerMode) {
      const actions = Object.entries({ ...builtinShortIdleActions, ...aiAnimations }).flatMap(([kind, action]) => {
        if (!action || !isShortIdle(kind)) return [];
        return [{ kind, label: idleDescription(kind).replace(/^正在/, ''), ms: action.durationMs, ai: isAiAction(kind) }];
      });
      void core.invoke('register_pet_actions', { actions }).catch(console.warn);
    }
    try {
      // Subscribe before fetching the initial state so a change during startup isn't lost.
      let powerEvent = false;
      await petWindow?.listen<boolean>('pet-low-power', ({ payload }) => {
        powerEvent = true;
        lowPowerMode = payload;
        if (lowPowerMode) stopAiReactions();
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
        if (!peerMode) await music.connect(() => {
          if (!idle.active && !idle.exit) render();
        }).catch(console.error);
      }
      // Windows opts in through a saved preference. Only AppKit needs the
      // visibility bridge and short occlusion grace period below.
      macWindow = settings.lowPowerMode !== undefined;
      paceMotion = macWindow || settings.preferences.powerSaving !== undefined;
      if (!powerEvent) lowPowerMode = settings.lowPowerMode ?? settings.preferences.powerSaving ?? false;
      inputEnabled = settings.inputEnabled;
      if (settings.linuxInput !== undefined && settings.linuxInput !== 'wayland') {
        nativePresenter = NativeFramePresenter.create(tauri);
        if (nativePresenter) {
          ctx = nativePresenter.ctx;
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
      startupPreferences = settings.preferences;
      hat = resolveHatPreference(startupPreferences, startupPreferences.accessories ?? {});
      if (hat !== 'none') await loadHats();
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
      petMenuOpen = true;
      void core.invoke('open_pet_menu', {
        x: event.clientX,
        y: event.clientY,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      }).catch((error: unknown) => {
        petMenuOpen = false;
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

  const interactions = new InteractionController(character);
  let windowVisible = true;
  let nativeReveal = false;
  function isHidden(): boolean {
    // 透明的对方窗口即使显示在桌面上，WKWebView 也可能一直报告 hidden。
    return !windowVisible || (!peerMode && document.hidden && !nativeReveal);
  }

  const restoreExternal = startupSelection && startupSelection.packId !== BUILTIN_PACK_ID;
  let teamSession: CollaborationSession | null = null;
  let teamSource: 'ai' | 'manual' | null = null;
  let pendingPartnerHelp = false;
  let reportedTeamActive = false;
  let reportedPartnerPresent = false;
  let teamDescription = '';
  let pendingAiAfterTeam: string | null = null;
  let entranceStartedAt: number | null = isHidden() || peerMode || restoreExternal || !actionRegistry.planEntrance().animate
    ? null : performance.now();
  accessories.initialize(peerMode ? undefined : startupPreferences, performance.now(),
    entranceStartedAt !== null || Boolean(restoreExternal) || isHidden());
  const inputs = new Map<string, KeyMotion>();
  const mouseClickEffects: MouseClickEffect[] = [];
  const headRub: HeadRubMotion = { x: 0, y: 0, amount: 0 };
  const cheekPinch: CheekPinchMotion = { x: 0, y: 0, amount: 0, returning: false };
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
  let frameId: number | null = null;
  let frameByTimer = false;
  let heldFrameTimer: number | undefined;
  let holdUntil = 0;
  let previousTime = 0;
  let typingStartedAt = -Infinity;
  let lastKeyPressAt = -Infinity;
  let sweat: { startedAt: number; lastPressAt: number } | null = null;
  let idleTimer: number | undefined;
  let idleTimerAt = Infinity;
  let fishingFrameVisible = false;
  const rest = new RestReminderController(startupPreferences?.restReminder ?? defaultRestReminder,
    restButton, () => !peerMode && !isHidden() && exitStartedAt === null, render);
  let remoteRub: { x: number; y: number; expires: number } | null = null;
  let remotePinch: { x: number; y: number; expires: number } | null = null;

  function dismissRestReminder(now: number, stretch: boolean): void {
    if (rest.current?.phase === 'vector') {
      activeVectorRuntime?.controller.stopTimeline();
      syncVectorAction();
      rest.finish(now);
      idle.lastActivityAt = now;
      vectorIdle = undefined;
      if (stretch) startVectorAction(actionRegistry.restReminderAcknowledgeAction(), now);
      scheduleMotion();
      return;
    }
    if (rest.current?.phase !== 'rubbing' || idle.active?.kind !== 'cheekRub') return;
    rest.close(now, stretch);
    beginIdleExit(now);
    scheduleMotion();
  }

  function advanceRestReminder(now: number): boolean {
    if (peerMode || isHidden() || exitStartedAt !== null || entranceStartedAt !== null || teamSession !== null) return false;
    if (activeVectorRuntime) {
      if (rest.current?.phase === 'vector') {
        if (rest.expired(now)) dismissRestReminder(now, false);
      } else if (rest.due(now) && !vectorPointerGesture && !pendingKeyTap && !vectorHandoff
        && !activeVectorRuntime.controller.isTimelineLocked) {
        rest.begin('vector', now);
        activeVectorRuntime.controller.stopTimeline();
        syncVectorAction();
        startVectorAction(actionRegistry.restReminderStartAction(), now);
        scheduleIdleTick(now);
      }
      return false;
    }
    if (rest.current?.phase === 'rubbing' && idle.active?.kind === 'cheekRub') {
      if (!rest.expired(now)) return false;
      dismissRestReminder(now, false);
      return true;
    }
    if (rest.current) {
      if (idle.active || idle.exit) return false;
      if (rest.startStretch()) {
        startIdle('stretch', now, true);
        scheduleIdleTick(now);
        scheduleMotion();
        return true;
      }
      rest.finish(now);
      return false;
    }
    if (!rest.due(now) || interactions.switching(character) || idle.exit
      || interactionMode() !== 'normal' || headphones.isTransitioning() || pendingExit
      || headRubGesture || cheekPinchGesture || pendingKeyTap) return false;
    if (idle.active) {
      beginIdleExit(now);
    } else if (headphones.requestTakeOffFor({ kind: 'restReminder' }, now)) {
      stopHeadRub();
      stopCheekPinch(true);
      clearInput(true, true);
      updateSceneLabel();
    } else {
      rest.begin('rubbing', now);
      stopCheekPinch(true);
      clearInput(true, true);
      startIdle('cheekRub', now, true);
      scheduleIdleTick(now);
    }
    scheduleMotion();
    return true;
  }

  restButton.addEventListener('click', () => {
    if ((rest.current?.phase !== 'rubbing' && rest.current?.phase !== 'vector') || rest.current.respondBy === null) return;
    const now = performance.now();
    dismissRestReminder(now, now < rest.current.respondBy);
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
    paws.clearGaze();
    finishKeyTap(false);
    clearKeyProjections();
    clearMouseClickEffects();
    paws.resetHands();
    scheduleMotion();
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
    if (rest.current || vectorPointerGesture || controller.isPointerActive || inputs.size || hasHeldMouseButton()) return;
    // Manual actions finish first. A higher priority idle may replace a looping idle.
    if (controller.isAnimating && (controller.isTimelineLocked || controller.activeTimelineActionId !== vectorIdle?.action.id)) return;
    const binding = actionRegistry.pickIdleAction(now - idle.lastActivityAt);
    if (binding && binding !== vectorIdle) {
      vectorIdle = binding;
      const { action } = binding;
      const behavior = action.behavior;
      startVectorAction(binding.loop && isTimelineBehavior(behavior)
        ? { ...action, behavior: { ...behavior, loop: true } } : action, now);
    } else if (!controller.isAnimating) {
      const picked = actionRegistry.tryPickRandomAction(now, idle.lastActivityAt, Math.random);
      startVectorAction(picked?.action, now, 'random');
    }
  }

  function nextIdleWaitMs(now: number): number {
    if (activeVectorRuntime) {
      const blink = activeVectorRuntime.nextBlinkDelay(runtimeHost.memberId, now);
      if (peerMode) return blink;
      if (rest.current) return Math.min(blink, reducedMotion.matches ? Infinity : restReminderTitleFrameMs);
      if (vectorPointerGesture || inputs.size || hasHeldMouseButton()) return blink;
      const elapsed = now - idle.lastActivityAt;
      const next = actionRegistry.index.idle.find(entry => entry.afterMs > elapsed);
      const idleDue = actionRegistry.pickIdleAction(elapsed) !== vectorIdle ? 0 : (next?.afterMs ?? Infinity) - elapsed;
      return Math.min(blink, idleDue, actionRegistry.nextRandomCheckAt(now, idle.lastActivityAt) - now);
    }
    return idle.nextWaitMs(now, actionRegistry);
  }

  function startIdle(kind: IdleKind, now: number, manual = false, aiRequest?: ShortIdleKind, elapsed = 0): void {
    const locked = !rest.current && isShortIdle(kind) && requiresCompletion(actionRegistry.getAction(kind));
    // 不可打断的随机动作会屏蔽松键事件，先清空此前按住的键和鼠标。
    if (locked && !manual) {
      stopCheekPinch(true);
      clearInput(true, true);
    }
    idle.start(kind, now - elapsed, locked ? 'locked' : manual ? 'manual' : 'normal', aiRequest);
    if (kind === 'fishing' || kind === 'phone') rest.onLongIdle(now);
    if (!peerMode) {
      if (!manual && kind === 'sleep') sendIdle(0);
      else sendAnim(kind, true, manual ? idle.manualDuration(kind) : undefined);
    }
    clearKeyProjections();
    clearMouseClickEffects();
    updateSceneLabel();
    status.textContent = rest.current?.phase === 'rubbing' ? restReminderAnnouncement : `${character}${idleDescription(kind)}`;
  }

  function beginIdleExit(now: number, queueSleep = false, keepMode = true): void {
    if (!idle.active) return;
    if (!peerMode) {
      if (idle.active.mode !== 'manual' && idle.active.kind === 'sleep') sendIdle(null);
      else sendAnim(idle.active.kind, false);
    }
    const previousText = `${character}${idleDescription(idle.active.kind)}`;
    idle.leave(now, character, queueSleep, keepMode);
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
    if (isHidden() || entranceStartedAt !== null || exitStartedAt !== null
      || teamSession !== null || pendingPartnerHelp) return;

    if (activeVectorRuntime) {
      // While a timeline is playing drawFrame evaluates new deadlines itself.
      if (!vectorHandoff && !activeVectorRuntime.controller.isAnimating) armIdleTimer(now, nextIdleWaitMs(now));
      return;
    }
    if (!idle.active) {
      if (peerMode || idle.pendingSleep || idle.exit) return;
      armIdleTimer(now, nextIdleWaitMs(now));
      return;
    }

    // Leave pose deadlines and the end of each action on their original clock.
    if (rest.current?.phase === 'rubbing') {
      const interval = paceMotion ? idleInterval(deskIdleFrameMs, false, lowPowerMode) : deskIdleFrameMs;
      const elapsed = now - idle.active.startedAt;
      const titleWait = reducedMotion.matches ? Infinity : restReminderTitleFrameMs - elapsed % restReminderTitleFrameMs;
      const nextFrameAt = now + Math.min(interval, titleWait);
      const time = performance.now();
      armIdleTimer(time, nextFrameAt - time);
      return;
    }

    const tick = idle.nextTick(now, character, headphones.isWearingEarPods(), paceMotion, lowPowerMode);
    if (tick.type === 'exit') {
      beginIdleExit(now, tick.sleep);
      scheduleMotion();
      return;
    }
    if (tick.animate) scheduleMotion();
    armIdleTimer(now, reducedMotion.matches && idle.active.kind === 'cellExperiment' && !tick.animate ? 1000 : tick.delay);
  }

  function syncMusicMonitor(): void {
    if (peerMode) return;
    music.monitor(headphones.phase === 'wearing' && headphones.desired
      && !isHidden() && !activeVectorRuntime && !pendingExit && exitStartedAt === null);
  }

  function render(): void {
    // Settings and resize events can still arrive after the caches are released.
    if (isHidden() && exitStartedAt === null && !pendingExit) return;
    music.beginFrame();
    drawFrame();
    syncMusicMonitor();
    if (!pendingExit && exitStartedAt === null) reminders.paint(ctx, sceneToCanvas, sceneTop, passThroughHovered);
    // Continuous motion owns the redraw until its final frame.
    if (previousTime === 0) music.schedule(lowPowerMode);
    syncPassThroughHover();
    if (nativePresenter) {
      if (canvasProjections.length) {
        ctx.save();
        ctx.setTransform(sceneToCanvas);
        drawCanvasKeyProjections(ctx, canvasProjections, performance.now());
        ctx.restore();
      }
      // Replace the entire visible bitmap, including transparent pixels.
      displayContext.drawImage(nativePresenter.buffer, 0, 0);
      queueNativeFrame();
    }
  }

  function queueNativeFrame(): void {
    nativePresenter?.queue(isHidden, () => sceneOpacity);
  }

  function clearScene(): void {
    ctx.setTransform(sceneToCanvas);
    ctx.clearRect(0, -sceneTop, scene.width, scene.height + sceneTop);
  }

  function drawFrame(): void {
    const yaw = drawFrameBody();
    if (hat !== 'none' && !activeVectorRuntime) {
      const head = hitRegions.find(region => region.id === 'head');
      if (head) drawHat(ctx, hat, yaw, head.hatSpace ?? head);
    }
    // 时间线动作在这一帧里自然播完时，在这里补发 off（主窗才会发帧）。
    syncVectorAction();
  }

  // 只有转头和正面摸鱼需要覆盖帽子的默认朝向。
  function drawFrameBody(): number | undefined {
    const now = performance.now();
    holdUntil = 0;
    if (nativePresenter) ctx.reset?.();
    clearScene();

    const memberAccessories = (memberId: string) =>
      activeVectorRuntime ? accessories.forMember(runtimeHost.packId, memberId) : null;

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
      const facing = paws.facing;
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
        idle.lastActivityAt = now;
      }
      advanceRestReminder(now);
      updateVectorActions(now);
      hitRegions = runtimeHost.draw(ctx, buildFrame({ facing, cleanFrame: true }));
      // The vector controller retires a completed timeline while drawing its last frame.
      if (!activeVectorRuntime.controller.isAnimating) {
        const pending = interactions.takeVector();
        if (pending?.type === 'member') switchVectorMember(pending.id, now);
        else if (pending) triggerInteraction(pending.id);
      }
      if (rest.current?.phase === 'vector') {
        drawRestReminderTitle(ctx, now - rest.current.startedAt, reducedMotion.matches);
        if (rest.current.respondBy !== null) {
          drawRestReminderButton(ctx, restButton, reducedMotion.matches, now - rest.current.respondBy + restReminderResponseMs);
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
    interactions.notifyArrival(character);
    // Sweat already keeps animation frames running throughout its fade.
    if (sweat && now - sweat.lastPressAt >= rapidKeyGapMs + sweatFadeMs) sweat = null;
    const sweatMotion = sweat && {
      elapsedMs: now - sweat.startedAt,
      opacity: 1 - Math.min(1, Math.max(0, (now - sweat.lastPressAt - rapidKeyGapMs) / sweatFadeMs)),
    };
    let fishing = idle.fishingMotionAt(now);
    let deskIdle = idle.deskPoseAt(now, character);
    // 退场或角色交接结束后先执行最后一次点播，避免在两个动作之间戴回耳机或吞掉交班途中的点击。
    if (!idle.active && !idle.exit && !headphones.isTransitioning() && !interactions.switching(character)) {
      const kind = pendingPartnerHelp ? 'partnerHelp' : interactions.takeBuiltin(character, actionRegistry);
      if (kind === 'partnerHelp') {
        pendingPartnerHelp = false;
        if (!startPartnerHelpSession(now)) syncTeamActive();
      } else if (kind) {
        idle.lastActivityAt = now;
        if (requestStartIdle(kind, now, true)) {
          scheduleIdleTick(now);
          fishing = idle.fishingMotionAt(now);
          deskIdle = idle.deskPoseAt(now, character);
        }
      }
    }
    if (!headphones.isTransitioning() && advanceRestReminder(now)) {
      fishing = idle.fishingMotionAt(now);
      deskIdle = idle.deskPoseAt(now, character);
    }
    if (!headphones.isTransitioning() && !peerMode && !fishing && !deskIdle && !idle.active
      && idle.pendingSleep && !interactions.handoff && !isHidden()) {
      if (requestStartIdle('sleep', now, false)) {
        deskIdle = idle.deskPoseAt(now, character);
        scheduleIdleTick(now);
      }
    }
    if (deskIdle?.kind === 'headStack' && headphones.isVisiblyWorn()) {
      const fallen = headphones.isWearingEarPods()
        ? deskIdle.pose.impactMs >= earPodsFallMs : deskIdle.pose.swatMs >= headphoneFlightMs;
      if (fallen) headphones.resetToOff();
    }
    const teamSnapshot = teamSession?.advance(
      now,
      Boolean(left.pose || right.pose || depths.size > 0 || hasHeldMouseButton() || mouseIdleTimer !== undefined),
      idle.lastActivityAt,
    );
    if (teamSnapshot && teamSnapshot.description !== teamDescription) {
      teamDescription = teamSnapshot.description;
      updateSceneLabel();
    }
    if (teamSession && !teamSnapshot) {
      const queued = pendingAiAfterTeam;
      endTeam(now);
      if (queued && !isHidden() && exitStartedAt === null && !pendingExit && startSoloAiAction(queued, now)) {
        deskIdle = idle.deskPoseAt(now, character);
        scheduleMotion();
      }
    } else if (teamSession) {
      syncTeamActive();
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
      return;
    }
    if (teamSession && teamSnapshot) {
      fishingFrameVisible = false;
      hitRegions = runtimeHost.draw(ctx, buildFrame({ collaboration: teamSnapshot, cleanFrame: true }));
      holdUntil = teamSnapshot.holdUntil;
      return;
    }
    const amount = isFishingVisible(fishing) ? fishing.amount : 0;
    const facing = paws.facing;
    const pinkMouse = runtimeHost.deviceTheme.mouse === 'pink';
    if (interactions.handoff) {
      fishingFrameVisible = false;
      const elapsed = now - interactions.handoff.startedAt;
      const transition = {
        kind: 'handoff' as const,
        fromMemberId: runtimeHost.memberId,
        toMemberId: legacyCharacterToRef(interactions.handoff.to).memberId,
        elapsedMs: elapsed,
      };
      hitRegions = runtimeHost.draw(ctx, buildFrame({ facing, transition }));
      holdUntil = interactions.handoff.startedAt + runtimeHost.transitionHoldUntil(transition);
      return;
    }
    if (cheekPinch.amount > 0) {
      fishingFrameVisible = false;
      hitRegions = runtimeHost.draw(ctx, buildFrame({ sweat: sweatMotion, cheekPinch }));
      return;
    }
    fishingFrameVisible = amount >= fishingHandoff;
    if (deskIdle?.kind === 'makeup') {
      hitRegions = runtimeHost.draw(ctx, buildFrame({ sweat: sweatMotion, deskIdle }));
      return;
    }
    if (deskIdle?.kind === 'cheekRub') {
      const reminder = rest.current;
      const exit = reminder?.phase === 'closing' && idle.exit?.kind === 'desk' && idle.exit.from.kind === 'cheekRub'
        ? { elapsed: now - idle.exit.at, duration: cheekRubExitDuration(idle.exit.from.pose) }
        : null;
      const offset = reminder?.phase === 'rubbing' ? restReminderSceneOffset
        : exit ? restReminderSceneOffset * (1 - smoothStep(exit.elapsed / exit.duration)) : 0;
      hitRegions = runtimeHost.draw(ctx, buildFrame({ sweat: sweatMotion, deskIdle, sceneOffsetY: offset }));
      if (reminder?.phase === 'rubbing' && idle.active) {
        drawRestReminderTitle(ctx, now - idle.active.startedAt, reducedMotion.matches);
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
      return;
    }
    if (!fishing || amount === 0) {
      // Music never counts as input or extends a typing/idle deadline. Active
      // interactions already redraw at their own cadence and supersede this timer.
      const canSway = headphones.phase === 'wearing'
        && !deskIdle && !idle.active && !idle.exit && !headRub.amount && !idle.pendingSleep;
      const pose = canSway ? music.pose(now, character, paws.typingReady, paws.mouseSwing, sweatMotion?.opacity ?? 0) : undefined;
      hitRegions = runtimeHost.draw(ctx, buildFrame({ sweat: sweatMotion, deskIdle, cleanFrame: true, music: pose }));
      drawMouseClickEffects(ctx, mouseClickEffects, pinkMouse, now, scene.width);
      if (!deskIdle && !headRub.amount) return Math.max(-1, Math.min(1, typingGaze.x / 10 - 1));
      return;
    }

    hitRegions = runtimeHost.draw(ctx, buildFrame({
      sweat: sweatMotion,
      fishing: { amount, elapsedMs: fishing.elapsedMs, exiting: idle.exit?.kind === 'fishing' },
    }));
    if (fishingFrameVisible) return 0;
    drawMouseClickEffects(ctx, mouseClickEffects, pinkMouse, now, scene.width);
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
      : interactions.handoff ? `${character}正在交接给${interactions.handoff.to}`
      : teamSession ? `${character}${teamDescription}`
      : headphones.phase === 'puttingOn' ? `${character}正在戴上耳机`
      : headphones.phase === 'takingOff' ? `${character}正在摘下耳机`
      : cheekPinchGesture ? `${character}正在被捏脸`
      : idle.active === null && music.active && headphones.phase === 'wearing' ? `${character}正在听歌`
      : idle.active === null
        ? (headphones.isVisiblyWorn() ? `${character}戴着耳机坐在键盘和鼠标前` : `${character}坐在键盘和鼠标前`)
        : `${character}${idleDescription(idle.active.kind)}`;
    canvas.setAttribute('aria-label', label);
  }

  // 出场动画只在这里结束：播完、切换角色或窗口隐藏时。
  function endEntrance(now = performance.now()): void {
    if (entranceStartedAt === null) return;
    if (!peerMode) sendAnim('entrance', false);
    entranceStartedAt = null;
    idle.lastActivityAt = now;
    updateSceneLabel();
  }

  function syncTeamActive(): void {
    const active = pendingPartnerHelp
      || (teamSession !== null && !teamSession.isStopping && !teamSession.isFinishing);
    const present = pendingPartnerHelp || teamSession !== null;
    if (reportedTeamActive === active && reportedPartnerPresent === present) return;
    reportedTeamActive = active;
    reportedPartnerPresent = present;
    void tauri?.core.invoke('set_pet_team_active', { active, partnerPresent: present }).catch(() => {});
  }

  function startPartnerHelpSession(now: number): boolean {
    const session = runtimeHost.startCollaboration('partnerHelp', now);
    if (!session) return false;
    teamSession = session;
    teamSource = 'manual';
    pendingAiAfterTeam = null;
    scheduleIdleTick(now);
    syncTeamActive();
    return true;
  }

  function endTeam(now = performance.now()): void {
    pendingPartnerHelp = false;
    if (!teamSession) {
      syncTeamActive();
      return;
    }
    teamSession = null;
    teamSource = null;
    // Hiding or switching the pet can skip the animated exit.
    runtimeHost.releaseLayers(false);
    teamDescription = '';
    pendingAiAfterTeam = null;
    idle.lastActivityAt = now;
    updateSceneLabel();
    syncTeamActive();
  }

  function updateCharacterSwitch(now: number): void {
    if (!interactions.switching(character)) return;
    const arrived = interactions.finishHandoff(now);
    if (arrived) {
      character = arrived;
      syncActiveMember(legacyCharacterToRef(character).memberId);
      updateSceneLabel();
      status.textContent = `已选择${character}`;
    }
    // 快速切回时先完成当前交接，再按最后一次选择继续。
    if (!interactions.handoff && interactions.selected !== character && !idle.deskPoseAt(now, character)
      && !isFishingVisible(idle.fishingMotionAt(now))) {
      const targetMemberId = legacyCharacterToRef(interactions.selected).memberId;
      const handoffPlan = actionRegistry.planHandoff(runtimeHost.memberId, targetMemberId);
      if (!handoffPlan.animate) {
        headphones.resetToOff(true);
        character = interactions.selected;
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
      interactions.beginHandoff(now, handoffPlan.durationMs);
      updateSceneLabel();
      status.textContent = `正在切换到${interactions.selected}`;
    }
  }

  function isHeadphonePutOnBlocked(replaceIdle = false, replaceTeam = false): boolean {
    return (
      isHidden()
      || exitStartedAt !== null
      || pendingExit
      || entranceStartedAt !== null
      || (teamSession !== null && !replaceTeam)
      || activeVectorRuntime !== null
      || interactions.switching(character)
      || rest.current !== null
      || idle.pendingSleep
      || (idle.active !== null && !replaceIdle)
      || idle.exit !== null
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
    if (aiRequest && idle.active?.kind === 'sleep') sendIdle(null);
    startIdle(kind, now, manual, aiRequest);
    return true;
  }

  function applyAccessoryPreferences(prefs: PetPreferences): void {
    if (peerMode) return;
    const nextHat = resolveHatPreference(prefs, prefs.accessories ?? {});
    const hatChanged = nextHat !== hat;
    hat = nextHat;
    if (hatChanged && hat !== 'none') void loadHats().then(render).catch(console.error);
    const effect = accessories.update(prefs, !!activeVectorRuntime, interactionMode() === 'locked' || !!teamSession,
      exitStartedAt !== null || pendingExit);
    if (effect === 'redraw' || (effect === 'none' && hatChanged)) { updateSceneLabel(); return render(); }
    if (effect === 'none') return;
    const { enabled } = effect;
    const now = performance.now();
    if (idle.active && !rest.current && !actionRequiresHeadphonesOff(idle.active.kind)) {
      // 玩手机时已超过长待机阈值，换耳机后重新计时，避免立即轮换到钓鱼。
      if (idle.active.kind === 'phone') idle.lastActivityAt = now;
      idle.reset();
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
    if (readyAction?.kind !== 'idle' || isHidden() || exitStartedAt !== null || pendingExit
      || interactions.switching(character) || rest.current
      || teamSession !== null || pendingPartnerHelp) return;
    if (readyAction.manual) {
      stopCheekPinch(true);
      // resetInput would synchronously render again before startIdle establishes the blocker.
      clearInput(true, true);
      idle.reset();
      idle.lastActivityAt = now;
    }
    startIdle(readyAction.idleKind, now, readyAction.manual, undefined, readyAction.elapsed);
    // 自动待机（没带 ms）在对端链路上是 null，不能拿它当「0 毫秒」立刻收尾。
    if (typeof readyAction.ms === 'number' && readyAction.ms > 0 && idle.active) {
      idle.active.until = now + readyAction.ms;
    }
    scheduleIdleTick(now);
    scheduleMotion();
  }

  function updateIdleScene(): void {
    window.clearTimeout(idleTimer);
    idleTimer = undefined;
    idleTimerAt = Infinity;
    if (isHidden() || entranceStartedAt !== null || exitStartedAt !== null || pendingExit
      || teamSession !== null || pendingPartnerHelp) return;

    const now = performance.now();
    if (activeVectorRuntime) {
      render();
      scheduleIdleTick(performance.now());
      return;
    }
    if (headphones.isTransitioning() && !idle.active) {
      scheduleMotion();
      return;
    }
    if (idle.active === null) {
      if (peerMode) return render();
      if (idle.pendingSleep || idle.exit) {
        scheduleMotion();
        return;
      }
      if (advanceRestReminder(now)) {
        render();
        return;
      }
      // 移动鼠标时只记录时间，等到原来的定时器到期再按最新活动时间计算下一步。
      const due = idle.pickDue(now, actionRegistry, music.active);
      if (!due) {
        scheduleIdleTick(now);
        return;
      }
      requestStartIdle(due, now);
    }
    render();
    scheduleIdleTick(now);
  }

  function interactionMode(): InteractionMode {
    if (activeVectorRuntime) return activeVectorRuntime.controller.isTimelineLocked ? 'locked' : 'normal';
    return idle.mode;
  }

  function stopAiAction(): void {
    if (!idle.active?.aiRequest) return;
    const now = performance.now();
    beginIdleExit(now);
    idle.reset();
    scheduleIdleTick(now);
    if (!isHidden()) render();
    scheduleMotion();
  }

  function startSoloAiAction(requested: string, now: number, replaceTeam = false): boolean {
    const slot = isAiAction(requested) ? requested : undefined;
    if (slot && isTeamAction(slot)) return false;
    const kind = slot ? resolveAiAction(slot) : requested;
    if (!kind || !isShortIdle(kind)) return false;
    const current = idle.active?.aiRequest;
    const wakeIdle = idle.active?.mode === 'normal' && !isShortIdle(idle.active.kind);
    const replaceIdle = wakeIdle || current !== undefined;
    if (reducedMotion.matches || lowPowerMode || !inputEnabled || isHeadphonePutOnBlocked(replaceIdle, replaceTeam)
      || isInteractionBlocked() || music.active || pendingKeyTap || headRub.amount
      || inputs.size || paws.typingReady || paws.mouseSwing || hasHeldMouseButton()
      || (headphones.isVisiblyWorn() && actionRequiresHeadphonesOff(kind))) return false;
    if (current) {
      if (current === requested || slot === 'aiThink') return false;
      if (slot === 'aiType' && isAiAction(current) && current !== 'aiThink') return false;
    }
    if (!isAiAction(kind)) {
      const binding = actionRegistry.findMenuAction(kind);
      if (!binding || requiresCompletion(binding.action)) return false;
    }
    if (replaceTeam) endTeam(now);
    if (!requestStartIdle(kind, now, false, slot ?? kind)) return false;
    if (wakeIdle) idle.lastActivityAt = now;
    scheduleIdleTick(now);
    return true;
  }

  // Track the requested slot separately from the actual idle. An approval can
  // interrupt an automatic fallback, but never the same action chosen manually.
  function playAiAction(event: Event): void {
    const requested: unknown = (event as CustomEvent).detail;
    if (typeof requested !== 'string') return;
    const slot = isAiAction(requested) ? requested : undefined;
    const team = slot !== undefined && isTeamAction(slot);
    if (team !== (event.type === 'pet-ai-team-action') || (!team && activeVectorRuntime)) return;
    const now = performance.now();
    if (team) {
      if (reducedMotion.matches || lowPowerMode || !inputEnabled || isHidden() || pendingExit || pendingPartnerHelp
        || exitStartedAt !== null || entranceStartedAt !== null || interactions.switching(character) || headphones.isTransitioning()) return;
      if (!teamSession || teamSession.isStopping) {
        if (rest.current !== null || music.active || isInteractionBlocked() || headRub.amount
          || cheekPinch.amount || pendingKeyTap || (idle.active && idle.active.mode !== 'normal')) return;
        const session = runtimeHost.startCollaboration(requested, now);
        if (!session) return;
        if (idle.active) beginIdleExit(now);
        idle.reset();
        clearKeyProjections();
        clearMouseClickEffects();
        teamSession = session;
        teamSource = 'ai';
        pendingAiAfterTeam = null;
        scheduleIdleTick(now);
        syncTeamActive();
      } else if (!teamSession.request(requested, now)) return;
      else syncTeamActive();
      event.preventDefault();
      render();
      scheduleMotion();
      return;
    }
    if (teamSession) {
      const isApproval = event instanceof AiReactionEvent && event.kind === 'attention';
      if (teamSession.isStopping || teamSession.isFinishing) {
        if (event.type === 'pet-ai-result' || isApproval) {
          pendingAiAfterTeam = requested;
        }
      } else if (isApproval) {
        // Keep a supported approval in the pair. Validate a custom solo choice before replacing it.
        if (teamSession.request(requested, now) || startSoloAiAction(requested, now, true)) {
          render();
          scheduleMotion();
        }
      }
      return;
    }
    if (startSoloAiAction(requested, now)) {
      render();
      scheduleMotion();
    }
  }

  if (petWindow && !peerMode) {
    canvas.addEventListener('pet-ai-action', playAiAction);
    canvas.addEventListener('pet-ai-result', playAiAction);
    canvas.addEventListener('pet-ai-team-action', playAiAction);
    canvas.addEventListener('pet-ai-stop', () => {
      pendingAiAfterTeam = null;
      if (teamSession) {
        teamSession.clearAttention();
        render();
      }
      stopAiAction();
    });
    canvas.addEventListener('pet-ai-team-stop', (event) => {
      if (teamSession && teamSource === 'ai') {
        if ((event as CustomEvent).detail?.reason === 'disabled') endTeam();
        else {
          teamSession.stop(performance.now());
          syncTeamActive();
        }
        render();
        scheduleMotion();
      }
    });
    reducedMotion.addEventListener('change', () => {
      if (reducedMotion.matches) stopAiReactions();
    });
  }

  function triggerPartnerHelp(start: boolean): void {
    const now = performance.now();
    if (!start) {
      const wasPending = pendingPartnerHelp;
      pendingPartnerHelp = false;
      let changed = wasPending;
      if (teamSession && !teamSession.isStopping) {
        teamSession.stop(now);
        changed = true;
      }
      syncTeamActive();
      if (wasPending && !teamSession) scheduleIdleTick(now);
      if (changed) {
        render();
        scheduleMotion();
      }
      return;
    }
    if (exitStartedAt !== null || pendingExit || isHidden() || activeVectorRuntime || vectorPointerGesture) return;
    if (pendingPartnerHelp || (teamSession && !teamSession.isStopping && !teamSession.isFinishing)) return;
    if (interactions.switching(character) || interactionMode() === 'locked') {
      // Share the menu queue without pausing the current action's completion timer.
      interactions.deferAction('partnerHelp');
      return;
    }
    endEntrance(now);
    if (teamSession) endTeam(now);
    rest.finish(now);
    idle.lastActivityAt = now;
    stopHeadRub();
    stopCheekPinch(true);
    clearInput(true, true);
    interactions.clearQueue();
    headphones.cancelPendingIdle(now);
    // 帮忙不会覆盖联机动作快照，先通知好友结束上一段动画。
    beginIdleExit(now, false, false);
    idle.reset();
    if (headphones.isTransitioning()) {
      pendingPartnerHelp = true;
      scheduleIdleTick(now);
      syncTeamActive();
      updateSceneLabel();
    } else if (!startPartnerHelpSession(now)) {
      return;
    }
    render();
    scheduleMotion();
  }

  function triggerInteraction(kind: string): void {
    if (exitStartedAt !== null || pendingExit || isHidden()
      || vectorPointerGesture) return;
    if ((teamSession !== null || pendingPartnerHelp)
      && (kind === 'headStack' || kind === 'cheekKiss' || kind === 'nuzzle')) return;
    const handoff = activeVectorRuntime ? !!vectorHandoff : interactions.switching(character);
    if (!activeVectorRuntime && handoff && !isShortIdle(kind)) return;
    const binding = interactions.request(kind, actionRegistry, handoff, interactionMode() === 'locked');
    if (!binding) {
      if (activeVectorRuntime || handoff || (!isMenuIdle(kind) && !(isAiAction(kind) && aiAnimations[kind]))) return;
      if (interactionMode() === 'locked') {
        interactions.deferAction(kind);
        return;
      }
    }
    const now = performance.now();
    endEntrance(now);
    endTeam(now);
    rest.finish(now);
    idle.lastActivityAt = now;
    if (activeVectorRuntime) {
      vectorIdle = undefined;
      startVectorAction(binding?.action, now, 'menu');
      return;
    }
    if (!isShortIdle(kind) && !isMenuIdle(kind)) return;
    if (idle.active?.kind === 'sleep' && idle.active.mode !== 'manual') sendIdle(null);
    stopHeadRub();
    stopCheekPinch(true);
    clearInput(true, true);
    const compatible = !actionRequiresHeadphonesOff(kind);
    interactions.clearQueue();
    if (compatible) headphones.cancelPendingIdle(now);
    idle.reset();
    // The accessory owns the canvas until its final frame. Start the menu clock only then.
    if (compatible && headphones.isTransitioning()) {
      interactions.deferAction(kind);
      updateSceneLabel();
    } else if (requestStartIdle(kind, now, true)) {
      scheduleIdleTick(now);
    }
    render();
    scheduleMotion();
  }

  if (!unwatchTeam) bindTeamEvents();

  // 全局移动、滚轮及松键都不能结束离开状态。摘耳机期间也允许取消。
  function awayKind() {
    const pending = headphones.pending;
    const kind = pending?.kind === 'idle' && pending.manual ? pending.idleKind
      : idle.active?.mode === 'manual' ? idle.active.kind : null;
    return isAway(kind) ? kind : null;
  }

  function finishAway(): boolean {
    if (peerMode || !awayKind()) return false;
    const now = performance.now();
    if (headphones.pending?.kind === 'idle') headphones.cancelPendingIdle(now);
    else beginIdleExit(now, false, false);
    idle.lastActivityAt = now;
    rest.restart(now);
    scheduleIdleTick(now);
    updateSceneLabel();
    scheduleMotion();
    return true;
  }

  /** 菜单长动作共用入场、摘耳机和联机同步。 */
  function triggerMenuInteraction(requested: string): void {
    if (requested === awayKind() && finishAway()) return;
    if (isMenuIdle(requested) || (isShortIdle(requested) && actionRegistry.findMenuAction(requested))) {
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
    idle.lastActivityAt = now;
    // 锁定动作（不可打断的随机动作 / 时间线动作）期间按键不打断。
    if (idle.active?.mode === 'locked') return;
    if (!peerMode && idle.active) {
      if (idle.active.mode !== 'manual' && idle.active.kind === 'sleep') sendIdle(null);
      else sendAnim(idle.active.kind, false);
    }
    idle.reset();
    fishingFrameVisible = false;
    updateSceneLabel();
    scheduleIdleTick(now);
  }

  function wakeFromIdle(reason: 'input' | 'handoff' | 'cancel' = 'input'): void {
    const now = performance.now();
    idle.lastActivityAt = now;
    if (reason === 'input' && headphones.cancelAutoPending(now)) {
      updateSceneLabel();
      scheduleMotion();
    }
    if (reason === 'input' && interactionMode() !== 'normal') return;
    if (reason !== 'input') {
      interactions.clearQueue();
    }
    if (reason === 'handoff' && interactionMode() === 'locked') return;
    idle.cancelSleep();
    if (idle.active !== null) {
      beginIdleExit(now, false, false);
      scheduleIdleTick(now);
      scheduleMotion();
      return;
    }
    if (!idle.exit && idleTimer !== undefined && idleTimerAt > now + nextIdleWaitMs(now)) {
      scheduleIdleTick(now);
    }
  }

  function selectCharacter(next: Character): void {
    if (interactions.selected === next) return;
    endEntrance();
    endTeam();
    rest.finish(performance.now());
    wakeFromIdle('handoff');
    if (stopHeadRub()) scheduleMotion();
    if (stopCheekPinch(true)) scheduleMotion();
    finishKeyTap(false);
    canvas.classList.remove('head-rub-hover');
    interactions.selected = next;
    clearKeyProjections();
    clearMouseClickEffects();
    render();
    if (interactions.handoff || headphones.isTransitioning()) scheduleMotion();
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
    if (nativePresenter) {
      nativePresenter.resize(width, height);
      // Assigning canvas width or height resets the display context state.
      displayContext.globalCompositeOperation = 'copy';
    }
    lastHoverCheckAt = -Infinity;
    render();
  }

  function updateScene(seconds: number, immediate = false): boolean {
    const pawsMoving = paws.updatePaws(seconds, immediate, mouseIdleTimer !== undefined, !!headRubGesture || !!cheekPinchGesture);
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
    const keysMoving = advanceKeyMotions(motions, inputs.size, seconds);
    const mouseButtonsMoving = advanceMouseButtons(mouseButtons, seconds);

    const handsMoving = updateScene(seconds);
    const glidingMouse = glideMouse(seconds);
    const idleEntering = !isHidden() && idle.entering(time, character, headphones.isWearingEarPods());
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
        || (!isHidden() && (interacting || idle.exit || idleEntering || idle.pendingSleep || interactions.handoff
          || vectorHandoff || entranceStartedAt !== null || teamSession !== null || headphones.isTransitioning()));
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
        music.schedule(lowPowerMode);
        scheduleTypingIdle();
        if (!idle.active && !idle.exit && !idle.pendingSleep && !headphones.isTransitioning()) {
          scheduleIdleTick(performance.now());
        }
      }
    }
  }

  function cancelMotion(): void {
    window.clearTimeout(heldFrameTimer);
    heldFrameTimer = undefined;
    if (frameId !== null) {
      if (frameByTimer) window.clearTimeout(frameId);
      else cancelAnimationFrame(frameId);
    }
    frameId = null;
    previousTime = 0;
  }

  function finishMotion(): void {
    cancelMotion();
    updateScene(0, true);
    const idleEntering = !isHidden() && idle.entering(performance.now(), character, headphones.isWearingEarPods());
    if ((!isHidden() && (canvasProjections.length || mouseClickEffects.length || idle.exit || idleEntering
      || idle.pendingSleep || interactions.handoff || vectorHandoff || entranceStartedAt !== null
      || teamSession !== null || headphones.isTransitioning() || activeVectorRuntime?.controller.isAnimating))
      || exitStartedAt !== null || pendingExit) {
      scheduleMotion();
    }
  }

  function scheduleMotion(): void {
    if (isHidden() && exitStartedAt === null && !pendingExit) return;
    if (heldFrameTimer !== undefined) cancelMotion();
    if (frameId === null) {
      if (previousTime === 0) cadence.reset();
      // WebKit 暂停隐页的 rAF。只在对方窗口有动画要画时用定时器接力。
      frameByTimer = peerMode && document.hidden;
      frameId = frameByTimer
        ? window.setTimeout(() => animate(performance.now()), lowPowerMode ? 34 : 17)
        : requestAnimationFrame(animate);
    }
  }

  function updateInput(motion: KeyMotion): void {
    status.textContent = `${character}${motion.holds > 0 ? '按下' : '松开'} ${motion.key.label} 键`;
    scheduleMotion();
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
    // Caps Lock 切换时可能没有配对的松开事件，只播放完整的一次敲击。
    if (key.code !== 'CapsLock' || source.startsWith('key:')) {
      inputs.set(source, motion);
      if (motion.holds++ > 0) {
        if (fromKeyboard) scheduleMotion();
        return;
      }
    }
    // 鼠标已经停下后再敲键，及时收回鼠标爪恢复双手打字；若正在同步晃动鼠标则保留握鼠。
    if (mouseIdleTimer !== undefined && !hasHeldMouseButton() && performance.now() - lastMouseMoveAt > activeMouseGraceMs) {
      resetPointer();
    }
    motion.lifting = motion.progress > repeatLiftProgress;
    motion.completingTap = true;
    paws.noteHandKey(key, mouseIdleTimer !== undefined);
    motions.delete(key);
    motions.set(key, motion);
    if (projectionEnabled && !fishingFrameVisible && !interactions.handoff && entranceStartedAt === null && teamSession === null) {
      if (nativePresenter?.isEnabled) {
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
      paws.noteHandKey(motion.key, mouseIdleTimer !== undefined);
      updateInput(motion);
    }
  }

  function preserveBrowserShortcut(event: KeyboardEvent): boolean {
    return event.code === 'Tab' || event.code === 'Escape' || event.metaKey || event.ctrlKey || event.altKey;
  }

  if (!peerMode) {
  function handleKeyDown(event: KeyboardEvent): void {
    if (!inputEnabled || exitStartedAt !== null || pendingExit) return;
    if (!event.repeat && !petMenuOpen && finishAway()) return;
    recordActivity();
    if (isInteractionBlocked()) return;
    if (event.target instanceof Element && header.contains(event.target)
      && (event.code === 'Space' || event.code === 'Enter' || event.code.startsWith('Arrow'))) return;
    const key = keyForCode(event.code, workstation.keyboardLayout);
    if (!key) return;
    if (!preserveBrowserShortcut(event)) event.preventDefault();
    if (event.repeat) return;
    const source = `key:${event.code}`;
    hold(source, key, true);
    if (isCapsLockToggle(event)) release(source);
  }

  // WebKit 在 macOS 上只在锁定大写时发 keydown、解除时发 keyup，不对应按键的按下和松开。
  // 两者都当作一次轻敲，否则爪子会停在 Caps 键上，直到再次切换或失焦。
  function isCapsLockToggle(event: KeyboardEvent): boolean {
    return macWindow && event.code === 'CapsLock';
  }

  window.addEventListener('keydown', handleKeyDown);

  window.addEventListener('keyup', (event) => {
    if (isCapsLockToggle(event)) {
      handleKeyDown(event);
      return;
    }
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
        if (!fishingFrameVisible && !interactions.handoff && entranceStartedAt === null && exitStartedAt === null && teamSession === null) {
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
    if (finishAway()) return;
    if (!inputEnabled || isInteractionBlocked()) {
      if (event.isPrimary) startPetDragging();
      return;
    }
    const point = scenePoint(event);
    const key = fishingFrameVisible || interactions.handoff || entranceStartedAt !== null || teamSession !== null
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
      if (event.isPrimary && event.pointerType === 'mouse' && canPinch && !idle.active && !idle.exit && isOnCheek(point)) {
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
      if (idle.active === null) status.textContent = '';
      finishMotion();
    }
  }

  let committedCharacter = character;
  const activation: ActivationCoordinator = new ActivationCoordinator({
    isHidden: () => isHidden(),
    getCurrentRef: () => runtimeHost.ref,
    getCurrentPackId: () => runtimeHost.packId,
    async prepareRuntime(selection, signal) {
      if (selection.packId === runtimeHost.packId) {
        const target = refToLegacyCharacter(selection);
        if (target) {
          await preloadBuiltinArtwork();
          if (signal.aborted || isHidden()) return null;
          selectCharacter(target);
          await interactions.waitForArrival(character, signal);
        }
        return null;
      }
      if (selection.packId === BUILTIN_PACK_ID) {
        await preloadBuiltinArtwork();
        const builtinRt = createBuiltinPackRuntime();
        return builtinRt;
      }
      if (!tauri) throw new Error('浏览器演示模式不支持加载外置角色包');
      const [payload, { createVectorPackRuntime }] = await Promise.all([
        tauri.core.invoke<ValidatedPackPayload>('load_character_pack', { packId: selection.packId }),
        import('./characters/vector/runtime'),
      ]);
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
    activationFailed(requestSeq, error) {
      void tauri?.core.invoke('cancel_character_activation', { requestSeq }).catch(console.error);
      if (!activeVectorRuntime) selectCharacter(committedCharacter);
      console.error('角色切换失败', error);
    },
    applyCommitted(selection, preparedRuntime, version) {
      const builtin = refToLegacyCharacter(selection);
      if (builtin) committedCharacter = builtin;
      // The visual handoff has already consumed its queued menu action.
      if (builtin && !preparedRuntime && character === builtin) return;
      endEntrance();
      endTeam();
      rest.finish(performance.now());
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
        interactions.reset(character);
        idle.reset();
        fishingFrameVisible = false;
        activeVectorRuntime?.controller.reset();
        runtimeHost.activateRuntime(preparedRuntime, selection.memberId);
        bindTeamEvents();
        activeVectorRuntime = isVectorRuntime(preparedRuntime) ? preparedRuntime : null;
        actionRegistry.bind(runtimeHost.runtime, runtimeHost.memberId);
        headphones.resetToOff(true);
        syncVectorAction();
        const legacy = refToLegacyCharacter(selection);
        if (legacy) {
          character = legacy;
          interactions.selected = legacy;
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
        if (selection.memberId !== runtimeHost.memberId) interactions.deferMember(selection.memberId);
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
        if (lowPowerMode) stopAiReactions();
        cadence.reset();
        music.reschedule(lowPowerMode);
        if (idle.active) scheduleIdleTick(performance.now());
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
        paws.resetHands();
        scheduleMotion();
      }
      if (isKeyboardLayout(payload.keyboardLayout)) {
        setKeyboardLayout(payload.keyboardLayout);
      }
      setProjectionEnabled(payload.keyProjection);
      applyAccessoryPreferences(payload);
      rest.updatePreferences(payload.restReminder);
      if (!payload.restReminder?.enabled) dismissRestReminder(performance.now(), false);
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
      if (!windowVisible) {
        interactions.clearQueue();
        stopAiAction();
      }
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
    void petWindow.listen('pet-menu-closed', () => { petMenuOpen = false; });
    void petWindow.listen<PetAction>('pet-input', ({ payload }) => {
      if (payload.kind === 'reset') {
        nativeMouse = false;
        if (!inputEnabled || exitStartedAt !== null || pendingExit) return;
        if (isHidden() || isInteractionBlocked()) clearInput(true, true);
        else resetInput(true, true);
        return;
      }
      if (!inputEnabled || isHidden() || exitStartedAt !== null || pendingExit) return;
      // 右键用于打开菜单，菜单里的点击和按键交给菜单处理，不能先退出再重新点播。
      if (!petMenuOpen && (payload.kind === 'key' || payload.kind === 'backgroundKey'
        || (payload.kind === 'mouseButton' && payload.button === 'left')) && payload.down && finishAway()) return;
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
          if (payload.code === 'CapsLock') release('key:CapsLock');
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
    void petWindow.listen<boolean>('pet-partner-help', ({ payload }) => {
      triggerPartnerHelp(Boolean(payload));
    });
    void petWindow.listen<{ kind?: string; ms?: number | null }>('peer-action', ({ payload }) => {
      // 对方在右键菜单里对我触发的动作（叠叠乐）：像本机点菜单一样演；startIdle 会广播 anim 给对方。
      if (payload?.kind === 'headStack' && !awayKind()) triggerInteraction('headStack');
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
      endTeam(now);
      rest.finish(now);
      wakeFromIdle('cancel');
      // 下班跳过退场。用取消时的姿势判断耳机是否已被拍落，避免重复摘下。
      const from = idle.exit?.kind === 'desk' ? idle.exit.from : null;
      if (from?.kind === 'headStack' && headphones.isVisiblyWorn()) {
        const contact = headphones.isWearingEarPods() ? from.pose.impactMs : from.pose.swatMs;
        if (contact >= 0) headphones.resetToOff();
      }
      idle.reset();
      stopHeadRub();
      stopCheekPinch(true);
      resetInput(true, true);
      clearKeyProjections();
      clearMouseClickEffects();
      rest.pause();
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
      paws.resetHands();
      clearTypingIdle();
      scheduleMotion();
    }
    setProjectionEnabled(prefs.keyProjection);
  }

  function setPeerCharacterInstant(next: Character): void {
    character = next;
    interactions.reset(next);
    syncActiveMember(legacyCharacterToRef(next).memberId);
    updateSceneLabel();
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
      if (nextOn && idle.active && !actionRequiresHeadphonesOff(idle.active.kind)) {
        // 和主窗 setHeadphonesEnabled 一致：打开耳机时收起可直接戴着演的动作（喝茶等），马上戴耳机。
        idle.reset();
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
  function applyPeerMusic(playing: boolean, first: boolean): void {
    music.syncPeer(playing, first);
  }

  /** 对端窗口切运行时（换外部包 / 切回内置）时，清掉上一个运行时留下的待机与过渡状态。 */
  function resetPeerRuntimeState(next: Character | null): void {
    window.clearTimeout(idleTimer);
    idleTimer = undefined;
    idleTimerAt = Infinity;
    idle.reset();
    vectorIdle = undefined;
    vectorHandoff = null;
    fishingFrameVisible = false;
    interactions.reset(next ?? character);
    if (headphones.pending?.kind === 'idle' || headphones.pending?.kind === 'exit') headphones.pending = null;
    if (next) {
      character = next;
      interactions.selected = next;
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
    } else if (next !== interactions.selected) {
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
      if (hatChanged) {
        hat = nextHat;
        if (hat !== 'none') void loadHats().then(render).catch(console.error);
      }
      const nextHeadphones = readPeerHeadphones(payload);
      if (nextHeadphones) applyPeerHeadphones(nextHeadphones, first);
      if (typeof payload.music === 'boolean') applyPeerMusic(payload.music, first);
      if (!first && (hatChanged || layoutChanged)) render();
    },
    builtin: applyPeerBuiltinCharacter,
    external(selection, fallback, pack, createVectorPackRuntime) {
      if (pack && createVectorPackRuntime) {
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
      // idle.lastActivityAt / 场景标签都不会收尾。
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
      idle.reset();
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

  function setPeerIdle(kind: string, on: boolean, ms?: number | null, elapsed?: number | null): void {
    if (!isMenuIdle(kind)) {
      if (!isShortIdle(kind) || (!isAiAction(kind) && !actionRegistry.findMenuAction(kind))) return;
    }
    const now = performance.now();
    if (on) {
      // Rust 的 anim 帧把缺省的 ms/elapsed 序列化成 null（不是 undefined）；先归一化，
      // 免得 null 被当成「有 ms」而在排队结束后算出 until = now 立刻收尾。
      const remainingMs = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : undefined;
      const manualNow = isAway(kind) || remainingMs !== undefined;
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
      // locked 的短动作（叠叠乐、揉脸等）也走这里 —— 以前只放行 manual，会把 idle.active
      // 置空又不重启，对端的动作直接丢了。
      if (idle.active?.kind === kind) {
        if (already > 0) idle.active.startedAt = now - already;
        if (manualNow && remainingMs !== undefined && idle.active.mode === 'manual') idle.active.until = now + remainingMs;
        scheduleIdleTick(now);
        scheduleMotion();
        return;
      }
      // 远端动作到来时收起正在演的动作，但不要像本机输入那样取消摘耳机排队。
      idle.lastActivityAt = now;
      if (idle.active !== null) beginIdleExit(now, false, false);
      idle.reset();
      updateSceneLabel();
      if (needsOff && headphones.requestTakeOffFor({ kind: 'idle', idleKind: kind, manual: manualNow, ms: remainingMs, elapsed: already }, now)) {
        updateSceneLabel();
        scheduleMotion();
        return;
      }
      startIdle(kind, now, manualNow, undefined, already);
      // ms 是剩余时长（state 回传 / 补帧带的）：短动作按 durationMs 自己算，长动作手动模式靠 until 收尾。
      if (manualNow && remainingMs !== undefined && idle.active) idle.active.until = now + remainingMs;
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
    if (idle.active?.kind === kind) {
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
    idle.reset();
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
    setPeerIdle(kind, on, payload.ms, payload.elapsed);
  }

  function applyPeerIdleState(elapsedMs: number | null): void {
    if (elapsedMs === null) {
      if (idle.active?.kind === 'sleep' && idle.active.mode !== 'manual') {
        beginIdleExit(performance.now());
        scheduleMotion();
      }
      return;
    }
    const now = performance.now();
    if (idle.active?.kind === 'sleep' && idle.active.mode !== 'manual') return;
    wakeFromIdle();
    idle.reset();
    const already = Math.max(0, elapsedMs);
    // 和主窗自动趴睡一致：趴睡要摘耳机，戴着时先摘完再睡（真实客户端会先发 off 状态，
    // 这里通常已经摘完；旧客户端/顺序颠倒时仍按同一展示规则排队）。
    if (headphones.requestTakeOffFor({ kind: 'idle', idleKind: 'sleep', manual: false, elapsed: already }, now)) {
      updateSceneLabel();
      scheduleMotion();
      return;
    }
    startIdle('sleep', now, false, undefined, already);
    scheduleIdleTick(now);
  }

  function setRemoteTouch(target: 'head' | 'cheek', x: number, y: number, on: boolean): void {
    const state = on ? { x, y, expires: performance.now() + touchTtlMs } : null;
    if (target === 'head') remoteRub = state;
    else remotePinch = state;
    scheduleMotion();
  }

  function playTouchFromMenu(kind: 'rub' | 'pinch' | 'headStack'): void {
    if (exitStartedAt !== null) return;
    if (kind === 'headStack') {
      // 对方离开时主窗会拒绝这次点播，本地也要保留同一段离开动画。
      if (awayKind()) return;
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
      // 切换桌面时保留正在等摘耳机的离开动作，恢复可见后由 advanceHeadphones 接手。
      if (headphones.isTransitioning() && !awayKind()) {
        headphones.finishTransition();
        updateSceneLabel();
      }
      if (rest.current) {
        const now = performance.now();
        beginIdleExit(now);
        idle.reset();
        rest.finish(now);
      }
      rest.pause();
      window.clearTimeout(idleTimer);
      idleTimer = undefined;
      idleTimerAt = Infinity;
      nativePresenter?.cancelTimer();
      endEntrance();
      endTeam();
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
    rest.resume();
    reminders.reveal();
    void activation.flushDeferredOnVisible().catch(console.error);
    // updateIdleScene paints an active idle animation itself.
    if (!idle.active || exitStartedAt !== null) render();
    updateIdleScene();
    if (interactions.handoff || vectorHandoff || activeVectorRuntime?.controller.isAnimating
      || idle.exit || idle.pendingSleep || exitStartedAt !== null || pendingExit || headphones.isTransitioning()) {
      scheduleMotion();
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (peerMode) {
      if (frameId !== null) {
        cancelMotion();
        scheduleMotion();
      }
      return;
    }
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
  if (!restoreExternal) {
    const warm = () => Promise.all([preloadBuiltinArtwork(), loadHats()]).catch(console.error);
    if (window.requestIdleCallback) window.requestIdleCallback(warm, { timeout: 3000 });
    else window.setTimeout(warm, 1000);
  }
  new ResizeObserver(resizeCanvas).observe(canvas);
  window.addEventListener('resize', resizeCanvas);
  rest.restart(performance.now());
  updateSceneLabel();
  resizeCanvas();
  if (entranceStartedAt !== null) {
    if (!peerMode) sendAnim('entrance', true);
    scheduleMotion();
  } else if (headphones.isTransitioning()) {
    scheduleMotion();
  }
  updateIdleScene();
  bridge?.ready({
    prefs: applyPeerPrefs,
    state: frame => peerState.onState(frame),
    anim: frame => peerState.onAnim(frame),
    idle: elapsed => peerState.onIdle(elapsed),
    touch: setRemoteTouch,
    menu: playTouchFromMenu,
    recordActivity, release, moveMouse, setMouseButton, scrollWheel,
    canPress: () => interactionMode() === 'normal',
    press(source, code) {
      const key = keyForCode(code, workstation.keyboardLayout);
      if (key) hold(source, key, true);
    },
  });
  if (peerMode && peerId) await peerState.restore(peerId);
}
