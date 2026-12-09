import type { Character } from './bearScene';

/**
 * 角色清单收敛。
 *
 * 球球的形象还没做完，不在这条主线上；等形象定稿后再从 `wip/cat` 分支并进来。
 * 所有来源（配置、对端、DOM）的角色值都要过这道收敛，避免出现画不出来的角色。
 */
export function visibleCharacter(value: unknown): Character {
  return value === '布布' ? '布布' : '一二';
}
