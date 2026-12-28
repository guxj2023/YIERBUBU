import {
  BEIHAI_BEAR_MODEL_ID, BUILTIN_AIRPODS_MAX_ID, EARPODS_MODEL_ID, type OverEarColor, type HeadphoneModel,
} from './accessories';
import type { FrameHeadphonesState } from './characters/types';
import type { IdleKind } from './idleActions';

export const HEADPHONE_PUT_ON_MS = 1_850;
export const HEADPHONE_TAKE_OFF_MS = 1_550;
// 逐侧戴摘。桌面端的退出超时需覆盖完整摘下时长。
export const EARPODS_PUT_ON_MS = 3_400;
export const EARPODS_TAKE_OFF_MS = 3_333;

export type HeadphonePhase = 'off' | 'puttingOn' | 'wearing' | 'takingOff';

export type PendingAfterTakeOff =
  // ms/elapsed 只在对端窗口排队时带：远端动作的时长/进度跟着一起等，摘完耳机后原样交回。
  | { readonly kind: 'idle'; readonly idleKind: IdleKind; readonly manual: boolean; readonly ms?: number; readonly elapsed?: number }
  | { readonly kind: 'restReminder' }
  | { readonly kind: 'characterSwitch' }
  | { readonly kind: 'exit' };

// 叠叠乐由同伴拨掉戴好的耳机，其余不兼容动作需先自行摘下。
export function actionRequiresHeadphonesOff(kind: IdleKind): boolean {
  return (
    kind === 'cheekRub'
    || kind === 'stretch'
    || kind === 'headStack'
    || kind === 'makeup'
    || kind === 'fishing'
    || kind === 'cellExperiment'
    || kind === 'sleep'
  );
}

export interface HeadphoneAdvanceResult {
  readonly readyAction: PendingAfterTakeOff | null;
  readonly changed: boolean;
}

export class HeadphoneController {
  desired = false;
  configuredModel: HeadphoneModel = BUILTIN_AIRPODS_MAX_ID;
  // 切换型号时先用旧型号摘下，完全回到 off 后才读取最新选择。
  private activeModel: HeadphoneModel = BUILTIN_AIRPODS_MAX_ID;
  private selectedColor: OverEarColor | null = null;
  private activeColor: OverEarColor | null = null;
  phase: HeadphonePhase = 'off';
  progress = 0;
  private startedAt = 0;
  private startProgress = 0;
  pending: PendingAfterTakeOff | null = null;
  pausedForBlocker = false;

  get configuredColor(): OverEarColor | null {
    return this.selectedColor;
  }

  set configuredColor(color: OverEarColor | null) {
    this.selectedColor = color;
    if (this.activeModel === this.configuredModel) this.activeColor = color;
  }

  // 启动时从持久化配置初始化：若有出场动画或其他阻塞态，则等结束后再自动播放戴耳机动画。
  initFromPreference(
    enabled: boolean,
    now: number,
    blockedNow: boolean,
    configuredColor: OverEarColor | null = null,
    model: HeadphoneModel = BUILTIN_AIRPODS_MAX_ID,
  ): void {
    this.desired = enabled;
    this.configuredModel = model;
    this.configuredColor = configuredColor;
    this.pending = null;
    this.phase = 'off';
    this.progress = 0;
    this.startedAt = now;
    this.startProgress = 0;
    this.pausedForBlocker = enabled && blockedNow;
    if (enabled && !blockedNow) {
      this.startPutOn(now);
    }
  }

  setDesired(enabled: boolean, now: number, blockedNow: boolean): void {
    this.desired = enabled;
    // A preference change must not consume an action waiting for the next frame.
    if (this.pending) {
      this.pausedForBlocker = enabled && this.pending.kind !== 'exit';
      return;
    }
    this.advance(now);
    if (enabled) {
      if (blockedNow) {
        this.pausedForBlocker = true;
        return;
      }
      if (this.phase !== 'off' && this.activeModel !== this.configuredModel) {
        this.pausedForBlocker = true;
        if (this.phase !== 'takingOff') this.startTakeOff(now);
        return;
      }
      this.pausedForBlocker = false;
      if (this.phase === 'off' || this.phase === 'takingOff') {
        this.startPutOn(now);
      }
    } else {
      this.pausedForBlocker = false;
      if (this.phase === 'wearing' || this.phase === 'puttingOn') {
        this.startTakeOff(now);
      }
    }
  }

  // 当即将触发必须摘下耳机的动作时调用：
  // 返回 true 表示需等摘下完成后再启动该动作。
  // 返回 false 表示可立即启动，由动作接管或耳机已摘下。
  requestTakeOffFor(action: PendingAfterTakeOff, now: number): boolean {
    this.advance(now);
    if (action.kind === 'idle' && action.idleKind === 'headStack' && this.isVisiblyWorn()) return false;
    if (this.phase === 'off' || (this.phase === 'puttingOn' && this.progress <= 0.001)) {
      this.phase = 'off';
      this.progress = 0;
      if (action.kind !== 'exit' && this.desired) {
        this.pausedForBlocker = true;
      }
      return false;
    }
    this.pending = action;
    this.pausedForBlocker = action.kind !== 'exit' && this.desired;
    if (this.phase !== 'takingOff') {
      this.startTakeOff(now);
    }
    return true;
  }

  // 自动待机/随机动作触发摘耳机途中，若用户恢复键鼠活动则取消排队，
  // 且若配置仍开启则平滑反向戴回耳机。
  cancelAutoPending(now: number): boolean {
    if (this.pending?.kind !== 'idle' || this.pending.manual) return false;
    this.cancelPendingIdle(now);
    return true;
  }

  // A new menu selection can also supersede a previous manual action or rest reminder take-off.
  cancelPendingIdle(now: number): void {
    if (this.pending?.kind !== 'idle' && this.pending?.kind !== 'restReminder') return;
    // Only sample the transition once we know the pending action may be discarded.
    this.pending = null;
    this.pausedForBlocker = false;
    if (this.desired) this.setDesired(true, now, false);
    else this.advance(now);
  }

  // 当出场动画、需摘耳机的动作、休息提醒或交班切换全部结束后调用。
  onBlockerFinished(now: number, stillBlocked: boolean): boolean {
    if (stillBlocked || this.pending) return false;
    // 探头时关闭耳机，若同伴还没拍到就退场，按最新偏好自行摘下。
    if (this.phase === 'wearing' && (!this.desired || this.activeModel !== this.configuredModel)) {
      this.pausedForBlocker = this.desired;
      this.startTakeOff(now);
      return true;
    }
    if (this.phase === 'off' && this.desired && this.pausedForBlocker) {
      this.pausedForBlocker = false;
      this.startPutOn(now);
      return true;
    }
    return false;
  }

  // 对方窗口首帧直接到位：不走戴/摘过渡。型号和配色必须同时落到 active 上，
  // 否则 frameState() 会继续按旧型号（默认 Max）绘制。
  snapTo(enabled: boolean, model: HeadphoneModel, color: OverEarColor | null): void {
    this.desired = enabled;
    this.configuredModel = model;
    this.configuredColor = color;
    this.activeModel = model;
    this.activeColor = color;
    this.phase = enabled ? 'wearing' : 'off';
    this.progress = enabled ? 1 : 0;
    this.pending = null;
    this.pausedForBlocker = false;
  }

  // 切换到外部矢量角色包等场景时重置过渡态。
  resetToOff(keepDesired = true): void {
    if (!keepDesired) this.desired = false;
    this.phase = 'off';
    this.progress = 0;
    this.pending = null;
    this.pausedForBlocker = keepDesired && this.desired;
  }

  isTransitioning(): boolean {
    return this.phase === 'puttingOn' || this.phase === 'takingOff';
  }

  isVisiblyWorn(): boolean {
    return this.phase === 'wearing';
  }

  isWearingEarPods(): boolean {
    return this.isVisiblyWorn() && this.activeModel === EARPODS_MODEL_ID;
  }

  frameState(): FrameHeadphonesState | null {
    if (this.phase === 'off') return null;
    const color = this.activeColor;
    const appearance = this.activeModel === EARPODS_MODEL_ID ? { model: EARPODS_MODEL_ID }
      : this.activeModel === BEIHAI_BEAR_MODEL_ID ? { model: BEIHAI_BEAR_MODEL_ID, color } : { color };
    return this.phase === 'wearing' ? { kind: 'wearing', ...appearance }
      : { kind: 'transition', progress: this.progress, reverse: this.phase === 'takingOff', ...appearance };
  }

  advance(now: number): HeadphoneAdvanceResult {
    if (!this.isTransitioning()) return { readyAction: null, changed: false };
    const puttingOn = this.phase === 'puttingOn';
    const duration = this.activeModel === EARPODS_MODEL_ID
      ? (puttingOn ? EARPODS_PUT_ON_MS : EARPODS_TAKE_OFF_MS)
      : (puttingOn ? HEADPHONE_PUT_ON_MS : HEADPHONE_TAKE_OFF_MS);
    const distance = puttingOn ? 1 - this.startProgress : this.startProgress;
    const t = Math.max(0, now - this.startedAt) / Math.max(1, distance * duration);
    if (t >= 1) return { readyAction: this.finishTransition(), changed: true };
    this.progress = puttingOn ? this.startProgress + distance * t : distance * (1 - t);
    return { readyAction: null, changed: false };
  }

  finishTransition(): PendingAfterTakeOff | null {
    if (this.phase === 'puttingOn') {
      this.progress = 1;
      this.phase = 'wearing';
    } else if (this.phase === 'takingOff') {
      this.progress = 0;
      this.phase = 'off';
      const readyAction = this.pending;
      this.pending = null;
      return readyAction;
    }
    return null;
  }

  private startPutOn(now: number): void {
    if (this.phase === 'off') {
      this.activeModel = this.configuredModel;
      this.activeColor = this.configuredColor;
    }
    this.startProgress = this.progress;
    this.startedAt = now;
    this.phase = 'puttingOn';
  }

  private startTakeOff(now: number): void {
    this.startProgress = this.progress;
    this.startedAt = now;
    this.phase = 'takingOff';
  }
}
