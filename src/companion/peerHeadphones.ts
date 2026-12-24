import {
  BUILTIN_AIRPODS_MAX_ID, isHeadphoneModel, resolveHeadphoneColor,
  type HeadphoneModel, type OverEarColor,
} from '../accessories';

export interface PeerHeadphones {
  on: boolean;
  model: HeadphoneModel;
  color: OverEarColor | null;
}

export function readPeerHeadphones(payload: Record<string, unknown>): PeerHeadphones | null {
  const raw = payload.headphones;
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as { on?: unknown; color?: unknown; model?: unknown };
  if (typeof record.on !== 'boolean') return null;
  // 旧客户端不带 model：按默认的 BearPods Max 处理，配色仍按 Max 的白名单校验。
  const model = isHeadphoneModel(record.model) ? record.model : BUILTIN_AIRPODS_MAX_ID;
  return { on: record.on, model, color: resolveHeadphoneColor(model, record.color) };
}
