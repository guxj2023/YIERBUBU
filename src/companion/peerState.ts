import { BUILTIN_PACK_ID, refToLegacyCharacter } from '../characters/builtin/catalog';
import { isValidCharacterRef, sameCharacterRef } from '../characters/catalog';
import type { CharacterRef, LegacyCharacterName } from '../characters/types';
import { tauri, type ValidatedPackPayload } from '../desktopApi';
import type { AnimPayload } from './touchRelay';

type StateFrame = Record<string, unknown>;

interface PeerScene {
  current(): CharacterRef;
  appearance(frame: StateFrame, first: boolean): void;
  builtin(character: LegacyCharacterName, instant: boolean): void;
  external(selection: CharacterRef, fallback: LegacyCharacterName, pack?: ValidatedPackPayload, createRuntime?: typeof import('../characters/vector/runtime').createVectorPackRuntime): void;
  reveal(): void;
  anim(frame: AnimPayload): void;
  idle(elapsedMs: number | null): void;
}

interface PendingPack {
  selection: CharacterRef;
  fallback: LegacyCharacterName;
}

function savedAnimation(value: unknown): AnimPayload | undefined {
  if (typeof value !== 'string') return;
  try {
    const frame = JSON.parse(value);
    if (typeof frame?.kind === 'string' && typeof frame.on === 'boolean') return frame;
  } catch {
    // 过期或不完整的快照不影响首帧。
  }
}

/** 每个对端窗口只跟踪一个加载请求，已生效的角色以场景为准。 */
export class PeerState {
  // 首条状态确定外观，外部角色包就绪后才显示窗口。
  private identified = false;
  private shown = false;
  private pending?: PendingPack;
  private snapshot?: AnimPayload;
  private liveAnim?: AnimPayload;
  private liveIdle?: number | null;

  constructor(private readonly scene: PeerScene) {}

  /** 建窗时可能错过首条消息。等待快照期间若已收到实时状态，就丢弃快照。 */
  async restore(peerId: string): Promise<void> {
    if (!tauri || this.identified) return;
    const view = await tauri.core.invoke<{ peers: StateFrame[] }>('get_companion').catch(() => null);
    if (this.identified || !view) return;
    const mine = view.peers?.find(peer => peer?.id === peerId) ?? view.peers?.find(peer => {
      if (typeof peer?.id !== 'string') return false;
      // 与 Rust 的 peer_label 保持一致。
      return (peer.id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'unknown') === peerId;
    });
    if (mine) this.onState(mine);
  }

  onState(frame: StateFrame): void {
    const fallback = frame.character === '布布' ? '布布' : '一二';
    const selection = isValidCharacterRef(frame.selection) ? frame.selection : null;
    const first = !this.identified;
    this.identified = true;
    this.scene.appearance(frame, first);
    if (!this.shown) this.snapshot = savedAnimation(frame.anim);

    if (this.pending && !sameCharacterRef(this.pending.selection, selection)) {
      this.liveAnim = undefined;
      this.liveIdle = undefined;
    }
    if (this.pending && this.pending.selection.packId === selection?.packId) {
      // 同一包加载期间可以换成员，完成时只应用最新选择。
      this.pending.selection = selection;
      this.pending.fallback = fallback;
      return;
    }
    this.pending = undefined;
    if (!tauri || !selection || selection.packId === BUILTIN_PACK_ID) {
      this.scene.builtin(refToLegacyCharacter(selection) ?? fallback, !this.shown);
      this.ready();
      return;
    }
    const current = this.scene.current();
    if (sameCharacterRef(current, selection)) {
      if (!this.shown) this.ready();
      return;
    }
    const request: PendingPack = { selection, fallback };
    this.pending = request;
    void this.activate(request, current.packId === selection.packId);
  }

  private async activate(request: PendingPack, reuse: boolean): Promise<void> {
    try {
      const pack = reuse ? undefined : await tauri!.core.invoke<ValidatedPackPayload>(
        'load_character_pack', { packId: request.selection.packId },
      );
      const factory = pack ? (await import('../characters/vector/runtime')).createVectorPackRuntime : undefined;
      if (request !== this.pending) return;
      this.scene.external(request.selection, request.fallback, pack, factory);
    } catch (error) {
      if (request !== this.pending) return;
      console.error('加载对端角色包失败', error);
      this.scene.builtin(request.fallback, true);
    }
    this.pending = undefined;
    this.ready();
  }

  onAnim(frame: AnimPayload): void {
    if (!this.shown || this.pending) this.liveAnim = frame;
    else this.scene.anim(frame);
  }

  onIdle(elapsedMs: number | null): void {
    if (!this.shown || this.pending) this.liveIdle = elapsedMs;
    else this.scene.idle(elapsedMs);
  }

  private ready(): void {
    if (!this.shown) {
      this.shown = true;
      this.scene.reveal();
    }
    // 等待期间的实时消息优先于建窗快照。每类只保留最新一条。
    const anim = this.liveAnim ?? this.snapshot;
    if (this.liveIdle !== undefined) this.scene.idle(this.liveIdle);
    if (anim) this.scene.anim(anim);
    this.liveIdle = undefined;
    this.liveAnim = this.snapshot = undefined;
  }
}
