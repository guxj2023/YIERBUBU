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
  /** 输入框里的房间号 / 昵称（边输边存）。 */
  room: string;
  nickname: string;
  /** 「自动加入房间」开关：下次启动时自动加入 `room`。 */
  autoJoin: boolean;
  joined: boolean;
  connected: boolean;
  /** 当前会话实际加入的房间 / 昵称（没加入时为空串）。输入改了但还没重新加入时和上面草稿不同。 */
  joinedRoom: string;
  joinedNickname: string;
}

interface PetMenuState {
  paused: boolean;
  character: Character;
  /** 当前戴的帽子（hat.ts 白名单里的 ID；未知值按不戴处理）。 */
  hat?: string | null;
  /** 上次选过的帽子款式（没选过为第一个默认：huangdi），开关重新打开时用。 */
  hatStyle?: string | null;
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

/** 尺寸 / 透明度滑条范围写在 pet-menu.html 的 min/max，与 desktop.rs 的 SCALE_RANGE / OPACITY_RANGE 一致。 */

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
const hatToggle = document.querySelector<HTMLButtonElement>('#hat-toggle')!;
const hatOptions = document.querySelector<HTMLDivElement>('#hat-options')!;
const headphonesTrigger = document.querySelector<HTMLButtonElement>('#headphones-trigger')!;
const headphonesMenu = document.querySelector<HTMLDivElement>('#submenu-headphones')!;
const headphonesToggle = document.querySelector<HTMLButtonElement>('#headphones-toggle')!;
const headphonesOptions = document.querySelector<HTMLDivElement>('#headphones-options')!;
const roomSection = document.querySelector<HTMLDivElement>('#room-section')!;
const roomNote = document.querySelector<HTMLDivElement>('#room-note')!;
const roomCodeInput = document.querySelector<HTMLInputElement>('#room-code')!;
const roomNickInput = document.querySelector<HTMLInputElement>('#room-nick')!;
const roomAuto = document.querySelector<HTMLButtonElement>('#room-auto')!;
const roomJoin = document.querySelector<HTMLButtonElement>('#room-join')!;
const roomLeave = document.querySelector<HTMLButtonElement>('#room-leave')!;
const scaleTrigger = document.querySelector<HTMLButtonElement>('#scale-trigger')!;
const scaleMenu = document.querySelector<HTMLDivElement>('#submenu-scale')!;
const scaleSlider = document.querySelector<HTMLInputElement>('#scale-slider')!;
const scaleNumber = document.querySelector<HTMLInputElement>('#scale-number')!;
const opacityTrigger = document.querySelector<HTMLButtonElement>('#opacity-trigger')!;
const opacityMenu = document.querySelector<HTMLDivElement>('#submenu-opacity')!;
const opacitySlider = document.querySelector<HTMLInputElement>('#opacity-slider')!;
const opacityNumber = document.querySelector<HTMLInputElement>('#opacity-number')!;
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
  return [...panel.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]')]
    .filter((el) => !el.hidden && !el.disabled && !el.closest('[hidden]'));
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

function positionPanel(panel: HTMLDivElement, trigger: HTMLButtonElement, keepTop = false) {
  const stageRect = stage.getBoundingClientRect();
  const triggerRect = trigger.getBoundingClientRect();
  const availableHeight = window.innerHeight > 0 ? Math.min(stageRect.height, window.innerHeight) : stageRect.height;
  const maxPanelHeight = Math.max(1, availableHeight - stageMargin * 2);
  // 先回到自然高度再量：上次可能因为内容超高在面板内滚动。
  panel.classList.remove('is-scrollable');
  panel.style.maxHeight = '';
  const naturalHeight = panel.offsetHeight;

  // 已经打开的子菜单保持原位：点选帽子/耳机型号时内容高度会变，不能跟着上下跳。
  // 只有窗口变小到当前顶部放不下时才回退到常规定位。
  const previousTop = keepTop ? Number.parseFloat(panel.style.top) : Number.NaN;
  const keep = keepTop && Number.isFinite(previousTop)
    && previousTop >= stageMargin
    && previousTop <= availableHeight - stageMargin - 28;
  let top: number;
  if (keep) {
    top = previousTop;
    const availableBelow = Math.max(1, availableHeight - stageMargin - top);
    if (naturalHeight > availableBelow) {
      panel.classList.add('is-scrollable');
      panel.style.maxHeight = `${Math.round(availableBelow)}px`;
    }
  } else {
    const scrollable = naturalHeight > maxPanelHeight;
    panel.classList.toggle('is-scrollable', scrollable);
    const panelHeight = scrollable ? maxPanelHeight : naturalHeight;
    const maxTop = Math.max(stageMargin, availableHeight - stageMargin - panelHeight);
    const desiredTop = triggerRect.top - stageRect.top - panelHeaderOffset;
    top = Math.min(maxTop, Math.max(stageMargin, desiredTop));
  }
  panel.style.top = `${Math.round(top)}px`;
}

function repositionOpenPanels(keepOpenPanelsInPlace = false) {
  applyPanelOffsets();
  for (const def of submenus) {
    if (def.trigger.hidden) continue;
    const panel = submenuPanel(def);
    if (!panel.hidden) positionPanel(panel, def.trigger, keepOpenPanelsInPlace);
  }
  if (activeCategory) {
    const trigger = categoryTriggers.find((item) => item.dataset.category === activeCategory);
    const panel = categoryPanels.get(activeCategory);
    if (trigger && panel && !panel.hidden) positionPanel(panel, trigger, keepOpenPanelsInPlace);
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
  // 只在可见项里找（没戴帽子 / 耳机时选项是 hidden 的）：优先已选项，否则第一项（开关）。
  const items = menuItems(panel);
  const checked = items.find((el) => el.getAttribute('role') === 'menuitemradio' && el.getAttribute('aria-checked') === 'true')
    ?? items.find((el) => el.getAttribute('aria-checked') === 'true');
  if (checked) {
    checked.focus();
    return;
  }
  (items[0] ?? panel.querySelector<HTMLInputElement>('.menu-slider'))?.focus();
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

/** 开关重新打开时戴哪款：上次选过的款式，没选过用第一个默认（皇上帽）。 */
function rememberedHatStyle(hatStyle: unknown): string {
  return typeof hatStyle === 'string' && hatStyle !== '' && hatStyle !== 'none' ? hatStyle : 'huangdi';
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

/** 键盘选中后菜单会重绘：记下焦点项目的标识，重绘后把焦点还回去。 */
function headphoneFocusSelector(active: Element | null): string | null {
  if (!(active instanceof HTMLButtonElement) || !headphonesMenu.contains(active)) return null;
  if (active.dataset.hpModel) return `[data-hp-model="${active.dataset.hpModel}"]`;
  if (active.dataset.hpColor) return `[data-hp-color="${active.dataset.hpColor}"]`;
  return null;
}

function renderHeadphonesMenu(state: PetMenuState): void {
  const hp = state.headphones ?? { enabled: false, model: BUILTIN_AIRPODS_MAX_ID, color: '' };
  const character = state.character === '布布' ? '布布' : '一二';
  const refocus = headphoneFocusSelector(document.activeElement);
  headphonesOptions.replaceChildren();

  // 「戴耳机」开关在选项上面；关着时选项整块隐藏。勾选就是当前戴的型号 / 配色。
  headphonesOptions.append(groupLabel('型号'));
  for (const model of HEADPHONE_MODELS) {
    const btn = radioButton(model.label, hp.model === model.id);
    btn.dataset.hpModel = model.id;
    btn.addEventListener('click', () => {
      if (hp.enabled && hp.model === model.id) return;
      void applyMenuAction({ headphoneModel: model.id });
    });
    headphonesOptions.append(btn);
  }

  const colors: readonly { id: string; label: string; swatch?: string }[] = hp.model === BEIHAI_BEAR_MODEL_ID
    ? BEIHAI_BEAR_COLORS
    : hp.model === EARPODS_MODEL_ID
      ? []
      : AIRPODS_MAX_COLORS;
  headphonesOptions.append(groupLabel('颜色'));
  if (colors.length > 0) {
    // 配色横排（3 个/行）；没戴时也展开，选配色即戴上。面板高度不随佩戴开关 / 型号变化。
    const colorOptions = document.createElement('div');
    colorOptions.className = 'menu-color-options';
    colorOptions.setAttribute('role', 'group');
    colorOptions.setAttribute('aria-label', '颜色');
    const activeColor = hp.model === BEIHAI_BEAR_MODEL_ID
      ? (BEIHAI_BEAR_COLORS.some((c) => c.id === hp.color) ? hp.color : resolveBeihaiBearColor(character, hp.color))
      : resolveAirPodsMaxColor(character, hp.color);
    for (const color of colors) {
      const btn = colorButton(color.label, color.swatch, color.id === activeColor);
      btn.dataset.hpColor = color.id;
      btn.addEventListener('click', () => {
        if (hp.enabled && color.id === activeColor) return;
        void applyMenuAction({ headphoneColor: color.id });
      });
      colorOptions.append(btn);
    }
    headphonesOptions.append(colorOptions);
  } else {
    // BearPods 没有配色：留同样高的占位，切型号时面板高度不变。
    const note = document.createElement('div');
    note.className = 'menu-color-empty';
    note.setAttribute('aria-hidden', 'true');
    note.textContent = '这个型号没有配色';
    headphonesOptions.append(note);
  }

  if (refocus) {
    const target = headphonesOptions.querySelector<HTMLButtonElement>(refocus);
    (target ?? menuItems(headphonesOptions)[0])?.focus({ preventScroll: true });
  }
}

/** 子菜单里的佩戴开关 + 选项显隐：关着只留开关，打开才显示款式 / 型号与配色。 */
function renderAccessoryMenus(state: PetMenuState): void {
  const hatWorn = typeof state.hat === 'string' && state.hat !== 'none';
  hatToggle.setAttribute('aria-checked', String(hatWorn));
  hatOptions.hidden = !hatWorn;
  const headphonesWorn = state.headphones?.enabled === true;
  headphonesToggle.setAttribute('aria-checked', String(headphonesWorn));
  headphonesOptions.hidden = !headphonesWorn;
}

interface SliderControl {
  kind: 'scale' | 'opacity';
  slider: HTMLInputElement;
  number: HTMLInputElement;
}

const scaleControl: SliderControl = { kind: 'scale', slider: scaleSlider, number: scaleNumber };
const opacityControl: SliderControl = { kind: 'opacity', slider: opacitySlider, number: opacityNumber };
const sliderControls: readonly SliderControl[] = [scaleControl, opacityControl];

function renderSliderControl(control: SliderControl, value: number): void {
  const min = Number(control.slider.min);
  const max = Number(control.slider.max);
  const clamped = Math.min(max, Math.max(min, Math.round(value)));
  control.slider.value = String(clamped);
  control.number.value = String(clamped);
  control.slider.style.setProperty('--fill', `${((clamped - min) / (max - min)) * 100}%`);
}

let preferenceQueue: Promise<void> = Promise.resolve();

/** 菜单里的偏好动作走同一条串行链，保证先后顺序（滑条拖动 vs 点选帽子/耳机）。 */
function applyMenuAction(action: MenuActionPayload): Promise<void> {
  preferenceQueue = preferenceQueue.then(async () => {
    try {
      await tauri?.core.invoke('apply_pet_menu_action', { action });
    } catch (error) {
      console.error('菜单操作失败', error);
    }
  });
  return preferenceQueue;
}

const pendingSliderChanges: Partial<Record<SliderControl['kind'], number>> = {};
let sliderApplyRunning = false;

/** 拖动只保留最后一个待发值，中间值合并掉，避免对主窗连续 resize。 */
function queueSliderChange(kind: SliderControl['kind'], value: number): void {
  if (currentState) currentState[kind] = value;
  pendingSliderChanges[kind] = value;
  if (sliderApplyRunning) return;
  sliderApplyRunning = true;
  void (async () => {
    while (pendingSliderChanges.scale !== undefined || pendingSliderChanges.opacity !== undefined) {
      const scale = pendingSliderChanges.scale;
      if (scale !== undefined) {
        delete pendingSliderChanges.scale;
        await applyMenuAction({ scale });
      }
      const opacity = pendingSliderChanges.opacity;
      if (opacity !== undefined) {
        delete pendingSliderChanges.opacity;
        await applyMenuAction({ opacity });
      }
    }
    sliderApplyRunning = false;
  })();
}

function commitSlider(control: SliderControl, value: number): void {
  renderSliderControl(control, value);
  queueSliderChange(control.kind, Number(control.slider.value));
}

for (const control of sliderControls) {
  const { slider, number } = control;
  slider.addEventListener('input', () => {
    commitSlider(control, Number(slider.value));
  });
  number.addEventListener('input', () => {
    if (!/^\d+$/.test(number.value)) return;
    const value = Number(number.value);
    if (value < Number(slider.min) || value > Number(slider.max)) return;
    commitSlider(control, value);
  });
  number.addEventListener('change', () => {
    const parsed = number.value.trim() === '' ? Number.NaN : Number(number.value);
    const min = Number(slider.min);
    const max = Number(slider.max);
    const previous = Number(slider.value);
    const clamped = Number.isFinite(parsed)
      ? Math.min(max, Math.max(min, Math.round(parsed)))
      : previous;
    renderSliderControl(control, clamped);
    if (clamped !== previous) queueSliderChange(control.kind, clamped);
  });
}

// ---- 房间：草稿自动记忆 + 直接加入 / 退出 ----

let roomEdited = false;
let roomBusy = false;
let roomError = '';
let roomQueue: Promise<void> = Promise.resolve();
let pendingRoomDraft: { room: string; nickname: string } | null = null;
let roomDraftSaveQueued = false;

function roomErrorText(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.trim()) return error;
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}

/** 房间相关的写操作都走同一条串行队列：草稿保存、自动加入开关、加入 / 退出不能乱序覆盖配置。 */
function enqueueRoomOp(op: () => Promise<void>): Promise<void> {
  const run = roomQueue.then(op, op);
  roomQueue = run.catch(() => {});
  return run;
}

function queueRoomDraftSave(): void {
  if (!tauri || !currentState?.room) return;
  pendingRoomDraft = {
    room: roomCodeInput.value.trim(),
    nickname: roomNickInput.value.trim(),
  };
  if (roomDraftSaveQueued) return;
  roomDraftSaveQueued = true;
  void enqueueRoomOp(async () => {
    roomDraftSaveQueued = false;
    const draft = pendingRoomDraft;
    pendingRoomDraft = null;
    if (!draft) return;
    try {
      await tauri!.core.invoke('save_companion_draft', draft);
    } catch (error) {
      console.error('保存房间信息失败', error);
    }
    // 保存期间又输入了：把最新值再排一次，保证最后停下的文字也落盘。
    if (pendingRoomDraft) queueRoomDraftSave();
  });
}

function roomDraftDiffersFromSession(room: MenuRoom): boolean {
  const code = roomCodeInput.value.trim();
  const nick = roomNickInput.value.trim() || (currentState?.character ?? '');
  return code !== room.joinedRoom || nick !== room.joinedNickname;
}

function roomPanelFocusables(): HTMLElement[] {
  return [roomCodeInput, roomNickInput, roomAuto, roomJoin, roomLeave].filter((el) => {
    const control = el as HTMLInputElement | HTMLButtonElement;
    return !control.disabled && !control.hidden && !control.closest('[hidden]');
  });
}

function restoreRoomPanelFocus(force = false): void {
  if (!keyboardFocus || peerMode || rootMenu.hidden) return;
  const active = document.activeElement;
  const inside = active instanceof HTMLElement && roomSection.contains(active);
  if (!force && !inside) return;
  if (inside && active instanceof HTMLElement && !active.hidden && !active.closest('[hidden]')) {
    const control = active as HTMLInputElement | HTMLButtonElement;
    if (!control.disabled) return;
  }
  roomPanelFocusables()[0]?.focus({ preventScroll: true });
}

function syncRoomControls(): void {
  const room = currentState?.room ?? null;
  const joined = room?.joined === true;
  const roomReady = Boolean(room);
  const hasCode = roomCodeInput.value.trim() !== '';
  const changed = joined && room ? roomDraftDiffersFromSession(room) : false;

  roomCodeInput.disabled = !roomReady;
  roomNickInput.disabled = !roomReady;
  roomAuto.disabled = !roomReady;
  roomCodeInput.readOnly = roomBusy;
  roomNickInput.readOnly = roomBusy;

  if (!joined) {
    roomJoin.textContent = '加入房间';
    roomJoin.hidden = false;
    roomJoin.disabled = !roomReady || roomBusy || !hasCode;
    roomLeave.hidden = true;
    roomLeave.disabled = true;
  } else {
    roomJoin.textContent = '重新加入';
    roomJoin.hidden = !changed;
    roomJoin.disabled = !roomReady || roomBusy || !hasCode;
    roomLeave.hidden = false;
    roomLeave.disabled = roomBusy;
  }
}

function renderRoomMenu(state: PetMenuState): void {
  const room = state.room;
  if (!room) {
    roomError = '';
    roomNote.textContent = '中继未启动';
    roomNote.dataset.state = 'idle';
    syncRoomControls();
    return;
  }
  roomNickInput.placeholder = state.character ? `默认用「${state.character}」` : '默认用角色名';
  if (!roomEdited) {
    if (roomCodeInput.value !== room.room) roomCodeInput.value = room.room;
    if (roomNickInput.value !== room.nickname) roomNickInput.value = room.nickname;
  }
  roomAuto.setAttribute('aria-checked', String(room.autoJoin));

  if (roomError) {
    roomNote.textContent = roomError;
    roomNote.dataset.state = 'idle';
  } else if (room.joined) {
    roomNote.textContent = room.connected
      ? `已加入「${room.joinedRoom}」`
      : `正在加入「${room.joinedRoom}」…`;
    roomNote.dataset.state = room.connected ? 'joined' : 'joining';
  } else {
    roomNote.textContent = '在线，未加入房间';
    roomNote.dataset.state = 'idle';
  }
  syncRoomControls();
  restoreRoomPanelFocus();
}

/** 加入后 `connected` 要等 websocket 真连上才变：短时间内多刷几次状态。 */
function settleRoomStatus(): void {
  for (const delay of [350, 900, 1800, 3200]) {
    window.setTimeout(() => {
      if (closing || peerMode || rootMenu.hidden || !currentState?.room) return;
      void refresh().catch(console.error);
    }, delay);
  }
}

function toggleRoomAutoJoin(): void {
  const room = currentState?.room;
  if (!tauri || !room || roomBusy) return;
  const next = !room.autoJoin;
  room.autoJoin = next;
  roomError = '';
  roomAuto.setAttribute('aria-checked', String(next));
  if (currentState) renderRoomMenu(currentState);
  void enqueueRoomOp(async () => {
    try {
      await tauri!.core.invoke('set_companion_auto_join', { autoJoin: next });
    } catch (error) {
      roomError = roomErrorText(error, '保存自动加入设置失败');
      void refresh().catch(console.error);
    }
  });
}

async function runRoomAction(kind: 'join' | 'leave'): Promise<void> {
  const room = currentState?.room;
  if (!tauri || !room || roomBusy) return;
  const code = roomCodeInput.value.trim();
  if (kind === 'join' && !code) return;
  roomBusy = true;
  roomError = '';
  syncRoomControls();
  try {
    await enqueueRoomOp(async () => {
      if (!tauri) return;
      if (kind === 'leave') {
        await tauri.core.invoke('leave_companion');
      } else {
        await tauri.core.invoke('join_companion', {
          room: code,
          nickname: roomNickInput.value.trim(),
          autoJoin: currentState?.room?.autoJoin === true,
        });
      }
    });
    roomEdited = false;
    await refresh();
    if (kind === 'join' && currentState?.room?.joined) settleRoomStatus();
  } catch (error) {
    roomError = roomErrorText(error, kind === 'leave' ? '退出房间失败' : '加入房间失败');
    if (currentState) renderRoomMenu(currentState);
  } finally {
    roomBusy = false;
    if (currentState) {
      syncRoomControls();
      restoreRoomPanelFocus(true);
    }
  }
}

function renderDynamicMenus(state: PetMenuState): void {
  renderAccessoryMenus(state);
  renderHeadphonesMenu(state);
  if (typeof state.scale === 'number') renderSliderControl(scaleControl, state.scale);
  if (typeof state.opacity === 'number') renderSliderControl(opacityControl, state.opacity);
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
  setKeyboardFocus(false);
  closeSubmenus();
  // 窗口是复用的：上次关的时候 peerMenu / rootMenu 的 hidden 留着，先藏一帧等 refresh。
  if (tauri) stage.style.visibility = 'hidden';
  void refresh().then(() => {
    // 菜单容器本身接焦点（tabindex=-1），不预聚焦任何按钮：
    // 否则按任意键都会把「设置…」画成悬浮/焦点态，鼠标打开后按回车还会误触它。
    // 键盘用户按方向键时再从第一项开始导航；不要从子菜单里抢焦点。
    if (!closing && document.hasFocus() && document.activeElement === document.body) {
      (peerMode ? peerMenu : rootMenu).focus({ preventScroll: true });
    }
  }).catch(console.error);
}

function dismiss(action?: MenuActionPayload) {
  if (closing) return;
  closing = true;
  closeSubmenus();
  // 收起时把焦点还给 body，窗口复用时下次打开不会残留上一个焦点项
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  void tauri?.core.invoke('close_pet_menu', { action: action ?? null }).catch(console.error);
}

for (const item of peerMenu.querySelectorAll<HTMLButtonElement>('[data-touch]')) {
  item.addEventListener('click', () => {
    const kind = item.dataset.touch;
    if (kind === 'rub' || kind === 'pinch' || kind === 'headStack') dismiss({ touchPeer: { kind } });
  });
}
/** 帽子 / 耳机子菜单顶部的佩戴开关：关 -> 恢复上次款式 / 型号与配色（没选过用默认），开 -> 摘下。 */
function toggleHatWear(): void {
  if (!currentState) return;
  const worn = typeof currentState.hat === 'string' && currentState.hat !== 'none';
  if (worn) {
    void applyMenuAction({ hat: 'none' });
    return;
  }
  void applyMenuAction({ hat: rememberedHatStyle(currentState.hatStyle) });
}

function toggleHeadphonesWear(): void {
  if (!currentState) return;
  void applyMenuAction({ headphones: currentState.headphones?.enabled !== true });
}

// 只给根菜单的直接菜单项绑定点击：房间区里的加入/退出按钮也是 role=menuitem，不能被当成关闭动作。
const rootMenuItems = [...rootMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
  .filter((item) => item.parentElement === rootMenu);
for (const item of rootMenuItems) {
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
hatToggle.addEventListener('click', toggleHatWear);
headphonesToggle.addEventListener('click', toggleHeadphonesWear);
for (const item of hatMenu.querySelectorAll<HTMLButtonElement>('[data-hat]')) {
  item.addEventListener('click', () => {
    const style = item.dataset.hat;
    if (!style) return;
    if (currentState && typeof currentState.hat === 'string' && currentState.hat === style) return;
    void applyMenuAction({ hat: style });
  });
}
for (const input of [roomCodeInput, roomNickInput]) {
  input.addEventListener('input', () => {
    roomEdited = true;
    roomError = '';
    if (currentState) renderRoomMenu(currentState);
    queueRoomDraftSave();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (roomJoin.hidden || roomJoin.disabled) return;
    void runRoomAction('join');
  });
}
roomAuto.addEventListener('click', toggleRoomAutoJoin);
roomJoin.addEventListener('click', () => { void runRoomAction('join'); });
roomLeave.addEventListener('click', () => { void runRoomAction('leave'); });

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

roomSection.addEventListener('pointerenter', () => scheduleCloseSubmenus());

document.addEventListener('pointerdown', (event) => {
  if (!(event.target instanceof Element) || !event.target.closest('[role="menu"]')) {
    dismiss();
  }
});

// 只在键盘导航时显示焦点环，避免鼠标右键打开菜单就出现一圈描边。
let keyboardFocus = false;
function setKeyboardFocus(next: boolean) {
  if (keyboardFocus === next) return;
  keyboardFocus = next;
  document.documentElement.classList.toggle('keyboard-focus', next);
}
document.addEventListener('pointerdown', () => setKeyboardFocus(false), true);
document.addEventListener('pointermove', () => setKeyboardFocus(false), true);
document.addEventListener('keydown', (event) => {
  // 只有真正的键盘导航才进入键盘焦点模式；随便按一个键（或输入文字）不该把焦点项画成悬浮态。
  const navKey = event.key === 'Tab' || event.key === 'ArrowUp' || event.key === 'ArrowDown'
    || event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End';
  const typingInInput = event.target instanceof HTMLInputElement && event.key !== 'Tab';
  if (navKey && !typingInInput) setKeyboardFocus(true);
  const input = event.target instanceof HTMLInputElement ? event.target : null;
  if (input) {
    if (event.key === 'Tab') {
      // 房间面板按输入框 → 自动加入开关 → 加入 / 退出按钮循环；滑条控件仍在滑条和数字框间切换。
      const roomFocusables = input.closest('#room-section') ? roomPanelFocusables() : [];
      const control = input.closest('.menu-control');
      const inputs = control ? [...control.querySelectorAll<HTMLInputElement>('input')] : [];
      const focusables: HTMLElement[] = roomFocusables.length > 1 ? roomFocusables : inputs;
      if (focusables.length > 1) {
        event.preventDefault();
        setKeyboardFocus(true);
        const direction = event.shiftKey ? -1 : 1;
        const next = focusables[(focusables.indexOf(input) + direction + focusables.length) % focusables.length];
        next.focus({ preventScroll: true });
        if (next instanceof HTMLInputElement && next.type === 'number') next.select();
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      const panel = input.closest<HTMLDivElement>('[role="menu"]');
      const def = panel ? submenuForPanel(panel) : undefined;
      if (def) {
        closeSubmenus();
        def.trigger.focus();
      } else {
        // 根菜单里的房间输入框：Esc 直接收起菜单
        dismiss();
      }
    }
    return;
  }
  const active = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
  const activePanel = active?.closest<HTMLDivElement>('[role="menu"]') ?? rootMenu;
  const panelItems = menuItems(activePanel);
  const current = active ? panelItems.indexOf(active) : -1;
  // 焦点还在菜单容器上（刚打开）：向下从根菜单第一项开始，别先落在房间区的「退出房间」上。
  const fromContainer = active === null;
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
        const next = fromContainer
          ? (panelItems.find((el) => !roomSection.contains(el)) ?? panelItems[0])
          : panelItems[(current + 1) % panelItems.length];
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
  if (!currentState || peerMode) {
    applyHat(payload.hat);
    return;
  }
  currentState.hat = typeof payload.hat === 'string' ? payload.hat : 'none';
  const hatEntry = payload.accessories?.['builtin:hat'];
  if (hatEntry && typeof hatEntry.variant === 'string' && hatEntry.variant !== 'none') {
    currentState.hatStyle = hatEntry.variant;
  }
  if (typeof payload.scale === 'number') currentState.scale = payload.scale;
  if (typeof payload.opacity === 'number') currentState.opacity = payload.opacity;
  if (payload.accessories !== undefined || typeof payload.headphones === 'boolean') {
    const hp = headphonePreference(payload.accessories ?? {}, payload.headphones === true);
    currentState.headphones = { enabled: hp.enabled, model: hp.model, color: hp.color ?? '' };
  }
  // 滑条在拖动中由控件自己持有最新值，这里不把输入框改回广播值；根菜单两行与选项立即重绘。
  applyHat(currentState.hat);
  renderAccessoryMenus(currentState);
  renderHeadphonesMenu(currentState);
  if (openSubmenuId === 'hat' || openSubmenuId === 'headphones') repositionOpenPanels(true);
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

window.addEventListener('resize', () => repositionOpenPanels(true));
window.addEventListener('focus', opened);
window.addEventListener('blur', closeSubmenus);
if (document.hasFocus()) opened();
else void refresh().catch(console.error);
