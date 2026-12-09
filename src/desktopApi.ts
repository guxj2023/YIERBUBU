import type { Character } from './bearScene';
import type { KeyboardLayout } from './keyboard';

interface PetWindow {
  listen<T>(event: string, callback: (event: { payload: T }) => void): Promise<() => void>;
}

export interface PetPreferences {
  character: Character;
  scale: number;
  opacity: number;
  alwaysOnTop: boolean;
  keyProjection: boolean;
  devicesFacePet: boolean;
  keyboardLayout: KeyboardLayout;
}

export type PreferenceChange =
  | {
      [Name in keyof PetPreferences]: { kind: Name; value: PetPreferences[Name] };
    }[keyof PetPreferences]
  | { kind: 'autostart' | 'overFullscreen'; value: boolean };

export interface PassThroughCursor {
  x: number;
  y: number;
}

export interface PetSettings {
  preferences: PetPreferences;
  inputEnabled: boolean;
  autostart: boolean;
  passThroughCursor?: PassThroughCursor | null;
  gameMode?: boolean;
  macosInput?: MacosInputStatus;
  overFullscreen?: boolean;
  linuxInput?: LinuxInputStatus;
}

export type MacosInputStatus = 'running' | 'paused' | 'needsPermission' | 'unavailable' | 'unsupported';
export interface DayStats {
  keys: number;
  leftClicks: number;
  rightClicks: number;
  otherClicks: number;
  scrolls: number;
  mousePx: number;
  perKey: Record<string, number>;
  keysByHour: number[];
}

export interface InputStats {
  days: Record<string, DayStats>;
}

export type LinuxInputStatus = 'running' | 'wayland' | 'unavailable';

declare global {
  interface Window {
    __TAURI__?: {
      window: { getCurrentWindow(): PetWindow };
      core: { invoke<T>(command: string, args?: Record<string, unknown> | ArrayBuffer): Promise<T> };
    };
  }
}

export const tauri = window.__TAURI__;
