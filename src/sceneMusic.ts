import type { Character } from './bearScene';
import { tauri } from './desktopApi';
import { MusicMotion, musicPose } from './musicMotion';

export class SceneMusic {
  private readonly motion = new MusicMotion();
  private available = false;
  private monitoring = false;
  private generation = 0;
  private playbackTimer?: number;
  private frameTimer?: number;
  private needsFrame = false;

  constructor(
    private readonly relabel: () => void,
    private readonly redraw: () => void,
    private readonly framePending: () => boolean,
  ) {}

  get active(): boolean { return this.motion.active; }

  private peerTarget?: boolean;

  syncPeer(playing: boolean, first: boolean): void {
    this.monitoring = true;
    if (!first && this.peerTarget === playing) return;
    window.clearTimeout(this.playbackTimer);
    this.peerTarget = playing;
    if (first) this.motion.reset();
    const apply = () => {
      this.motion.setActive(playing, performance.now());
      this.relabel();
      this.redraw();
    };
    if (first) apply();
    else if (playing !== this.active) {
      this.playbackTimer = window.setTimeout(apply, this.motion.transitionDelay(playing, performance.now()));
    }
  }

  async connect(onChange: () => void): Promise<void> {
    if (!tauri) return;
    const pet = tauri.window.getCurrentWindow();
    await pet.listen<[number, boolean]>('pet-music', ({ payload: [generation, playing] }) => {
      if (!this.monitoring || generation !== this.generation) return;
      window.clearTimeout(this.playbackTimer);
      if (playing === this.active) return;
      const delay = this.motion.transitionDelay(playing, performance.now());
      this.playbackTimer = window.setTimeout(() => {
        this.motion.setActive(playing, performance.now());
        this.relabel();
        onChange();
      }, delay);
    });
    this.available = true;
  }

  monitor(enabled: boolean): void {
    if (!this.available || !tauri || this.monitoring === enabled) return;
    this.monitoring = enabled;
    const generation = ++this.generation;
    if (!enabled) {
      window.clearTimeout(this.playbackTimer);
      this.beginFrame();
      this.motion.reset();
      this.relabel();
    }
    void tauri.core.invoke('set_music_monitor', { enabled, generation }).catch(error => {
      if (generation === this.generation) this.monitoring = false;
      console.error(error);
    });
  }

  beginFrame(): void {
    if (this.frameTimer !== undefined) window.clearTimeout(this.frameTimer);
    this.frameTimer = undefined;
    this.needsFrame = false;
  }

  pose(now: number, character: Character, typing: number, mouse: number, rapid: number) {
    if (!this.monitoring) return;
    const strength = this.motion.amount(now);
    this.needsFrame = this.active || strength > 0;
    if (strength > 0) return musicPose(character, this.motion.seconds(now), strength, typing, mouse, rapid);
  }

  schedule(lowPower: boolean): void {
    if (!this.needsFrame || this.framePending() || this.frameTimer !== undefined) return;
    this.frameTimer = window.setTimeout(() => {
      this.frameTimer = undefined;
      if (!this.framePending()) this.redraw();
    }, 1000 / (lowPower ? 15 : 30));
  }

  reschedule(lowPower: boolean): void {
    if (this.frameTimer === undefined) return;
    window.clearTimeout(this.frameTimer);
    this.frameTimer = undefined;
    this.schedule(lowPower);
  }
}
