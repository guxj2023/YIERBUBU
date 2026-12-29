import {
  BUILTIN_AIRPODS_MAX_ID, isHeadphoneModel, resolveHeadphoneColor,
  type HeadphoneModel, type OverEarColor,
} from '../accessories';
import { tauri } from '../desktopApi';
import { actionRequiresHeadphonesOff, type HeadphoneController } from '../headphoneState';
import type { IdleController } from '../idleController';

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

// 首帧随角色直接就位。后续帧只在佩戴状态、型号或可见颜色变化时要求重绘。
export function syncPeerHeadphones(
  frame: Record<string, unknown>, first: boolean, headphones: HeadphoneController,
  idle: IdleController, blocked: () => boolean,
): boolean {
  const next = readPeerHeadphones(frame);
  if (!next) return false;
  const { on, model, color } = next;
  const modelChanged = headphones.configuredModel !== model;
  const colorChanged = headphones.configuredColor !== color;
  headphones.configuredModel = model;
  headphones.configuredColor = color;
  if (first) {
    headphones.snapTo(on, model, color);
    return false;
  }
  if (on === headphones.desired && !(on && modelChanged)) return on && colorChanged;
  if (on && !headphones.desired && idle.active && !actionRequiresHeadphonesOff(idle.active.kind)) {
    idle.reset();
  }
  headphones.setDesired(on, performance.now(), blocked());
  return true;
}

// 仅主窗发布可见状态。调用失败后允许下一帧重试，不回滚较新的状态。
export function createAudioPublisher() {
  let lastHeadphones = '';
  let lastMusic: boolean | undefined;
  return {
    headphones(state: HeadphoneController, external: boolean) {
      const on = !external && (state.phase === 'puttingOn' || state.phase === 'wearing');
      const model = state.configuredModel;
      const color = state.configuredColor ?? '';
      const key = `${on}:${model}:${color}`;
      if (key === lastHeadphones) return;
      lastHeadphones = key;
      void tauri?.core.invoke('set_companion_headphones', { on, model, color }).catch(() => {
        if (lastHeadphones === key) lastHeadphones = '';
      });
    },
    music(playing: boolean) {
      if (lastMusic === playing) return;
      lastMusic = playing;
      void tauri?.core.invoke('set_companion_music', { playing }).catch(() => {
        if (lastMusic === playing) lastMusic = undefined;
      });
    },
  };
}
