import './petMenu.css';
import type { Character } from './bearScene';
import type { MenuActionSummary } from './characters/types';
import { tauri, type CharacterSelection, type CharacterSelectionSnapshot, type PetPreferences } from './desktopApi';
import {
  AIRPODS_MAX_COLORS,
  BEIHAI_BEAR_COLORS,
  BEIHAI_BEAR_MODEL_ID,
  BUILTIN_AIRPODS_MAX_ID,
  EARPODS_MODEL_ID,
  HEADPHONE_MODELS,
  headphonePreference,
  resolveAirPodsMaxColor,
  resolveBeihaiBearColor,
} from './accessories';

interface MenuHeadphones {
  enabled: boolean;
  model: string;
  color: string;
}

interface MenuRoom {
  room: string;
  nickname: string;
  autoJoin: boolean;
  joined: boolean;
  connected: boolean;
}

interface PetMenuState {
  paused: boolean;
  character: Character;
  /** 当前戴的帽子（hat.ts 白名单里的 ID；未知值按不戴处理）。 */
  hat?: string | null;
  /** 当前耳机偏好（佩戴 / 型号 / 颜色）。 */
  headphones?: MenuHeadphones;
  /** 当前尺寸百分比（25–150）。 */
  scale?: number;
  /** 当前透明度百分比（10–100）。 */
  opacity?: number;
  /** 陪伴房间状态；中继未启动时为 null。 */
  room?: MenuRoom | null;
  /** 非空 = 从对方窗口打开的，只显示互动（揉头 / 捏脸 / 叠叠乐）。 */
  peerId?: string | null;
  /** 那个对端的角色。菜单主题跟它走。 */
  peerCharacter?: string | null;
  selection?: CharacterSelection;
  selectionVersion?: number;
  isBuiltin?: boolean;
  theme?: 'warm' | 'cool';
  switchLabel?: string;
  menuActions?: readonly MenuActionSummary[];
  expandLeft?: boolean;
  layoutSeq?: number;
}

type MenuActionPayload =
  | string
  | { interact: string }
  | { interactAction: { actionId: string; selectionVersion: number } }
  | { hat: string }
  | { headphones: boolean }
  | { headphoneModel: string }
  | { headphoneColor: string }
  | { scale: number }
  | { opacity: number }
  | { touchPeer: { kind: 'rub' | 'pinch' | 'headStack' } };
type CategoryId = 'eat' | 'drink' | 'do';

/** 尺寸 / 透明度预设档位，与 desktop.rs 的 MENU_SCALE_PRESETS / MENU_OPACITY_PRESETS 一致。 */
const SCALE_PRESETS = [25, 42, 60, 80, 100, 120, 150];
const OPACITY_PRESETS = [100, 90, 80, 70, 60, 50, 40, 30, 20, 10];

const stage = document.querySelector<HTMLDivElement>('#menu-stage')!;
const peerMenu = document.querySelector<HTMLDivElement>('#menu-peer')!;
const rootMenu = document.querySelector<HTMLDivElement>('#menu-root')!;
let peerMode = false;
const interactTrigger = document.querySelector<HTMLButtonElement>('#interact-trigger')!;
const interactMenu = document.querySelector<HTMLDivElement>('#submenu-interact')!;
const customInteractMenu = document.querySelector<HTMLDivElement>('#submenu-custom-interact')!;
const switchCharacter = document.querySelector<HTMLButtonElement>('#switch-character')!;
const pause = document.querySelector<HTMLButtonElement>('#pause')!;
const hatTrigger = document.querySelector<HTMLButtonElement>('#hat-trigger')!;
const hatMenu = document.querySelector<HTMLDivElement>('#submenu-hat')!;
const headphonesTrigger = document.querySelector<HTMLButtonElement>('#headphones-trigger')!;
const headphonesMenu = document.querySelector<HTMLDivElement>('#submenu-headphones')!;
const roomTrigger = document.querySelector<HTMLButtonElement>('#room-trigger')!;
const roomMenu = document.querySelector<HTMLDivElement>('#submenu-room')!;
const roomNote = document.querySelector<HTMLDivElement>('#room-note')!;
const roomLeave = document.querySelector<HTMLButtonElement>('#room-leave')!;
const scaleTrigger = document.querySelector<HTMLButtonElement>('#scale-trigger')!;
const scaleMenu = document.querySelector<HTMLDivElement>('#submenu-scale')!;
const opacityTrigger = document.querySelector<HTMLButtonElement>('#opacity-trigger')!;
const opacityMenu = document.querySelector<HTMLDivElement>('#submenu-opacity')!;
const exclusiveInteract = document.querySelector<HTMLButtonElement>('#exclusive-interact')!;

const categoryTriggers = [...interactMenu.querySelectorAll<HTMLButtonElement>('[data-category]')];
const categoryPanels = new Map<CategoryId, HTMLDivElement>();
for (const panel of document.querySelectorAll<HTMLDivElement>('[data-category-panel]')) {
  const id = panel.dataset.categoryPanel as CategoryId | undefined;
  if (id) categoryPanels.set(id, panel);
}

const stageMargin = 5;
const panelGap = 4;
const panelHeaderOffset = 5;
const closeDelayMs = 140;
const switchCategoryDelayMs = 90;

interface MenuLayoutMetrics {
  rootWidth: number;
  level2Width: number;
  level3Width: number;
  width: number;
  height: number;
}

interface SubmenuDef {
  id: string;
  trigger: HTMLButtonElement;
  panel: HTMLDivElement;
}

const submenus: SubmenuDef[] = [
  { id: 'hat', trigger: hatTrigger, panel: hatMenu },
  { id: 'headphones', trigger: headphonesTrigger, panel: headphonesMenu },
  { id: 'room', trigger: roomTrigger, panel: roomMenu },
  { id: 'interact', trigger: interactTrigger, panel: interactMenu },
  { id: 'scale', trigger: scaleTrigger, panel: scaleMenu },
  { id: 'opacity', trigger: opacityTrigger, panel: opacityMenu },
];

let expandLeft = false;
let openSubmenuId: string | null = null;
let activeCategory: CategoryId | null = null;
let usingCustomInteract = false;
let hasInteractSubmenu = true;
let currentSelectionVersion = 0;
let currentState: PetMenuState | null = null;
let closeTimer: number | undefined;
let switchTimer: number | undefined;
let refreshInFlight: Promise<void> | null = null;
let refreshQueued = false;
let lastMetrics: MenuLayoutMetrics = {
  rootWidth: 170,
  level2Width: 126,
  level3Width: 126,
  width: 434,
  height: 300,
};

function clearTimers() {
  window.clearTimeout(closeTimer);
  closeTimer = undefined;
  window.clearTimeout(switchTimer);
  switchTimer = undefined;
}

function menuItems(panel: HTMLElement): HTMLButtonElement[] {
  return [...panel.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemradio"]')].filter((el) => !el.hidden);
}

function activeInteractPanel(): HTMLDivElement {
  return usingCustomInteract ? customInteractMenu : interactMenu;
}

function submenuPanel(def: SubmenuDef): HTMLDivElement {
  return def.id === 'interact' ? activeInteractPanel() : def.panel;
}

function submenuById(id: string): SubmenuDef | undefined {
  return submenus.find((item) => item.id === id);
}

function submenuForTrigger(trigger: HTMLButtonElement): SubmenuDef | undefined {
  return submenus.find((item) => item.trigger === trigger);
}

function submenuForPanel(panel: HTMLElement): SubmenuDef | undefined {
  if (panel === customInteractMenu) return submenuById('interact');
  return submenus.find((item) => item.panel === panel);
}

/** 当前可见的二级子菜单（隐藏入口的外部角色包不参与测量）。 */
function visibleSubmenus(): SubmenuDef[] {
  return submenus.filter((item) => !item.trigger.hidden);
}

function measurePanel(panel: HTMLDivElement, naturalHeight = true): { width: number; height: number } {
  const wasHidden = panel.hidden;
  const previousMaxHeight = panel.style.maxHeight;
  const previousOverflowY = panel.style.overflowY;
  if (naturalHeight) {
    panel.style.maxHeight = 'none';
    panel.style.overflowY = 'visible';
  }
  if (wasHidden) panel.hidden = false;
  const rect = panel.getBoundingClientRect();
  const width = Math.ceil(Math.max(panel.offsetWidth, rect.width));
  const height = Math.ceil(Math.max(panel.offsetHeight, rect.height));
  if (wasHidden) panel.hidden = true;
  if (naturalHeight) {
    panel.style.maxHeight = previousMaxHeight;
    panel.style.overflowY = previousOverflowY;
  }
  return { width, height };
}

function measureCurrentMetrics(naturalHeight = true): MenuLayoutMetrics {
  if (peerMode) {
    const peer = measurePanel(peerMenu, naturalHeight);
    return {
      rootWidth: peer.width,
      level2Width: 0,
      level3Width: 0,
      width: stageMargin * 2 + peer.width,
      height: stageMargin * 2 + peer.height,
    };
  }
  const root = measurePanel(rootMenu, naturalHeight);
  let level2Width = 0;
  let level2Height = 0;
  for (const def of visibleSubmenus()) {
    if (def.id === 'interact' && !hasInteractSubmenu) continue;
    const size = measurePanel(submenuPanel(def), naturalHeight);
    if (size.width > level2Width) level2Width = size.width;
    if (size.height > level2Height) level2Height = size.height;
  }
  let level3Width = 0;
  let level3Height = 0;
  if (!usingCustomInteract) {
    for (const panel of categoryPanels.values()) {
      const size = measurePanel(panel, naturalHeight);
      if (size.width > level3Width) level3Width = size.width;
      if (size.height > level3Height) level3Height = size.height;
    }
  }
  const width = stageMargin * 2 + root.width
    + (level2Width > 0 ? panelGap + level2Width : 0)
    + (level3Width > 0 ? panelGap + level3Width : 0);
  const height = stageMargin * 2 + Math.max(root.height, level2Height, level3Height);
  return {
    rootWidth: root.width,
    level2Width,
    level3Width,
    width,
    height,
  };
}

function applyPanelOffsets(metrics: MenuLayoutMetrics = lastMetrics) {
  const viewportWidth = window.innerWidth || metrics.width;
  const useCompact = viewportWidth > 0 && viewportWidth < metrics.width;
  stage.classList.toggle('compact', useCompact);
  const liveRootWidth = measurePanel(rootMenu, false).width;
  const activeMetrics = useCompact
    ? measureCurrentMetrics(false)
    : { ...metrics, rootWidth: Math.max(metrics.rootWidth, liveRootWidth) };
  const activeLevel3Width = activeCategory
    ? measurePanel(categoryPanels.get(activeCategory)!, false).width
    : activeMetrics.level3Width;
  const idealLevel2 = stageMargin + activeMetrics.rootWidth + panelGap;
  const idealLevel3 = idealLevel2 + activeMetrics.level2Width + panelGap;
  let level2 = Math.min(idealLevel2, Math.max(stageMargin, viewportWidth - stageMargin - activeMetrics.level2Width));
  let level3 = Math.min(idealLevel3, Math.max(stageMargin, viewportWidth - stageMargin - activeLevel3Width));
  // If even compact 3-column layout exceeds a narrow work area, keep level 2 and level 3
  // non-overlapping by shifting level 2 beside level 3 while a level-3 panel is open.
  if (activeCategory && level2 + activeMetrics.level2Width + panelGap > level3) {
    level2 = Math.max(stageMargin, level3 - panelGap - activeMetrics.level2Width);
    level3 = Math.max(level2 + activeMetrics.level2Width + panelGap, level3);
    level3 = Math.min(level3, Math.max(stageMargin, viewportWidth - stageMargin - activeLevel3Width));
  }
  stage.style.setProperty('--level-2-offset', `${Math.round(level2)}px`);
  stage.style.setProperty('--level-3-offset', `${Math.round(level3)}px`);
}

function measureMenuLayout(): MenuLayoutMetrics {
  const wasCompact = stage.classList.contains('compact');
  if (wasCompact) stage.classList.remove('compact');
  lastMetrics = measureCurrentMetrics();
  applyPanelOffsets(lastMetrics);
  return lastMetrics;
}

function positionPanel(panel: HTMLDivElement, trigger: HTMLButtonElement) {
  const stageRect = stage.getBoundingClientRect();
  const triggerRect = trigger.getBoundingClientRect();
  const availableHeight = window.innerHeight > 0 ? Math.min(stageRect.height, window.innerHeight) : stageRect.height;
  const maxPanelHeight = Math.max(1, availableHeight - stageMargin * 2);
  panel.classList.remove('is-scrollable');
  const naturalHeight = panel.offsetHeight;
  const scrollable = naturalHeight > maxPanelHeight;
  panel.classList.toggle('is-scrollable', scrollable);
  const panelHeight = scrollable ? maxPanelHeight : naturalHeight;
  const maxTop = Math.max(stageMargin, availableHeight - stageMargin - panelHeight);
  const desiredTop = triggerRect.top - stageRect.top - panelHeaderOffset;
  const top = Math.min(maxTop, Math.max(stageMargin, desiredTop));
  panel.style.top = `${Math.round(top)}px`;
}

function repositionOpenPanels() {
  applyPanelOffsets();
  for (const def of submenus) {
    if (def.trigger.hidden) continue;
    const panel = submenuPanel(def);
    if (!panel.hidden) positionPanel(panel, def.trigger);
  }
  if (activeCategory) {
    const trigger = categoryTriggers.find((item) => item.dataset.category === activeCategory);
    const panel = categoryPanels.get(activeCategory);
    if (trigger && panel && !panel.hidden) positionPanel(panel, trigger);
  }
}

function closeCategoryMenu() {
  window.clearTimeout(switchTimer);
  switchTimer = undefined;
  activeCategory = null;
  for (const trigger of categoryTriggers) {
    trigger.setAttribute('aria-expanded', 'false');
  }
  for (const panel of categoryPanels.values()) {
    panel.hidden = true;
    panel.classList.remove('is-scrollable');
  }
  applyPanelOffsets();
}

function closeSubmenus() {
  clearTimers();
  closeCategoryMenu();
  for (const def of submenus) {
    def.panel.hidden = true;
    def.panel.classList.remove('is-scrollable');
    def.trigger.setAttribute('aria-expanded', 'false');
  }
  customInteractMenu.hidden = true;
  customInteractMenu.classList.remove('is-scrollable');
  openSubmenuId = null;
}

function focusSubmenuDefault(panel: HTMLDivElement) {
  const checked = panel.querySelector<HTMLButtonElement>('[aria-checked="true"]');
  (checked ?? menuItems(panel)[0])?.focus();
}

function openSubmenu(id: string) {
  const def = submenuById(id);
  if (!def || def.trigger.hidden) return;
  clearTimers();
  if (openSubmenuId === id) return;
  closeCategoryMenu();
  for (const other of submenus) {
    if (other.id === id) continue;
    other.panel.hidden = true;
    other.trigger.setAttribute('aria-expanded', 'false');
  }
  customInteractMenu.hidden = true;
  openSubmenuId = id;
  applyPanelOffsets();
  const panel = submenuPanel(def);
  panel.hidden = false;
  def.trigger.setAttribute('aria-expanded', 'true');
  positionPanel(panel, def.trigger);
}

function openCategoryMenu(category: CategoryId) {
  openSubmenu('interact');
  window.clearTimeout(switchTimer);
  switchTimer = undefined;
  if (activeCategory === category) return;
  closeCategoryMenu();
  const trigger = categoryTriggers.find((item) => item.dataset.category === category);
  const panel = categoryPanels.get(category);
  if (!trigger || !panel) return;
  activeCategory = category;
  applyPanelOffsets();
  trigger.setAttribute('aria-expanded', 'true');
  panel.hidden = false;
  positionPanel(panel, trigger);
}

function scheduleCloseSubmenus() {
  if (openSubmenuId === null) return;
  window.clearTimeout(closeTimer);
  closeTimer = window.setTimeout(closeSubmenus, closeDelayMs);
}

function scheduleCategorySwitch(category: CategoryId) {
  window.clearTimeout(closeTimer);
  closeTimer = undefined;
  if (!activeCategory) {
    openCategoryMenu(category);
    return;
  }
  if (activeCategory === category) {
    window.clearTimeout(switchTimer);
    switchTimer = undefined;
    return;
  }
  window.clearTimeout(switchTimer);
  switchTimer = window.setTimeout(() => {
    switchTimer = undefined;
    openCategoryMenu(category);
  }, switchCategoryDelayMs);
}

function applyHat(hat: unknown) {
  const current = typeof hat === 'string' ? hat : 'none';
  for (const item of hatMenu.querySelectorAll<HTMLButtonElement>('[data-hat]')) {
    item.setAttribute('aria-checked', String(item.dataset.hat === current));
  }
}

function applyCharacter(character: Character) {
  document.documentElement.dataset.character = character;
  document.documentElement.dataset.theme = character === '布布' ? 'cool' : 'warm';
  switchCharacter.textContent = character === '布布' ? '让一二交班' : '让布布交班';
  if (character === '布布') {
    exclusiveInteract.textContent = '抠鼻屎';
    exclusiveInteract.dataset.interact = 'nosePick';
  } else {
    exclusiveInteract.textContent = '补妆';
    exclusiveInteract.dataset.interact = 'makeup';
  }
}

// ---- 动态子菜单（耳机 / 尺寸 / 透明度 / 房间） ----

function groupLabel(text: string): HTMLDivElement {
  const label = document.createElement('div');
  label.className = 'menu-group-label';
  label.setAttribute('role', 'presentation');
  label.textContent = text;
  return label;
}

function radioButton(label: string, checked: boolean): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('role', 'menuitemradio');
  btn.setAttribute('aria-checked', String(checked));
  btn.textContent = label;
  return btn;
}

function colorButton(label: string, swatch: string | undefined, checked: boolean): HTMLButtonElement {
  const btn = radioButton('', checked);
  if (swatch) {
    const dot = document.createElement('span');
    dot.className = 'menu-swatch';
    dot.style.background = swatch;
    dot.setAttribute('aria-hidden', 'true');
    btn.append(dot);
  }
  btn.append(document.createTextNode(label));
  return btn;
}

function renderHeadphonesMenu(state: PetMenuState): void {
  const hp = state.headphones ?? { enabled: false, model: BUILTIN_AIRPODS_MAX_ID, color: '' };
  const character = state.character === '布布' ? '布布' : '一二';
  headphonesMenu.replaceChildren();

  headphonesMenu.append(groupLabel('佩戴'));
  const off = radioButton('不戴耳机', !hp.enabled);
  off.addEventListener('click', () => dismiss({ headphones: false }));
  const on = radioButton('戴上耳机', hp.enabled);
  on.addEventListener('click', () => dismiss({ headphones: true }));
  headphonesMenu.append(off, on);

  headphonesMenu.append(groupLabel('型号'));
  for (const model of HEADPHONE_MODELS) {
    const btn = radioButton(model.label, hp.model === model.id);
    btn.dataset.hpModel = model.id;
    btn.addEventListener('click', () => dismiss({ headphoneModel: model.id }));
    headphonesMenu.append(btn);
  }

  const colors: readonly { id: string; label: string; swatch?: string }[] = hp.model === BEIHAI_BEAR_MODEL_ID
    ? BEIHAI_BEAR_COLORS
    : hp.model === EARPODS_MODEL_ID
      ? []
      : AIRPODS_MAX_COLORS;
  if (colors.length > 0) {
    headphonesMenu.append(groupLabel('颜色'));
    const activeColor = hp.model === BEIHAI_BEAR_MODEL_ID
      ? (BEIHAI_BEAR_COLORS.some((c) => c.id === hp.color) ? hp.color : resolveBeihaiBearColor(character, hp.color))
      : resolveAirPodsMaxColor(character, hp.color);
    for (const color of colors) {
      const btn = colorButton(color.label, color.swatch, color.id === activeColor);
      btn.dataset.hpColor = color.id;
      btn.addEventListener('click', () => dismiss({ headphoneColor: color.id }));
      headphonesMenu.append(btn);
    }
  }
}

function renderPresetMenu(
  panel: HTMLDivElement,
  presets: readonly number[],
  current: number | undefined,
  toPayload: (value: number) => MenuActionPayload,
): void {
  panel.replaceChildren();
  for (const value of presets) {
    const btn = radioButton(`${value}%`, value === current);
    btn.dataset.preset = String(value);
    btn.addEventListener('click', () => dismiss(toPayload(value)));
    panel.append(btn);
  }
}

function renderRoomMenu(state: PetMenuState): void {
  const room = state.room;
  if (!room) {
    roomNote.textContent = '中继未启动';
    roomLeave.hidden = true;
    return;
  }
  if (room.joined) {
    roomNote.textContent = room.connected ? `已加入「${room.room}」` : `正在加入「${room.room}」…`;
    roomLeave.hidden = false;
  } else {
    roomNote.textContent = room.room ? '在线，未加入房间' : '在线，还没设置房间';
    roomLeave.hidden = true;
  }
}

function renderDynamicMenus(state: PetMenuState): void {
  renderHeadphonesMenu(state);
  renderPresetMenu(scaleMenu, SCALE_PRESETS, state.scale, (value) => ({ scale: value }));
  renderPresetMenu(opacityMenu, OPACITY_PRESETS, state.opacity, (value) => ({ opacity: value }));
  renderRoomMenu(state);
}

function applyMenuState(state: PetMenuState) {
  currentState = state;
  currentSelectionVersion = state.selectionVersion ?? 0;
  // 对方窗口右键：切到互动面板，主菜单整组藏起来；主题跟「右键的是谁」走。
  peerMode = Boolean(state.peerId);
  peerMenu.hidden = !peerMode;
  rootMenu.hidden = peerMode;
  if (peerMode) {
    applyCharacter(state.peerCharacter === '布布' ? '布布' : '一二');
    return;
  }
  renderDynamicMenus(state);
  const isBuiltin = state.isBuiltin !== false;
  if (isBuiltin) {
    usingCustomInteract = false;
    hasInteractSubmenu = true;
    interactTrigger.hidden = false;
    hatTrigger.hidden = false;
    headphonesTrigger.hidden = false;
    applyCharacter(state.character);
    applyHat(state.hat);
    if (state.switchLabel) switchCharacter.textContent = state.switchLabel;
    if (state.theme) document.documentElement.dataset.theme = state.theme;
    return;
  }

  delete document.documentElement.dataset.character;
  hatTrigger.hidden = true;
  headphonesTrigger.hidden = true;
  document.documentElement.dataset.theme = state.theme === 'cool' ? 'cool' : 'warm';
  switchCharacter.textContent = state.switchLabel || '切换搭档';

  const actions = state.menuActions ?? [];
  usingCustomInteract = true;
  hasInteractSubmenu = actions.length > 0;
  interactTrigger.hidden = !hasInteractSubmenu;
  closeSubmenus();
  customInteractMenu.replaceChildren();
  for (const action of actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'menuitem');
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      dismiss({
        interactAction: {
          actionId: action.id,
          selectionVersion: currentSelectionVersion,
        },
      });
    });
    customInteractMenu.append(btn);
  }
}

function applyExpand(left: boolean) {
  expandLeft = left;
  document.documentElement.dataset.expand = left ? 'left' : 'right';
}

let closing = false;

async function syncWindowSize(metrics: MenuLayoutMetrics, layoutSeq: number): Promise<boolean> {
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  if (!(viewportWidth > 0 && viewportHeight > 0)) return false;
  if (
    viewportWidth >= metrics.width
    && viewportWidth - metrics.width <= 2
    && viewportHeight >= metrics.height
    && viewportHeight - metrics.height <= 2
  ) {
    return false;
  }
  const adjustedExpandLeft = await tauri!.core.invoke<boolean>('fit_pet_menu', {
    width: metrics.width,
    height: metrics.height,
    rootWidth: metrics.rootWidth + stageMargin * 2,
    viewportWidth,
    viewportHeight,
    layoutSeq,
  });
  applyExpand(adjustedExpandLeft);
  applyPanelOffsets(metrics);
  return true;
}

async function runRefreshPass(): Promise<boolean> {
  const state = await tauri!.core.invoke<PetMenuState>('pet_menu_state');
  const { paused, expandLeft: left, layoutSeq = 0 } = state;
  applyMenuState(state);
  if (left !== undefined) applyExpand(left);
  pause.textContent = paused ? '恢复键鼠响应' : '暂停键鼠响应';
  pause.dataset.action = paused ? 'resume' : 'pause';
  const metrics = measureMenuLayout();
  return syncWindowSize(metrics, layoutSeq);
}

function refresh(): Promise<void> {
  if (!tauri) {
    measureMenuLayout();
    stage.style.visibility = '';
    return Promise.resolve();
  }
  if (refreshInFlight) {
    refreshQueued = true;
    return refreshInFlight;
  }
  refreshInFlight = (async () => {
    try {
      let resized = await runRefreshPass();
      while (refreshQueued) {
        refreshQueued = false;
        if (resized) {
          await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
        }
        resized = await runRefreshPass();
      }
    } finally {
      refreshInFlight = null;
      stage.style.visibility = '';
    }
  })();
  return refreshInFlight;
}

function opened() {
  closing = false;
  closeSubmenus();
  // 窗口是复用的：上次关的时候 peerMenu / rootMenu 的 hidden 留着，先藏一帧等 refresh。
  if (tauri) stage.style.visibility = 'hidden';
  void refresh().then(() => {
    // A hidden button cannot take focus. Don't steal it back from a submenu.
    if (!closing && document.hasFocus() && document.activeElement === document.body) {
      menuItems(peerMode ? peerMenu : rootMenu)[0]?.focus({ preventScroll: true });
    }
  }).catch(console.error);
}

function dismiss(action?: MenuActionPayload) {
  if (closing) return;
  closing = true;
  closeSubmenus();
  void tauri?.core.invoke('close_pet_menu', { action: action ?? null }).catch(console.error);
}

for (const item of peerMenu.querySelectorAll<HTMLButtonElement>('[data-touch]')) {
  item.addEventListener('click', () => {
    const kind = item.dataset.touch;
    if (kind === 'rub' || kind === 'pinch' || kind === 'headStack') dismiss({ touchPeer: { kind } });
  });
}
for (const item of rootMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')) {
  const def = submenuForTrigger(item);
  if (def) {
    item.addEventListener('pointerenter', () => openSubmenu(def.id));
    item.addEventListener('click', (event) => {
      openSubmenu(def.id);
      if (event.detail === 0) focusSubmenuDefault(submenuPanel(def));
    });
  } else {
    item.addEventListener('pointerenter', () => scheduleCloseSubmenus());
    item.addEventListener('click', () => dismiss(item.dataset.action));
  }
}

for (const def of submenus) {
  def.panel.addEventListener('pointerenter', () => {
    window.clearTimeout(closeTimer);
    closeTimer = undefined;
  });
}
customInteractMenu.addEventListener('pointerenter', () => {
  window.clearTimeout(closeTimer);
  closeTimer = undefined;
});
for (const item of hatMenu.querySelectorAll<HTMLButtonElement>('[data-hat]')) {
  item.addEventListener('click', () => {
    if (item.dataset.hat) dismiss({ hat: item.dataset.hat });
  });
}
for (const item of roomMenu.querySelectorAll<HTMLButtonElement>('[data-action]')) {
  item.addEventListener('click', () => {
    if (item.dataset.action) dismiss(item.dataset.action);
  });
}

for (const trigger of categoryTriggers) {
  const category = trigger.dataset.category as CategoryId | undefined;
  if (!category) continue;
  trigger.addEventListener('pointerenter', () => scheduleCategorySwitch(category));
  trigger.addEventListener('click', (event) => {
    openCategoryMenu(category);
    if (event.detail === 0) {
      const panel = categoryPanels.get(category);
      if (panel) menuItems(panel)[0]?.focus();
    }
  });
}

for (const panel of categoryPanels.values()) {
  panel.addEventListener('pointerenter', () => {
    clearTimers();
  });
  for (const item of panel.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')) {
    item.addEventListener('click', () => {
      if (item.dataset.interact) dismiss({ interact: item.dataset.interact });
    });
  }
}

document.addEventListener('pointerdown', (event) => {
  if (!(event.target instanceof Element) || !event.target.closest('[role="menu"]')) {
    dismiss();
  }
});

document.addEventListener('keydown', (event) => {
  const active = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
  const activePanel = active?.closest<HTMLDivElement>('[role="menu"]') ?? rootMenu;
  const panelItems = menuItems(activePanel);
  const current = active ? panelItems.indexOf(active) : -1;
  const openKey = expandLeft ? 'ArrowLeft' : 'ArrowRight';
  const closeKey = expandLeft ? 'ArrowRight' : 'ArrowLeft';
  const closeLevel2 = (): boolean => {
    const def = submenuForPanel(activePanel);
    if (!def) return false;
    event.preventDefault();
    closeSubmenus();
    def.trigger.focus();
    return true;
  };

  switch (event.key) {
    case 'Tab':
      event.preventDefault();
      dismiss();
      return;
    case 'Escape':
      event.preventDefault();
      if (activePanel.dataset.categoryPanel) {
        const trigger = categoryTriggers.find((item) => item.dataset.category === activeCategory);
        closeCategoryMenu();
        trigger?.focus();
      } else if (closeLevel2()) {
        // 已收起并回到触发项
      } else {
        dismiss();
      }
      return;
    case openKey:
      if (active && submenuForTrigger(active)) {
        const def = submenuForTrigger(active)!;
        event.preventDefault();
        openSubmenu(def.id);
        focusSubmenuDefault(submenuPanel(def));
        return;
      }
      if (active?.dataset.category) {
        const category = active.dataset.category as CategoryId;
        event.preventDefault();
        openCategoryMenu(category);
        const panel = categoryPanels.get(category);
        if (panel) menuItems(panel)[0]?.focus();
        return;
      }
      return;
    case closeKey:
      if (activePanel.dataset.categoryPanel) {
        const trigger = categoryTriggers.find((item) => item.dataset.category === activeCategory);
        event.preventDefault();
        closeCategoryMenu();
        trigger?.focus();
        return;
      }
      closeLevel2();
      return;
    case 'Home':
      if (!panelItems.length) return;
      event.preventDefault();
      panelItems[0].focus();
      panelItems[0].scrollIntoView({ block: 'nearest' });
      return;
    case 'End':
      if (!panelItems.length) return;
      event.preventDefault();
      panelItems[panelItems.length - 1].focus();
      panelItems[panelItems.length - 1].scrollIntoView({ block: 'nearest' });
      return;
    case 'ArrowDown':
      if (!panelItems.length) return;
      event.preventDefault();
      {
        const next = panelItems[(current + 1) % panelItems.length];
        next.focus();
        next.scrollIntoView({ block: 'nearest' });
      }
      return;
    case 'ArrowUp':
      if (!panelItems.length) return;
      event.preventDefault();
      {
        const prev = panelItems[(current - 1 + panelItems.length) % panelItems.length];
        prev.focus();
        prev.scrollIntoView({ block: 'nearest' });
      }
      return;
    default:
      return;
  }
});

document.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  if (!(event.target instanceof Element) || !event.target.closest('[role="menu"]')) {
    dismiss();
  }
});

const currentWindow = tauri?.window.getCurrentWindow();
void currentWindow?.listen<PetPreferences>('pet-preferences', ({ payload }) => {
  if (!usingCustomInteract) applyCharacter(payload.character);
  applyHat(payload.hat);
  if (!currentState || peerMode) return;
  if (typeof payload.scale === 'number') currentState.scale = payload.scale;
  if (typeof payload.opacity === 'number') currentState.opacity = payload.opacity;
  if (payload.accessories !== undefined || typeof payload.headphones === 'boolean') {
    const hp = headphonePreference(payload.accessories ?? {}, payload.headphones === true);
    currentState.headphones = { enabled: hp.enabled, model: hp.model, color: hp.color ?? '' };
  }
  renderDynamicMenus(currentState);
}).catch(console.error);
void currentWindow?.listen('pet-menu-opened', () => {
  void refresh().catch(console.error);
}).catch(console.error);
void currentWindow?.listen<CharacterSelectionSnapshot>('pet-character-selection', () => {
  void refresh().catch(console.error);
}).catch(console.error);
void currentWindow?.listen<boolean>('pet-menu-layout', ({ payload }) => {
  applyExpand(payload);
}).catch(console.error);

window.addEventListener('resize', repositionOpenPanels);
window.addEventListener('focus', opened);
window.addEventListener('blur', closeSubmenus);
if (document.hasFocus()) opened();
else void refresh().catch(console.error);
