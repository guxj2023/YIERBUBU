import type { AccessorySummary, AccessoryVariantSummary, LegacyCharacterName } from './characters/types';

export const BUILTIN_AIRPODS_MAX_ID = 'airpodsMax';
export const EARPODS_MODEL_ID = 'earPods';
export const BEIHAI_BEAR_MODEL_ID = 'beihaiBear';
export type HeadphoneModel = typeof HEADPHONE_MODELS[number]['id'];
export type OverEarColor = AirPodsMaxColor | BeihaiBearColor;
export type WornHeadphones = OverEarColor | typeof EARPODS_MODEL_ID | null;

export function isHeadphoneModel(value: unknown): value is HeadphoneModel {
  return value === BUILTIN_AIRPODS_MAX_ID || value === EARPODS_MODEL_ID || value === BEIHAI_BEAR_MODEL_ID;
}

/** 某型号下的合法配色：BearPods 没有配色，北海巨熊用另一套色号。 */
export function resolveHeadphoneColor(model: HeadphoneModel, color: unknown): OverEarColor | null {
  if (model === EARPODS_MODEL_ID || typeof color !== 'string') return null;
  if (model === BEIHAI_BEAR_MODEL_ID) return isBeihaiBearColor(color) ? color : null;
  return isAirPodsMaxColor(color) ? color : null;
}

export const BUILTIN_HAT_ID = 'hat';

/** 内置帽子的款式（id 与 src/hat/geometry.ts 的 HatId 白名单一致）。 */
export const BUILTIN_HAT_STYLES: readonly AccessoryVariantSummary[] = Object.freeze([
  Object.freeze({ id: 'huangdi', label: '皇上帽' }),
  Object.freeze({ id: 'mian', label: '帝王帽' }),
  Object.freeze({ id: 'beanie', label: '毛线帽' }),
  Object.freeze({ id: 'crown', label: '皇冠' }),
  Object.freeze({ id: 'graduation', label: '学士帽' }),
  Object.freeze({ id: 'santa', label: '圣诞帽' }),
  Object.freeze({ id: 'wizard', label: '魔法帽' }),
  Object.freeze({ id: 'magician', label: '魔术帽' }),
]);

export type AirPodsMaxColor =
  | 'silver'
  | 'midnight'
  | 'starlight'
  | 'blue'
  | 'purple'
  | 'orange';

export interface AirPodsMaxColorSpec extends AccessoryVariantSummary {
  readonly id: AirPodsMaxColor;
  readonly label: string;
  readonly swatch: string;
}

// 苹果官网 AirPods Max 配色（经典银白 + USB-C 午夜黑 / 星光色 / 蓝色 / 紫色 / 橙色）。
export const AIRPODS_MAX_COLORS: readonly AirPodsMaxColorSpec[] = Object.freeze([
  Object.freeze({ id: 'silver', label: '银白色', swatch: '#eef1f6' }),
  Object.freeze({ id: 'midnight', label: '午夜黑', swatch: '#2b2e36' }),
  Object.freeze({ id: 'starlight', label: '星光色', swatch: '#ede4d4' }),
  Object.freeze({ id: 'blue', label: '蓝色', swatch: '#8faec9' }),
  Object.freeze({ id: 'purple', label: '紫色', swatch: '#bfb0da' }),
  Object.freeze({ id: 'orange', label: '橙色', swatch: '#ed9b6c' }),
]);

const AIRPODS_MAX_COLOR_SET = new Set<string>(AIRPODS_MAX_COLORS.map((c) => c.id));

export function isAirPodsMaxColor(value: string | null | undefined): value is AirPodsMaxColor {
  return typeof value === 'string' && AIRPODS_MAX_COLOR_SET.has(value);
}

export function defaultAirPodsMaxColorFor(character: LegacyCharacterName): AirPodsMaxColor {
  return character === '布布' ? 'midnight' : 'silver';
}

export function resolveAirPodsMaxColor(
  character: LegacyCharacterName,
  configuredColor?: string | null,
): AirPodsMaxColor {
  return isAirPodsMaxColor(configuredColor) ? configuredColor : defaultAirPodsMaxColorFor(character);
}

export const BEIHAI_BEAR_COLORS = [
  { id: 'bear-black', label: '黑色', swatch: '#33373f' },
  { id: 'bear-pink', label: '粉色', swatch: '#ffafc4' },
  { id: 'bear-cat-black', label: '萌猫版黑色', swatch: 'linear-gradient(135deg, #33373f 60%, #2df516 60%)' },
  { id: 'bear-cat-pink', label: '萌猫版粉色', swatch: 'linear-gradient(135deg, #ffafc4 60%, #fff 60%)' },
] as const satisfies readonly AccessoryVariantSummary[];
export type BeihaiBearColor = typeof BEIHAI_BEAR_COLORS[number]['id'];

export function isBeihaiBearColor(value?: string | null): value is BeihaiBearColor {
  return BEIHAI_BEAR_COLORS.some((color) => color.id === value);
}

export function resolveBeihaiBearColor(character: LegacyCharacterName, color?: string | null): BeihaiBearColor {
  return isBeihaiBearColor(color) ? color : character === '布布' ? 'bear-black' : 'bear-pink';
}

// 原键保存总开关、型号和 Max 配色，北海巨熊的颜色单独记忆。
const HEADPHONE_KEY = accessoryStorageKey('builtin', '', BUILTIN_AIRPODS_MAX_ID);
export const BEIHAI_COLOR_KEY = accessoryStorageKey('builtin', '', BEIHAI_BEAR_MODEL_ID);
export const HEADPHONE_MODELS = Object.freeze([
  Object.freeze({ id: BUILTIN_AIRPODS_MAX_ID, label: 'BearPods Max' }),
  Object.freeze({ id: EARPODS_MODEL_ID, label: 'BearPods' }),
  Object.freeze({ id: BEIHAI_BEAR_MODEL_ID, label: '北海巨熊' }),
]);

export function builtinAccessoriesFor(character: LegacyCharacterName): readonly AccessorySummary[] {
  return Object.freeze([
    Object.freeze({
      id: BUILTIN_AIRPODS_MAX_ID,
      label: '佩戴耳机',
      defaultModel: BUILTIN_AIRPODS_MAX_ID,
      models: HEADPHONE_MODELS,
      defaultVariant: defaultAirPodsMaxColorFor(character),
      variants: AIRPODS_MAX_COLORS,
    }),
    Object.freeze({
      id: BUILTIN_HAT_ID,
      label: '帽子',
      defaultEnabled: false,
      defaultVariant: 'huangdi',
      variantLabel: '款式',
      variants: BUILTIN_HAT_STYLES,
    }),
  ]);
}

export interface SavedAccessoryState {
  readonly enabled: boolean;
  readonly model?: string | null;
  readonly variant?: string | null;
}

// 新旧配置共用入口，旧版只有 headphones 开关，未知型号也回退到 Max。
export function headphonePreference(
  accessories: Readonly<Record<string, SavedAccessoryState>> = {}, legacyEnabled = false,
) {
  const saved = accessories[HEADPHONE_KEY];
  const model = HEADPHONE_MODELS.find((m) => m.id === saved?.model)?.id ?? BUILTIN_AIRPODS_MAX_ID;
  const bear = model === BEIHAI_BEAR_MODEL_ID;
  const variant = bear ? accessories[BEIHAI_COLOR_KEY]?.variant : saved?.variant;
  const validColor = bear ? isBeihaiBearColor : isAirPodsMaxColor;
  return {
    enabled: saved?.enabled ?? legacyEnabled,
    model,
    color: validColor(variant) ? variant : null,
  };
}

export function accessoryStorageKey(packId: string, memberId: string, accessoryId: string): string {
  return packId === 'builtin' || packId === 'builtin.yierbubu'
    ? `builtin:${accessoryId}`
    : `${packId}:${memberId}:${accessoryId}`;
}
