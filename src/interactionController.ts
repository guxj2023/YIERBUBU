import type { Character } from './bearScene';
import type { ActionRegistry } from './characters/actions';
import type { IdleKind } from './idleActions';
import { isAiAction } from './aiMotion';
import { isMenuIdle } from './companion/actionCatalog';
import { isShortIdle } from './idleController';

type DeferredInteraction =
  | { type: 'member'; id: string }
  | { type: 'action'; id: string };

// A running handoff has a fixed destination. Fast selections update the next
// destination without retargeting the current animation mid-frame.
export class InteractionController {
  private arrived?: () => void;
  private deferred: DeferredInteraction | null = null;
  private transition: { to: Character; startedAt: number; duration: number } | null = null;

  constructor(public selected: Character) {}

  get handoff() { return this.transition; }

  switching(current: Character): boolean {
    return this.transition !== null || this.selected !== current;
  }

  beginHandoff(now: number, duration: number): void {
    this.transition = { to: this.selected, startedAt: now, duration };
  }

  finishHandoff(now: number): Character | null {
    const active = this.transition;
    if (!active || now - active.startedAt < active.duration) return null;
    this.transition = null;
    return active.to;
  }

  // Persistence waits for the final destination, even if a previous handoff
  // must finish first. A later activation or exit releases the stale waiter.
  waitForArrival(current: Character, signal: AbortSignal): Promise<void> {
    if (signal.aborted || !this.switching(current)) return Promise.resolve();
    return new Promise(resolve => {
      const finish = () => {
        signal.removeEventListener('abort', finish);
        this.arrived = undefined;
        resolve();
      };
      this.arrived = finish;
      signal.addEventListener('abort', finish, { once: true });
    });
  }

  notifyArrival(current: Character): void {
    if (!this.switching(current)) this.arrived?.();
  }

  reset(current: Character): void {
    this.transition = null;
    this.selected = current;
    this.clearQueue();
  }

  clearQueue(): void { this.deferred = null; }

  deferMember(id: string): void {
    this.deferred = { type: 'member', id };
  }

  deferAction(id: string): void {
    this.deferred = { type: 'action', id };
  }

  // Handoffs validate against the destination after it becomes active.
  // During locked actions only replace the queue with a valid menu action.
  request(id: string, registry: ActionRegistry, handoff: boolean, locked: boolean) {
    if (this.deferred?.type === 'member') return;
    if (!handoff && !locked) return registry.findMenuAction(id);
    if (handoff || registry.findMenuAction(id)) this.deferAction(id);
  }

  takeVector(): DeferredInteraction | null {
    const pending = this.deferred;
    this.clearQueue();
    return pending;
  }

  takeBuiltin(current: Character, registry: ActionRegistry): IdleKind | 'partnerHelp' | undefined {
    if (this.switching(current) || this.deferred?.type !== 'action') return;
    const { id } = this.deferred;
    this.clearQueue();
    // Partner help belongs to the root menu, outside the member's short-idle registry.
    if (id === 'partnerHelp') return id;
    if (isMenuIdle(id) || (isShortIdle(id) && (isAiAction(id) || registry.findMenuAction(id)))) return id;
  }
}
