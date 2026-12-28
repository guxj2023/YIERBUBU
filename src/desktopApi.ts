import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { SavedAccessoryState } from './accessories';
import type { Character } from './bearScene';
import type { CharacterRef, PackSummary } from './characters/types';
import type { VectorPackData } from './characters/vector/schema';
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
  powerSaving?: boolean;
  headphones?: boolean;
  accessories?: Readonly<Record<string, SavedAccessoryState>>;
  devicesFacePet: boolean;
  keyboardLayout: KeyboardLayout;
  updateMode: UpdateMode;
  restReminder: RestReminderPreferences;
  /** 帽子 ID。白名单在 hat.ts，这里只保证类型。 */
  hat: string;
}

export interface AccessoryPreferenceChange {
  accessoryId: string;
  enabled: boolean;
  model?: string;
  variant?: string;
}

// The backend updates a single accessory at a time, including legacy headphones.
type EditablePreference = Exclude<keyof PetPreferences, 'headphones' | 'accessories'>;

export type PreferenceChange =
  | {
      [Name in EditablePreference]: { kind: Name; value: Required<PetPreferences>[Name] };
    }[EditablePreference]
  | { kind: 'accessory'; value: AccessoryPreferenceChange }
  | { kind: 'overFullscreen'; value: boolean };

export interface AutostartState {
  enabled: boolean;
  gameMode?: boolean;
}

export interface PassThroughCursor {
  x: number;
  y: number;
}

export type CharacterSelection = CharacterRef;

export interface CharacterSelectionSnapshot {
  requestSeq?: number;
  selection: CharacterSelection;
  version: number;
}

export interface CharacterActivationRequest {
  selection: CharacterSelection;
  requestSeq: number;
}

export interface CharacterActivationResponse {
  status: 'requested' | 'deferred';
  selection: CharacterSelection;
  requestSeq: number;
}

export interface PackValidationIssue {
  code: string;
  field: string;
  message: string;
}

export interface PackError {
  code: string;
  field: string;
  message: string;
  issues?: PackValidationIssue[];
}

export interface ValidatedPackPayload extends VectorPackData {
  summary: PackSummary;
  license?: string;
}

export interface PetSettings {
  appVersion: string;
  sceneTop?: number;
  musicAvailable?: boolean;
  preferences: PetPreferences;
  characterSelection?: CharacterSelection;
  pendingCharacterSelection?: CharacterSelection | null;
  selectionVersion?: number;
  selectionFallbackReason?: string;
  inputEnabled: boolean;
  autostart: boolean;
  autostartGameMode?: boolean;
  passThroughCursor?: PassThroughCursor | null;
  gameMode?: boolean;
  macosInput?: MacosInputStatus;
  lowPowerMode?: boolean;
  overFullscreen?: boolean;
  linuxInput?: LinuxInputStatus;
}

/** 宿主启动时读到的低功耗状态；监听可能先于引擎创建到达。 */
export interface LowPowerState {
  value?: boolean;
  seen: boolean;
}

export interface StartupState {
  settings: PetSettings | null;
  lowPower: LowPowerState;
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
  forced: boolean;
  phase: UpdatePhase;
  downloaded: number;
  total: number | null;
  error: string | null;
}

export type MacosInputStatus = 'running' | 'paused' | 'needsPermission' | 'unavailable' | 'unsupported';
export type LinuxInputStatus = 'running' | 'wayland' | 'unavailable';

export interface InputStats {
  date: string;
  keys: number;
  clicks: number;
  scrolls: number;
  mousePx: number;
}

declare global {
  interface Window {
    __TAURI__?: {
      window: { getCurrentWindow(): PetWindow };
      core: { invoke<T>(command: string, args?: Record<string, unknown> | ArrayBuffer): Promise<T> };
    };
  }
}

// The browser regression harness supplies its own bridge. Production webviews
// import just the APIs in use and never enable the global Tauri namespace.
export const tauri: Window['__TAURI__'] = isTauri()
  ? { core: { invoke }, window: { getCurrentWindow } }
  : window.__TAURI__;

export function formatVersion(version: string): string {
  const trimmed = version.trim();
  return trimmed.startsWith('v') || trimmed.startsWith('V') ? trimmed : `v${trimmed}`;
}
