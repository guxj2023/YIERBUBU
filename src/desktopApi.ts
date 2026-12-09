import type { Character } from './bearScene';
import type { KeyboardLayout } from './keyboard';

interface PetWindow {
  /** 窗口标签。陪伴模式下每个对端一个窗口，形如 peer-<id>。 */
  label: string;
  listen<T>(event: string, callback: (event: { payload: T }) => void): Promise<() => void>;
}

export type UpdateMode = 'manual' | 'auto';

export interface RestReminderPreferences {
  enabled: boolean;
  minutes: number;
  condition: 'noFishing' | 'interval';
}

export const defaultRestReminder: Readonly<RestReminderPreferences> = {
  enabled: false,
  minutes: 30,
  condition: 'noFishing',
};

export interface PetPreferences {
  character: Character;
  scale: number;
  opacity: number;
  alwaysOnTop: boolean;
  keyProjection: boolean;
  devicesFacePet: boolean;
  keyboardLayout: KeyboardLayout;
  updateMode: UpdateMode;
  restReminder: RestReminderPreferences;
}

export type PreferenceChange =
  | {
      [Name in keyof PetPreferences]: { kind: Name; value: PetPreferences[Name] };
    }[keyof PetPreferences]
  | { kind: 'overFullscreen'; value: boolean };

export interface AutostartState {
  enabled: boolean;
  gameMode?: boolean;
}

export interface PassThroughCursor {
  x: number;
  y: number;
}

export interface PetSettings {
  appVersion: string;
  preferences: PetPreferences;
  inputEnabled: boolean;
  autostart: boolean;
  autostartGameMode?: boolean;
  passThroughCursor?: PassThroughCursor | null;
  gameMode?: boolean;
  macosInput?: MacosInputStatus;
  overFullscreen?: boolean;
  linuxInput?: LinuxInputStatus;
}

export type ManualCheckResult =
  | { status: 'upToDate' }
  | { status: 'available'; version: string }
  | { status: 'failed'; message: string };

export type UpdatePhase = 'available' | 'downloading' | 'installing' | 'error';

export interface UpdatePromptState {
  currentVersion: string;
  version: string;
  notes: string;
  allowIgnoreVersion: boolean;
  phase: UpdatePhase;
  downloaded: number;
  total: number | null;
  error: string | null;
}

export type MacosInputStatus = 'running' | 'paused' | 'needsPermission' | 'unavailable' | 'unsupported';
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

export function formatVersion(version: string): string {
  const trimmed = version.trim();
  return trimmed.startsWith('v') || trimmed.startsWith('V') ? trimmed : `v${trimmed}`;
}
