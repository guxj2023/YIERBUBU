import { aiAnimations, isAiAction } from '../aiMotion';
import { BUILTIN_BUBU_ACTIONS, BUILTIN_YIER_ACTIONS } from '../characters/builtin/actions';
import type { IdleKind } from '../idleActions';
import { builtinShortIdleActions, idleDescription, isShortIdle, type ShortIdleKind } from '../idleController';

type PersistentKind = Exclude<IdleKind, ShortIdleKind>;

// holdMs 仅供测试员定时结束演示，客户端仍等待明确的结束帧。
const persistent = {
  fishing: { label: '摸鱼', holdMs: 6000, away: false },
  phone: { label: '玩手机', holdMs: 2300, away: false },
  cellExperiment: { label: '做实验', holdMs: 18000, away: true },
  sleep: { label: '睡觉', holdMs: 3250, away: true },
} satisfies Record<PersistentKind, { label: string; holdMs: number; away: boolean }>;

export function isMenuIdle(kind: string): kind is PersistentKind {
  return Object.hasOwn(persistent, kind);
}

export function isAway(kind: string | null) {
  return kind !== null && isMenuIdle(kind) && persistent[kind].away;
}

export function petActionCatalog() {
  const short = Object.entries({ ...builtinShortIdleActions, ...aiAnimations }).flatMap(([kind, action]) => {
    if (!action || !isShortIdle(kind)) return [];
    const yier = BUILTIN_YIER_ACTIONS.find(item => item.id === kind);
    const bubu = BUILTIN_BUBU_ACTIONS.find(item => item.id === kind);
    const character = yier && !bubu ? '一二' : bubu && !yier ? '布布' : undefined;
    const label = yier?.label ?? bubu?.label ?? idleDescription(kind).replace(/^正在/, '');
    return [{ kind, label, character, ms: action.durationMs, ai: isAiAction(kind) }];
  });
  return [
    ...short,
    ...Object.entries(persistent).map(([kind, { label, holdMs }]) => ({ kind, label, holdMs, ai: false })),
  ];
}
