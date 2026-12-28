import type { Character } from './bearScene';
import { BUILTIN_TIMINGS } from './characters/builtin/actions';
import { aiAnimations, isAiAction, type AiAction } from './aiMotion';
import { idleInterval } from './renderCadence';
import type { ActionRegistry } from './characters/actions';
import { fishingFrameMs } from './fishing';
import { fishingEnterMs, fishingHandoff } from './fishingChairMotion';
import {
  bobaDurationMs, deepSleepIdleMs, deskIdleEnterMs, deskIdleExitPoseAt, deskIdleFrameMs, deskIdlePoseAt, idleDelayMs,
  isLateNight, shortIdleCooldownMs, teaDurationMs, shortIdleMaxMs, shortIdleMinMs, shortIdleTriggerChance, type DeskIdlePose,
  type IdleKind,
} from './idleActions';
import {
  earPodsContactMs, earPodsFallMs, headStackDurationMs, headStackNextBeatIn, stackStartMs,
} from './headStackMotion';
import { stretchDurationMs } from './stretchMotion';
import { whistleDurationMs } from './whistle';
import { makeupDurationMs, makeupNextFrameIn } from './makeupMotion';
import { nosePickDurationMs, nosePickNextFrameIn } from './nosePick';
import { noodleDurationMs } from './noodle';
import { drumstickDurationMs } from './drumstick';
import { cookieDurationMs } from './cookie';
import { colaDurationMs } from './cola';
import { cheekRubDurationMs } from './cheekRubMotion';

const fishingExitMs = 1_340;
const fishingCycleStartMs = fishingEnterMs * fishingHandoff;
const fishingEntryOffsetMs = 62;

interface FishingMotion {
  amount: number;
  elapsedMs: number;
}

type LongIdleKind = 'fishing' | 'phone';

const pairNextFrameIn = (ms: number) => 30 - ms % 30;
export const builtinShortIdleActions = {
  tea: { durationMs: teaDurationMs },
  boba: { durationMs: bobaDurationMs },
  cola: { durationMs: colaDurationMs },
  noodle: { durationMs: noodleDurationMs },
  drumstick: { durationMs: drumstickDurationMs },
  cookie: { durationMs: cookieDurationMs },
  cheekRub: { durationMs: cheekRubDurationMs },
  headStack: { durationMs: headStackDurationMs },
  nuzzle: { durationMs: BUILTIN_TIMINGS.nuzzleDurationMs, nextFrameIn: pairNextFrameIn },
  cheekKiss: { durationMs: BUILTIN_TIMINGS.cheekKissDurationMs, nextFrameIn: pairNextFrameIn },
  stretch: { durationMs: stretchDurationMs },
  whistle: { durationMs: whistleDurationMs },
  makeup: { durationMs: makeupDurationMs, nextFrameIn: makeupNextFrameIn },
  nosePick: {
    durationMs: nosePickDurationMs,
    nextFrameIn: (elapsedMs: number) => nosePickNextFrameIn(elapsedMs, deskIdleFrameMs),
  },
};
export type ShortIdleKind = keyof typeof builtinShortIdleActions | AiAction;

function shortIdleAction(
  kind: string,
): { readonly durationMs: number; readonly nextFrameIn?: (elapsedMs: number) => number } | undefined {
  if (isAiAction(kind)) return aiAnimations[kind];
  if (Object.prototype.hasOwnProperty.call(builtinShortIdleActions, kind)) {
    return builtinShortIdleActions[kind as keyof typeof builtinShortIdleActions];
  }
  return undefined;
}

export function isAway(kind: string | null) {
  return kind === 'cellExperiment' || kind === 'sleep';
}

export function isMenuIdle(kind: string): kind is 'phone' | 'fishing' | 'sleep' | 'cellExperiment' {
  return kind === 'fishing' || kind === 'phone' || isAway(kind);
}

export function isShortIdle(kind: string): kind is ShortIdleKind {
  return shortIdleAction(kind) !== undefined;
}

function randomShortIdleDelay(): number {
  return shortIdleMinMs + Math.random() * (shortIdleMaxMs - shortIdleMinMs);
}

// Manual actions ignore input. Locked actions also defer menu actions and handoffs.
export type InteractionMode = 'normal' | 'manual' | 'locked';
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
  nuzzle: '正在和一二贴贴',
  cheekKiss: '正在和布布亲亲',
  whistle: '正在吹口哨',
  makeup: '正在补妆',
  nosePick: '正在抠鼻屎',
  sleep: '正在打瞌睡',
  cellExperiment: '正在做实验',
};

export function idleDescription(kind: IdleKind): string {
  return isAiAction(kind) ? aiAnimations[kind]?.description ?? '' : idleDescriptions[kind];
}

interface ActiveIdle {
  kind: IdleKind;
  startedAt: number;
  mode: InteractionMode;
  aiRequest?: ShortIdleKind;
  until?: number;
}

type Phase =
  | { phase: 'ready' }
  | { phase: 'playing'; action: ActiveIdle }
  | { phase: 'leaving'; exit: IdleExit };

export type IdleTick =
  | { type: 'exit'; sleep: boolean }
  | { type: 'wait'; delay: number; animate: boolean };

// The scene owns rendering and input. This clock owns action deadlines and
// preserves the interaction lock until the last frame of a desk exit.
export class IdleController {
  private state: Phase = { phase: 'ready' };
  private lastLongIdle: LongIdleKind | null = null;
  private lastShortIdleEndedAt = -Infinity;
  private shortIdleAttemptedForAt = -1;
  private shortIdleDelayMs = randomShortIdleDelay();
  private sleepQueued = false;

  constructor(public lastActivityAt: number) {}

  get active(): ActiveIdle | null {
    return this.state.phase === 'playing' ? this.state.action : null;
  }

  get exit(): IdleExit | null {
    return this.state.phase === 'leaving' ? this.state.exit : null;
  }

  get mode(): InteractionMode {
    return this.active?.mode ?? (this.exit?.kind === 'desk' ? this.exit.mode : 'normal');
  }

  get pendingSleep(): boolean { return this.sleepQueued; }

  cancelSleep(): void { this.sleepQueued = false; }

  reset(): void {
    this.state = { phase: 'ready' };
    this.cancelSleep();
  }

  manualDuration(kind: IdleKind): number | undefined {
    if (kind === 'fishing') return 1_740 + 20 * 90 * 2;
    if (kind === 'phone') return 1_650 + 2_500;
    return shortIdleAction(kind)?.durationMs;
  }

  start(kind: IdleKind, now: number, mode: InteractionMode, aiRequest?: ShortIdleKind): void {
    const duration = mode === 'manual' ? this.manualDuration(kind) : undefined;
    const until = duration === undefined ? undefined : now + duration;
    this.state = { phase: 'playing', action: { kind, startedAt: now, mode, aiRequest, until } };
    this.cancelSleep();
  }

  leave(now: number, character: Character, queueSleep = false, keepMode = true): void {
    const active = this.active;
    if (!active) return;
    const elapsedMs = now - active.startedAt;
    if (isShortIdle(active.kind)) this.lastShortIdleEndedAt = now;
    if (active.kind === 'fishing') {
      this.state = { phase: 'leaving', exit: { kind: 'fishing', at: now, elapsedMs } };
    } else {
      const from = deskIdlePoseAt(active.kind, elapsedMs, character);
      this.state = from ? { phase: 'leaving', exit: {
        kind: 'desk', at: now, from, mode: keepMode ? active.mode : 'normal',
      } } : { phase: 'ready' };
    }
    this.sleepQueued = queueSleep;
  }

  fishingMotionAt(now: number): FishingMotion | null {
    if (this.active?.kind === 'fishing') {
      const elapsedMs = now - this.active.startedAt;
      return { elapsedMs, amount: Math.min(1, elapsedMs / fishingEnterMs) };
    }
    if (this.exit?.kind !== 'fishing') return null;
    const remaining = 1 - (now - this.exit.at) / fishingExitMs;
    if (remaining <= 0) {
      this.state = { phase: 'ready' };
      return null;
    }
    const { elapsedMs } = this.exit;
    return { elapsedMs, amount: Math.min(1, elapsedMs / fishingEnterMs) * remaining };
  }

  deskPoseAt(now: number, character: Character): DeskIdlePose | null {
    if (this.active && this.active.kind !== 'fishing') {
      return deskIdlePoseAt(this.active.kind, now - this.active.startedAt, character);
    }
    if (this.exit?.kind === 'desk') {
      const pose = deskIdleExitPoseAt(this.exit.from, now - this.exit.at);
      if (!pose) this.state = { phase: 'ready' };
      return pose;
    }
    return null;
  }

  private pickLongIdle(now: number): IdleKind {
    // 深夜（23:00–05:00）满 2 分钟或持续无操作满 8 分钟直接趴睡；常规时段在摸鱼与偷偷玩手机间轮换。
    if (isLateNight() || now - this.lastActivityAt >= deepSleepIdleMs) return 'sleep';
    const next: LongIdleKind = this.lastLongIdle
      ? (this.lastLongIdle === 'fishing' ? 'phone' : 'fishing')
      : (Math.random() < 0.5 ? 'fishing' : 'phone');
    this.lastLongIdle = next;
    return next;
  }

  private nextShortIdleAt(): number {
    if (this.shortIdleAttemptedForAt === this.lastActivityAt) return Infinity;
    return Math.max(this.lastActivityAt + this.shortIdleDelayMs, this.lastShortIdleEndedAt + shortIdleCooldownMs);
  }

  nextWaitMs(now: number, registry: ActionRegistry): number {
    const longAt = registry.hasIdleActions() ? this.lastActivityAt + idleDelayMs : Infinity;
    const shortAt = registry.hasRandomActions() ? this.nextShortIdleAt() : Infinity;
    return Math.min(longAt, shortAt) - now;
  }

  pickDue(now: number, registry: ActionRegistry, listening: boolean): IdleKind | undefined {
    if (now >= this.lastActivityAt + idleDelayMs && registry.hasIdleActions()) return this.pickLongIdle(now);
    if (now < this.nextShortIdleAt() || !registry.hasRandomActions()) return;
    this.shortIdleAttemptedForAt = this.lastActivityAt;
    this.shortIdleDelayMs = randomShortIdleDelay();
    if (Math.random() >= shortIdleTriggerChance) return;
    const picked = registry.pickWeightedRandomAction(Math.random, (entry) =>
      isShortIdle(entry.action.id) && !(listening && entry.action.id === 'whistle'));
    if (picked && isShortIdle(picked.action.id)) return picked.action.id;
  }

  private enterDuration(kind: IdleKind, character: Character, earPods: boolean): number {
    if (isAiAction(kind)) return 0;
    if (kind === 'headStack') {
      // 只在耳塞落下的几百毫秒内继续逐帧绘制，之后仍按原动作节拍刷新。
      return earPods ? earPodsContactMs(character) + earPodsFallMs : stackStartMs(character);
    }
    return kind === 'fishing' ? fishingEnterMs : deskIdleEnterMs[kind];
  }

  entering(now: number, character: Character, earPods: boolean): boolean {
    return !!this.active && now - this.active.startedAt < this.enterDuration(this.active.kind, character, earPods);
  }

  nextTick(now: number, character: Character, earPods: boolean, pace: boolean, lowPower: boolean): IdleTick {
    const active = this.active;
    if (!active) throw new Error('Cannot schedule an inactive idle');
    const { kind, startedAt } = active;
    const elapsed = now - startedAt;
    const interval = pace ? idleInterval(deskIdleFrameMs, kind === 'sleep', lowPower) : deskIdleFrameMs;
    const action = shortIdleAction(kind);
    const remaining = active.until !== undefined ? active.until - now
      : action ? action.durationMs - elapsed
      : kind === 'sleep' || active.mode === 'manual' ? Infinity : this.lastActivityAt + deepSleepIdleMs - now;
    if (remaining <= 0) return { type: 'exit', sleep: !action && active.mode !== 'manual' };
    if (action?.nextFrameIn) return { type: 'wait', delay: action.nextFrameIn(elapsed), animate: false };
    const enterMs = this.enterDuration(kind, character, earPods);
    const animate = elapsed < enterMs;
    const wait = animate ? enterMs - elapsed
      : kind === 'headStack' ? headStackNextBeatIn(character, elapsed)
      : kind === 'fishing' ? fishingFrameMs - (elapsed - fishingCycleStartMs + fishingEntryOffsetMs) % fishingFrameMs
      : kind === 'cellExperiment' ? Math.max(60, interval) : interval;
    return { type: 'wait', delay: Math.min(wait, remaining), animate };
  }
}

export function isFishingVisible(fishing: FishingMotion | null): fishing is FishingMotion {
  return fishing !== null && fishing.amount > 0;
}
