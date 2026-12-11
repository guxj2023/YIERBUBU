import './petMenu.css';
import type { Character } from './bearScene';
import { tauri, type PetPreferences } from './desktopApi';

interface PetMenuState {
  paused: boolean;
  character: Character;
  expandLeft?: boolean;
  /** 非空 = 从对方窗口打开的，只显示揉头 / 捏脸。 */
  peerId?: string | null;
  /** 那个对端的角色。菜单主题跟它走。 */
  peerCharacter?: string | null;
}

type MenuActionPayload = string | { interact: string } | { touchPeer: { kind: 'rub' | 'pinch' } };

type CategoryId = 'eat' | 'drink' | 'do';

const stage = document.querySelector<HTMLDivElement>('#menu-stage')!;
const rootMenu = document.querySelector<HTMLDivElement>('#menu-root')!;
const peerMenu = document.querySelector<HTMLDivElement>('#menu-peer')!;
let peerMode = false;
const interactTrigger = document.querySelector<HTMLButtonElement>('#interact-trigger')!;
const interactMenu = document.querySelector<HTMLDivElement>('#submenu-interact')!;
const switchCharacter = document.querySelector<HTMLButtonElement>('#switch-character')!;
const pause = document.querySelector<HTMLButtonElement>('#pause')!;
const exclusiveInteract = document.querySelector<HTMLButtonElement>('#exclusive-interact')!;

const categoryTriggers = [...interactMenu.querySelectorAll<HTMLButtonElement>('[data-category]')];
const categoryPanels = new Map<CategoryId, HTMLDivElement>();
for (const panel of document.querySelectorAll<HTMLDivElement>('[data-category-panel]')) {
  const id = panel.dataset.categoryPanel as CategoryId | undefined;
  if (id) categoryPanels.set(id, panel);
}

const stageMargin = 5;
const panelHeaderOffset = 5;
const closeDelayMs = 140;
const switchCategoryDelayMs = 90;

let expandLeft = false;
let activeCategory: CategoryId | null = null;
let closeTimer: number | undefined;
let switchTimer: number | undefined;

function clearTimers() {
  window.clearTimeout(closeTimer);
  closeTimer = undefined;
  window.clearTimeout(switchTimer);
  switchTimer = undefined;
}

function menuItems(panel: HTMLElement): HTMLButtonElement[] {
  return [...panel.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
}

function positionPanel(panel: HTMLDivElement, trigger: HTMLButtonElement) {
  const stageRect = stage.getBoundingClientRect();
  const triggerRect = trigger.getBoundingClientRect();
  const panelHeight = panel.offsetHeight;
  const maxTop = Math.max(stageMargin, stageRect.height - stageMargin - panelHeight);
  const desiredTop = triggerRect.top - stageRect.top - panelHeaderOffset;
  const top = Math.min(maxTop, Math.max(stageMargin, desiredTop));
  panel.style.top = `${Math.round(top)}px`;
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
  }
}

function closeSubmenus() {
  clearTimers();
  closeCategoryMenu();
  interactMenu.hidden = true;
  interactTrigger.setAttribute('aria-expanded', 'false');
}

function openInteractMenu() {
  clearTimers();
  if (interactMenu.hidden) {
    interactMenu.hidden = false;
    interactTrigger.setAttribute('aria-expanded', 'true');
    positionPanel(interactMenu, interactTrigger);
  }
}

function openCategoryMenu(category: CategoryId) {
  openInteractMenu();
  window.clearTimeout(switchTimer);
  switchTimer = undefined;
  if (activeCategory === category) return;
  closeCategoryMenu();
  const trigger = categoryTriggers.find(item => item.dataset.category === category);
  const panel = categoryPanels.get(category);
  if (!trigger || !panel) return;
  activeCategory = category;
  trigger.setAttribute('aria-expanded', 'true');
  panel.hidden = false;
  positionPanel(panel, trigger);
}

function scheduleCloseSubmenus() {
  if (interactMenu.hidden) return;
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

function applyCharacter(character: Character) {
  document.documentElement.dataset.character = character;
  switchCharacter.textContent = character === '布布' ? '让一二交班' : '让布布交班';
  if (character === '布布') {
    exclusiveInteract.textContent = '抠鼻屎';
    exclusiveInteract.dataset.interact = 'nosePick';
  } else {
    exclusiveInteract.textContent = '补妆';
    exclusiveInteract.dataset.interact = 'makeup';
  }
}

function applyExpand(left: boolean) {
  expandLeft = left;
  document.documentElement.dataset.expand = left ? 'left' : 'right';
}

let closing = false;
if (tauri) stage.style.visibility = 'hidden';

async function refresh() {
  if (!tauri) return;
  try {
    const { paused, character, expandLeft: left, peerId, peerCharacter } = await tauri.core.invoke<PetMenuState>('pet_menu_state');
    // 对方窗口右键：切到互动面板，主菜单整组藏起来。
    peerMode = Boolean(peerId);
    peerMenu.hidden = !peerMode;
    rootMenu.hidden = peerMode;
    // 主题跟「右键的是谁」走，不是本机角色。
    if (peerMode) {
      applyCharacter(peerCharacter === '布布' ? '布布' : '一二');
      return;
    }
    applyCharacter(character);
    if (left !== undefined) applyExpand(left);
    pause.textContent = paused ? '恢复键鼠响应' : '暂停键鼠响应';
    pause.dataset.action = paused ? 'resume' : 'pause';
  } finally {
    stage.style.visibility = '';
  }
}

function opened() {
  closing = false;
  closeSubmenus();
  // 窗口是复用的：上次关的时候 peerMenu / rootMenu 的 hidden 留着，
  // 这次 refresh 跑完前会先闪一帧上次的模式。先藏起来，refresh 完再放。
  if (tauri) stage.style.visibility = 'hidden';
  void refresh()
    .then(() => menuItems(peerMode ? peerMenu : rootMenu)[0]?.focus({ preventScroll: true }))
    .catch(console.error);
}

function dismiss(action?: MenuActionPayload) {
  if (closing) return;
  closing = true;
  closeSubmenus();
  // 关的时候就把内容藏起来。show() 在 set_focus() 之前，下次打开时
  // focus 事件到之前有一帧是可见的 —— 不藏的话会闪一帧上次的内容。
  if (tauri) stage.style.visibility = 'hidden';
  void tauri?.core.invoke('close_pet_menu', { action: action ?? null }).catch(console.error);
}

for (const item of peerMenu.querySelectorAll<HTMLButtonElement>('[data-touch]')) {
  item.addEventListener('click', () => {
    const kind = item.dataset.touch;
    if (kind === 'rub' || kind === 'pinch') dismiss({ touchPeer: { kind } });
  });
}
for (const item of rootMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')) {
  if (item === interactTrigger) {
    item.addEventListener('pointerenter', () => openInteractMenu());
    item.addEventListener('click', event => {
      openInteractMenu();
      if (event.detail === 0) menuItems(interactMenu)[0]?.focus();
    });
  } else {
    item.addEventListener('pointerenter', () => scheduleCloseSubmenus());
    item.addEventListener('click', () => dismiss(item.dataset.action));
  }
}

interactMenu.addEventListener('pointerenter', () => {
  window.clearTimeout(closeTimer);
  closeTimer = undefined;
});

for (const trigger of categoryTriggers) {
  const category = trigger.dataset.category as CategoryId | undefined;
  if (!category) continue;
  trigger.addEventListener('pointerenter', () => scheduleCategorySwitch(category));
  trigger.addEventListener('click', event => {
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

document.addEventListener('pointerdown', event => {
  if (!(event.target instanceof Element) || !event.target.closest('[role="menu"]')) {
    dismiss();
  }
});

document.addEventListener('keydown', event => {
  const active = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
  const activePanel = active?.closest<HTMLDivElement>('[role="menu"]') ?? rootMenu;
  const panelItems = menuItems(activePanel);
  const current = active ? panelItems.indexOf(active) : -1;
  const openKey = expandLeft ? 'ArrowLeft' : 'ArrowRight';
  const closeKey = expandLeft ? 'ArrowRight' : 'ArrowLeft';

  switch (event.key) {
    case 'Tab':
      event.preventDefault();
      dismiss();
      return;
    case 'Escape':
      event.preventDefault();
      if (activePanel.dataset.categoryPanel) {
        const trigger = categoryTriggers.find(item => item.dataset.category === activeCategory);
        closeCategoryMenu();
        trigger?.focus();
      } else if (activePanel === interactMenu) {
        closeSubmenus();
        interactTrigger.focus();
      } else {
        dismiss();
      }
      return;
    case openKey:
      if (active === interactTrigger) {
        event.preventDefault();
        openInteractMenu();
        menuItems(interactMenu)[0]?.focus();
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
        const trigger = categoryTriggers.find(item => item.dataset.category === activeCategory);
        event.preventDefault();
        closeCategoryMenu();
        trigger?.focus();
        return;
      }
      if (activePanel === interactMenu) {
        event.preventDefault();
        closeSubmenus();
        interactTrigger.focus();
        return;
      }
      return;
    case 'Home':
      if (!panelItems.length) return;
      event.preventDefault();
      panelItems[0].focus();
      return;
    case 'End':
      if (!panelItems.length) return;
      event.preventDefault();
      panelItems[panelItems.length - 1].focus();
      return;
    case 'ArrowDown':
      if (!panelItems.length) return;
      event.preventDefault();
      panelItems[(current + 1) % panelItems.length].focus();
      return;
    case 'ArrowUp':
      if (!panelItems.length) return;
      event.preventDefault();
      panelItems[(current - 1 + panelItems.length) % panelItems.length].focus();
      return;
    default:
      return;
  }
});

document.addEventListener('contextmenu', event => {
  event.preventDefault();
  if (!(event.target instanceof Element) || !event.target.closest('[role="menu"]')) {
    dismiss();
  }
});

const currentWindow = tauri?.window.getCurrentWindow();
void currentWindow?.listen<PetPreferences>('pet-preferences', ({ payload }) => {
  applyCharacter(payload.character);
}).catch(console.error);
void currentWindow?.listen<boolean>('pet-menu-layout', ({ payload }) => {
  applyExpand(payload);
}).catch(console.error);

window.addEventListener('focus', opened);
window.addEventListener('blur', closeSubmenus);
// 菜单窗口复用时 Rust 侧会显式发一次：主窗菜单 → 对方窗口菜单，peer 变了但窗口
// 可能仍有焦点，focus 事件不再触发，不补这一次 refresh 就会弹上一次的内容。
void currentWindow?.listen('pet-menu-opened', () => { opened(); }).catch(console.error);
if (document.hasFocus()) opened();
else void refresh().catch(console.error);
