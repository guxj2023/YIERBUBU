import './settings.css';
import { loadAiSettings } from './aiSettings';
import { startStatsPanel } from './statsPanel';
import {
  accessoryStorageKey,
  type SavedAccessoryState,
} from './accessories';
import { BUILTIN_PACK_ID, legacyCharacterToRef } from './characters/builtin/catalog';
import { sameCharacterRef } from './characters/catalog';
import type { AccessorySummary, CharacterRef, MemberSummary, PackSummary } from './characters/types';
import {
  defaultRestReminder,
  formatVersion,
  tauri,
  type AutostartState,
  type CharacterActivationResponse,
  type CharacterSelectionSnapshot,
  type LinuxInputStatus,
  type MacosInputStatus,
  type ManualCheckResult,
  type PackError,
  type PetPreferences,
  type PetSettings,
  type PreferenceChange,
  type RestReminderPreferences,
  type UpdateMode,
} from './desktopApi';
import { defaultKeyboardLayout, isKeyboardLayout } from './keyboard';
import { DOWNLOAD_URL, copyDownloadLink } from './shareLink';

const form = document.querySelector<HTMLFormElement>('#settings')!;
const fields = document.querySelector<HTMLFieldSetElement>('#settings-fields')!;
const status = document.querySelector<HTMLParagraphElement>('#settings-status')!;
const appVersionLabel = document.querySelector<HTMLSpanElement>('#app-version')!;
const updateCheckAction = document.querySelector<HTMLButtonElement>('#update-check-action')!;
const shareAppAction = document.querySelector<HTMLButtonElement>('#share-app-action')!;
const shareLinkUrl = document.querySelector<HTMLElement>('#share-link-url')!;
const openDownloadPageAction = document.querySelector<HTMLButtonElement>('#open-download-page')!;
const updateCheckLatest = document.querySelector<HTMLSpanElement>('#update-check-latest')!;
const updateMessage = document.querySelector<HTMLParagraphElement>('#update-message')!;
const updateModeSelect = document.querySelector<HTMLSelectElement>('#update-mode')!;
const deviceDirection = document.querySelector<HTMLSelectElement>('#device-direction')!;
const keyboardLayout = document.querySelector<HTMLSelectElement>('#keyboard-layout')!;
const powerSaving = document.querySelector<HTMLDivElement>('#power-saving')!;
const powerSavingInput = powerSaving.querySelector<HTMLInputElement>('input')!;
const autostartInput = document.querySelector<HTMLInputElement>('#autostart')!;
const autostartGameModeRow = document.querySelector<HTMLDivElement>('#autostart-game-mode-row')!;
const autostartGameModeInput = document.querySelector<HTMLInputElement>('#autostart-game-mode')!;
const autostartStatus = document.querySelector<HTMLParagraphElement>('#autostart-status')!;
const gameMode = document.querySelector<HTMLElement>('#game-mode')!;
const gameModeAction = document.querySelector<HTMLButtonElement>('#game-mode-action')!;
const gameModeActive = document.querySelector<HTMLSpanElement>('#game-mode-active')!;
const gameModeStatus = document.querySelector<HTMLParagraphElement>('#game-mode-status')!;
const gameModeDialog = document.querySelector<HTMLDialogElement>('#game-mode-dialog')!;
const macosInput = document.querySelector<HTMLDivElement>('#macos-input')!;
const macosInputAction = document.querySelector<HTMLButtonElement>('#macos-input-action')!;
const macosInputStatus = document.querySelector<HTMLParagraphElement>('#macos-input-status')!;
const macosOverFullscreen = document.querySelector<HTMLDivElement>('#macos-over-fullscreen')!;
const linuxInputStatus = document.querySelector<HTMLParagraphElement>('#linux-input-status')!;
const restReminderEnabled = document.querySelector<HTMLInputElement>('#rest-reminder-enabled')!;
const restReminderOptions = document.querySelector<HTMLFieldSetElement>('#rest-reminder-options')!;
const restReminderMinutes = document.querySelector<HTMLInputElement>('#rest-reminder-minutes')!;
const restReminderCondition = document.querySelector<HTMLSelectElement>('#rest-reminder-condition')!;
const restReminderRule = document.querySelector<HTMLParagraphElement>('#rest-reminder-rule')!;
const characterPacksPanel = document.querySelector<HTMLElement>('#character-packs-panel')!;
const appearanceSection = document.querySelector<HTMLElement>('#appearance-section')!;
const appearanceAccessories = document.querySelector<HTMLDivElement>('#appearance-accessories')!;
const importPackAction = document.querySelector<HTMLButtonElement>('#import-pack-action')!;
const switchBuiltinAction = document.querySelector<HTMLButtonElement>('#switch-builtin-action')!;
const packStatus = document.querySelector<HTMLParagraphElement>('#pack-status')!;
const characterPackList = document.querySelector<HTMLUListElement>('#character-pack-list')!;
/** 外置角色包设置暂不对用户开放：设置页里整块隐藏（含外置角色包自定义配饰）。 */
const EXTERNAL_PACK_SETTINGS_ENABLED = false;

const linuxInputLabels: Record<LinuxInputStatus, string> = {
  running: 'X11 全局键鼠同步已就绪，可通过桌宠右键菜单暂停。',
  wayland: '当前为 Wayland 会话，仅响应桌宠窗口内的键鼠。要在其他应用输入时同步动作，请注销后在登录界面选择「Ubuntu on Xorg」。窗口置顶和位置恢复也可能受 Wayland 限制。',
  unavailable: '无法启动全局键鼠同步。请确认使用「Ubuntu on Xorg」会话，并已安装 libx11-6 和 libxi6，然后重新打开应用。',
};
const macosInputLabels: Record<MacosInputStatus, { action?: string; detail: string }> = {
  running: { action: '暂停', detail: '桌宠可在后台响应键鼠。' },
  paused: { action: '恢复', detail: '全局键鼠同步已暂停。' },
  needsPermission: {
    action: '请求授权',
    detail: '请在系统设置的「隐私与安全性 → 输入监控」中允许 YIERBUBU（应用更新后若失效，请移除或重新勾选后再打开应用）。',
  },
  unavailable: { action: '重试', detail: '暂时无法开启键鼠同步，请重试或重新打开应用。' },
  unsupported: { detail: '全局键鼠同步需要 macOS 10.15 或更高版本。' },
};
let macosInputState: MacosInputStatus | undefined;
let macosInputUpdating = false;
let macosInputRefreshPending = false;
let autostartEnabled = false;
let autostartGameMode: boolean | undefined;
let autostartUpdating = false;
let currentGameMode = false;
let updateChecking = false;
let saving = Promise.resolve();
let savedRestReminder = defaultRestReminder;
let restReminderRevision = 0;
let installedPacks: PackSummary[] = [];
let activeSelection: CharacterRef = legacyCharacterToRef('一二');
let targetSelection: CharacterRef | null = null;
let targetEventSeq = 0;
let activeSelectionVersion = 0;
let packBusy = false;
let savedAccessories: Record<string, SavedAccessoryState> = {};

function showPackStatus(message: string, tone: 'info' | 'error' = 'info'): void {
  if (!EXTERNAL_PACK_SETTINGS_ENABLED) {
    packStatus.textContent = '';
    packStatus.hidden = true;
    delete packStatus.dataset.tone;
    return;
  }
  if (!message) {
    packStatus.textContent = '';
    delete packStatus.dataset.tone;
    packStatus.hidden = true;
    return;
  }
  packStatus.textContent = message;
  packStatus.dataset.tone = tone;
  packStatus.hidden = false;
}

function formatPackError(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const pe = error as Partial<PackError>;
    const codePart = pe.code ? ` [${pe.code}]` : '';
    const fieldPart = pe.field ? ` (${pe.field})` : '';
    return `${pe.message || fallback}${codePart}${fieldPart}`;
  }
  if (typeof error === 'string' && error.trim()) return error;
  return fallback;
}

function formatCapabilities(members: readonly [MemberSummary, MemberSummary]): string {
  const triggerLabels: Record<string, string> = {
    pointer: '手势互动',
    menu: '右键菜单',
    idle: '待机',
    random: '随机',
    restReminder: '休息提醒',
    entrance: '入场',
    exit: '退场',
  };
  const found = new Set<string>();
  let menuCount = 0;
  let accessoryCount = 0;
  for (const m of members) {
    menuCount += m.menuActions?.length ?? 0;
    accessoryCount += m.accessories?.length ?? 0;
    for (const t of m.supportedTriggers ?? []) {
      found.add(t);
    }
  }
  const tags = ['基础动作（打字/鼠标/静坐/眨眼）'];
  if (accessoryCount > 0) tags.push(`配饰 (${accessoryCount})`);
  for (const key of ['pointer', 'menu', 'idle', 'random', 'restReminder', 'entrance', 'exit']) {
    if (!found.has(key)) continue;
    if (key === 'menu' && menuCount > 0) tags.push(`右键菜单 (${menuCount})`);
    else tags.push(triggerLabels[key]);
  }
  return tags.join(' · ');
}

function displayedSelection(): CharacterRef {
  return targetSelection ?? activeSelection;
}

function syncSwitchBuiltin(): void {
  switchBuiltinAction.hidden = displayedSelection().packId === BUILTIN_PACK_ID;
}

function activeMemberAccessories(): readonly AccessorySummary[] {
  // 内置角色的耳机/帽子/尺寸/透明度都在桌宠右键菜单里配置，设置页只保留外置角色包自定义的配饰。
  if (activeSelection.packId === BUILTIN_PACK_ID) return [];
  const pack = installedPacks.find((p) => p.id === activeSelection.packId);
  const member = pack?.members.find((m) => m.id === activeSelection.memberId);
  return member?.accessories ?? [];
}

function savedAccessoryStateFor(accessory: AccessorySummary): SavedAccessoryState {
  const key = accessoryStorageKey(activeSelection.packId, activeSelection.memberId, accessory.id);
  const saved = savedAccessories[key];
  if (saved) return saved;
  return { enabled: accessory.defaultEnabled === true };
}

function commitAccessoryChange(
  accessoryId: string,
  enabled: boolean,
  explicitModel?: string,
  explicitVariant?: string,
): void {
  const key = accessoryStorageKey(activeSelection.packId, activeSelection.memberId, accessoryId);
  const prev = savedAccessories[key];
  const variant = explicitVariant ?? prev?.variant;
  const update: Partial<SavedAccessoryState> = {
    enabled,
    ...(explicitModel !== undefined ? { model: explicitModel } : {}),
    ...(variant !== undefined ? { variant } : {}),
  };
  savedAccessories = { ...savedAccessories, [key]: { ...savedAccessories[key], ...update } };
  renderAppearanceAccessories();
  saving = saving.then(async () => {
    await savePreference({
      kind: 'accessory',
      value: {
        accessoryId,
        enabled,
        ...(explicitModel !== undefined ? { model: explicitModel } : {}),
        ...(explicitVariant !== undefined ? { variant: explicitVariant } : {}),
      },
    });
  });
}

function renderAppearanceAccessories(): void {
  if (!EXTERNAL_PACK_SETTINGS_ENABLED) {
    appearanceAccessories.replaceChildren();
    appearanceAccessories.hidden = true;
    appearanceSection.hidden = true;
    return;
  }
  const accessories = activeMemberAccessories();
  appearanceAccessories.replaceChildren();
  appearanceAccessories.hidden = accessories.length === 0;
  appearanceSection.hidden = accessories.length === 0;
  if (!accessories.length) return;

  for (const acc of accessories) {
    const state = savedAccessoryStateFor(acc);
    const enabled = state.enabled === true;
    const models = acc.models ?? [];
    const resolvedModel = models.find((m) => m.id === state.model)?.id ?? acc.defaultModel ?? models[0]?.id;
    const variants = acc.variants ?? [];
    const resolvedVariant = variants.find((v) => v.id === state.variant)?.id ?? acc.defaultVariant ?? variants[0]?.id;
    const hasSubOptions = models.length > 0 || variants.length > 0;

    const block = document.createElement('div');
    block.className = 'accessory-block';
    block.dataset.accessoryId = acc.id;

    const toggleRow = document.createElement('label');
    toggleRow.className = 'switch-row';
    toggleRow.append(document.createTextNode(acc.label));
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = enabled;
    checkbox.dataset.accessoryToggle = acc.id;
    checkbox.addEventListener('change', () => {
      commitAccessoryChange(acc.id, checkbox.checked);
    });
    toggleRow.append(checkbox);
    block.append(toggleRow);

    if (hasSubOptions) {
      const sub = document.createElement('div');
      sub.className = 'sub-option accessory-options';
      sub.hidden = !enabled;

      if (models.length > 0) {
        const modelRow = document.createElement('label');
        modelRow.className = 'switch-row';
        modelRow.append(document.createTextNode('型号'));
        const select = document.createElement('select');
        select.dataset.accessoryModel = acc.id;
        for (const m of models) {
          const opt = document.createElement('option');
          opt.value = m.id;
          opt.textContent = m.label;
          if (m.id === resolvedModel) opt.selected = true;
          select.append(opt);
        }
        select.addEventListener('change', () => {
          commitAccessoryChange(acc.id, true, select.value);
        });
        modelRow.append(select);
        sub.append(modelRow);
      }

      if (variants.length > 0) {
        const variantLabel = acc.variantLabel ?? '颜色';
        const variantRow = document.createElement('label');
        variantRow.className = 'switch-row';
        variantRow.append(document.createTextNode(variantLabel));

        const controlWrap = document.createElement('span');
        controlWrap.className = 'accessory-select-wrap';
        const activeVariantSpec = variants.find((v) => v.id === resolvedVariant);
        if (activeVariantSpec?.swatch) {
          const dot = document.createElement('span');
          dot.className = 'accessory-swatch';
          dot.style.background = activeVariantSpec.swatch;
          dot.setAttribute('aria-hidden', 'true');
          controlWrap.append(dot);
        }

        const select = document.createElement('select');
        select.dataset.accessoryVariant = acc.id;
        select.setAttribute('aria-label', `${acc.label}${variantLabel}`);
        for (const v of variants) {
          const opt = document.createElement('option');
          opt.value = v.id;
          opt.textContent = v.label;
          if (v.id === resolvedVariant) opt.selected = true;
          select.append(opt);
        }
        select.addEventListener('change', () => {
          commitAccessoryChange(acc.id, true, undefined, select.value);
        });
        controlWrap.append(select);
        variantRow.append(controlWrap);
        sub.append(variantRow);
      }

      block.append(sub);
    }

    appearanceAccessories.append(block);
  }
}

function renderCharacterPacks(): void {
  if (!EXTERNAL_PACK_SETTINGS_ENABLED) {
    characterPacksPanel.hidden = true;
    characterPackList.replaceChildren();
    renderAppearanceAccessories();
    return;
  }
  syncSwitchBuiltin();
  renderAppearanceAccessories();
  characterPackList.replaceChildren();
  if (!installedPacks.length) {
    const empty = document.createElement('li');
    empty.className = 'pack-empty';
    empty.textContent = '尚未导入外置角色包，可点击上方「导入 .ybpack」添加本地角色包。';
    characterPackList.append(empty);
    return;
  }
  const displayed = displayedSelection();
  for (const pack of installedPacks) {
    const isPackActive = activeSelection.packId === pack.id;
    const li = document.createElement('li');
    li.className = 'pack-card';
    li.dataset.packId = pack.id;
    li.dataset.active = String(isPackActive);

    const header = document.createElement('div');
    header.className = 'pack-card-header';
    const title = document.createElement('span');
    title.className = 'pack-card-title';
    title.textContent = pack.name;
    title.title = `${pack.name} (${pack.id})`;
    const meta = document.createElement('span');
    meta.className = 'pack-card-meta';
    meta.textContent = `v${pack.version} · ${pack.author}`;
    meta.title = `${pack.author} · ${pack.id}`;
    header.append(title, meta);

    const membersRow = document.createElement('div');
    membersRow.className = 'pack-card-members';
    for (const member of pack.members) {
      const ref: CharacterRef = { packId: pack.id, memberId: member.id };
      const selected = sameCharacterRef(displayed, ref);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pack-member-btn';
      btn.textContent = member.name;
      btn.title = `${pack.name} / ${member.name} (${member.id})`;
      btn.setAttribute('aria-pressed', String(selected));
      btn.disabled = packBusy;
      btn.addEventListener('click', () => {
        void activateCharacterSelection(ref);
      });
      membersRow.append(btn);
    }

    const footer = document.createElement('div');
    footer.className = 'pack-card-footer';
    const caps = document.createElement('span');
    caps.className = 'pack-capabilities';
    caps.textContent = formatCapabilities(pack.members);

    const uninstallBtn = document.createElement('button');
    uninstallBtn.type = 'button';
    uninstallBtn.className = 'pack-uninstall-btn';
    uninstallBtn.textContent = isPackActive ? '使用中' : '卸载';
    uninstallBtn.disabled = packBusy || isPackActive;
    uninstallBtn.title = isPackActive ? '请先切回内置角色或其他角色包后再卸载' : `卸载 ${pack.name}`;
    uninstallBtn.addEventListener('click', () => {
      void uninstallPack(pack);
    });
    footer.append(caps, uninstallBtn);

    li.append(header, membersRow, footer);
    characterPackList.append(li);
  }
}

async function refreshInstalledPacks(): Promise<void> {
  if (!tauri) return;
  if (!EXTERNAL_PACK_SETTINGS_ENABLED) {
    characterPacksPanel.hidden = true;
    return;
  }
  try {
    installedPacks = await tauri.core.invoke<PackSummary[]>('list_character_packs');
    renderCharacterPacks();
  } catch (error) {
    showPackStatus(formatPackError(error, '读取已安装角色包失败。'), 'error');
  }
}

async function activateCharacterSelection(selection: CharacterRef): Promise<void> {
  if (!tauri || packBusy) return;
  const prevTarget = targetSelection;
  const eventSeqBefore = targetEventSeq;
  packBusy = true;
  targetSelection = sameCharacterRef(selection, activeSelection) ? null : selection;
  importPackAction.disabled = true;
  renderCharacterPacks();
  try {
    const res = await tauri.core.invoke<CharacterActivationResponse>('request_character_selection', {
      selection,
    });
    if (targetEventSeq === eventSeqBefore) {
      const nextTarget = res.selection ?? selection;
      targetSelection = sameCharacterRef(nextTarget, activeSelection) ? null : nextTarget;
    }
    if (res.status === 'deferred') {
      showPackStatus('桌宠当前已隐藏，显示桌宠后生效。', 'info');
    } else {
      showPackStatus('正在切换角色…', 'info');
    }
  } catch (error) {
    if (targetEventSeq === eventSeqBefore) {
      targetSelection = prevTarget;
    }
    showPackStatus(formatPackError(error, '切换角色失败。'), 'error');
  } finally {
    packBusy = false;
    importPackAction.disabled = false;
    renderCharacterPacks();
  }
}

async function importPack(): Promise<void> {
  if (!tauri || packBusy) return;
  packBusy = true;
  importPackAction.disabled = true;
  renderCharacterPacks();
  try {
    const pickedPath = await tauri.core.invoke<string | null>('pick_character_pack_file');
    if (!pickedPath) return;
    showPackStatus('正在校验并导入角色包…', 'info');
    const summary = await tauri.core.invoke<PackSummary>('install_character_pack', { path: pickedPath });
    await refreshInstalledPacks();
    showPackStatus(`已导入角色包「${summary.name}」，点击下方成员即可启用。`, 'info');
  } catch (error) {
    showPackStatus(formatPackError(error, '导入角色包失败。'), 'error');
  } finally {
    packBusy = false;
    importPackAction.disabled = false;
    renderCharacterPacks();
  }
}

async function uninstallPack(pack: PackSummary): Promise<void> {
  if (!tauri || packBusy) return;
  packBusy = true;
  importPackAction.disabled = true;
  renderCharacterPacks();
  try {
    await tauri.core.invoke('uninstall_character_pack', { packId: pack.id });
    await refreshInstalledPacks();
    showPackStatus(`已卸载角色包「${pack.name}」。`, 'info');
  } catch (error) {
    showPackStatus(formatPackError(error, '卸载角色包失败。'), 'error');
  } finally {
    packBusy = false;
    importPackAction.disabled = false;
    renderCharacterPacks();
  }
}

function isUpdateMode(value: string): value is UpdateMode {
  return value === 'manual' || value === 'auto';
}

function showUpdateMessage(text: string, tone: 'info' | 'error'): void {
  updateMessage.textContent = text;
  updateMessage.dataset.tone = tone;
  updateMessage.hidden = false;
}

function clearUpdateMessage(): void {
  updateMessage.textContent = '';
  delete updateMessage.dataset.tone;
  updateMessage.hidden = true;
}

function resetUpdateCheckButton(): void {
  updateCheckLatest.hidden = true;
  updateCheckAction.hidden = false;
  updateCheckAction.disabled = false;
  updateCheckAction.textContent = '检查更新';
}

async function runUpdateCheck(): Promise<void> {
  if (!tauri || updateChecking) return;
  updateChecking = true;
  clearUpdateMessage();
  updateCheckLatest.hidden = true;
  updateCheckAction.hidden = false;
  updateCheckAction.disabled = true;
  updateCheckAction.textContent = '检查中…';
  try {
    const result = await tauri.core.invoke<ManualCheckResult>('check_for_updates');
    if (result.status === 'upToDate') {
      updateCheckAction.hidden = true;
      updateCheckLatest.hidden = false;
      clearUpdateMessage();
    } else if (result.status === 'available') {
      resetUpdateCheckButton();
      showUpdateMessage(`发现新版本 ${formatVersion(result.version)}`, 'info');
    } else {
      resetUpdateCheckButton();
      showUpdateMessage(result.message || '检查更新失败，请检查网络后重试', 'error');
    }
  } catch (error) {
    console.error('failed to check for updates', error);
    resetUpdateCheckButton();
    showUpdateMessage('检查更新失败，请检查网络后重试', 'error');
  } finally {
    updateChecking = false;
  }
}

function displayAutostart(enabled: boolean, gameModeState: boolean | undefined): void {
  autostartEnabled = enabled;
  autostartGameMode = gameModeState;
  autostartInput.checked = enabled;
  autostartGameModeRow.hidden = gameModeState === undefined || !enabled;
  autostartGameModeInput.checked = gameModeState === true;
}

function showAutostartStatus(message: string, tone?: 'error'): void {
  autostartStatus.textContent = message;
  if (tone) {
    autostartStatus.dataset.tone = tone;
  } else {
    delete autostartStatus.dataset.tone;
  }
}

function updateRestReminderOptions(): void {
  restReminderOptions.disabled = !restReminderEnabled.checked;
  restReminderRule.textContent = restReminderCondition.value === 'interval'
    ? '按设定间隔提醒，摸鱼时继续计时。'
    : '转椅摸鱼或偷偷玩手机时，重新计时。';
}

function displayRestReminder(preferences: RestReminderPreferences): void {
  restReminderEnabled.checked = preferences.enabled;
  restReminderMinutes.value = String(preferences.minutes);
  restReminderCondition.value = preferences.condition;
  updateRestReminderOptions();
}

function displayPreferences(preferences: PetPreferences, overFullscreen?: boolean): void {
  deviceDirection.value = String(preferences.devicesFacePet);
  keyboardLayout.value = isKeyboardLayout(preferences.keyboardLayout)
    ? preferences.keyboardLayout : defaultKeyboardLayout;
  updateModeSelect.value = isUpdateMode(preferences.updateMode) ? preferences.updateMode : 'auto';
  macosOverFullscreen.hidden = overFullscreen === undefined;
  powerSaving.hidden = preferences.powerSaving === undefined;
  for (const input of form.querySelectorAll<HTMLInputElement>('input[type="radio"], input[type="checkbox"]')) {
    if (
      input === autostartInput
      || input === autostartGameModeInput
      || input === restReminderEnabled
      || input.closest('#ai-settings')
      || input.closest('#appearance-accessories')
    ) {
      continue;
    }
    if (input.name === 'overFullscreen') {
      input.checked = overFullscreen === true;
      continue;
    }
    const value = preferences[input.name as keyof PetPreferences];
    input.checked = input.type === 'radio' ? input.value === String(value) : value === true;
  }
  savedAccessories = { ...(preferences.accessories ?? {}) };
  renderAppearanceAccessories();
  savedRestReminder = preferences.restReminder ?? defaultRestReminder;
  displayRestReminder(savedRestReminder);
}

function showError(message: string, error?: unknown): void {
  if (error) console.error(message, error);
  status.textContent = message;
  status.hidden = false;
}

async function loadSettings(): Promise<void> {
  if (!tauri) {
    characterPacksPanel.hidden = true;
    showError('请从桌宠打开设置。');
    return;
  }
  characterPacksPanel.hidden = !EXTERNAL_PACK_SETTINGS_ENABLED;
  try {
    const {
      appVersion,
      preferences,
      characterSelection,
      pendingCharacterSelection,
      selectionVersion,
      selectionFallbackReason,
      autostart,
      autostartGameMode: autostartGameModeEnabled,
      gameMode: gameModeEnabled,
      macosInput,
      overFullscreen,
      linuxInput,
    } = await tauri.core.invoke<PetSettings>('get_pet_settings');
    appVersionLabel.textContent = `当前版本 ${formatVersion(appVersion)}`;
    currentGameMode = gameModeEnabled === true;
    activeSelection = characterSelection ?? legacyCharacterToRef(preferences.character);
    targetSelection = pendingCharacterSelection ?? null;
    activeSelectionVersion = selectionVersion ?? 0;
    displayPreferences(preferences, overFullscreen);
    syncSwitchBuiltin();
    displayAutostart(autostart, autostartGameModeEnabled);
    displayMacosInput(macosInput);
    gameMode.hidden = gameModeEnabled === undefined;
    gameModeAction.hidden = gameModeEnabled === true;
    gameModeActive.hidden = gameModeEnabled !== true;
    linuxInputStatus.hidden = linuxInput === undefined;
    linuxInputStatus.textContent = linuxInput === undefined ? '' : linuxInputLabels[linuxInput];
    if (selectionFallbackReason && EXTERNAL_PACK_SETTINGS_ENABLED) {
      showPackStatus(selectionFallbackReason, 'error');
    }
    if (EXTERNAL_PACK_SETTINGS_ENABLED) await refreshInstalledPacks();
    fields.disabled = false;
    void loadAiSettings();
    startStatsPanel();
  } catch (error) {
    showError('读取设置失败。', error);
  }
}

gameModeAction.addEventListener('click', () => {
  gameModeStatus.textContent = '';
  gameModeDialog.showModal();
});

gameModeDialog.addEventListener('submit', async (event) => {
  if (!tauri || event.submitter?.getAttribute('value') !== 'restart') return;
  event.preventDefault();
  fields.disabled = true;
  gameModeDialog.close();
  gameModeStatus.textContent = '正在请求 Windows 管理员权限…';
  try {
    await saving;
    await tauri.core.invoke('restart_in_game_mode');
  } catch (error) {
    gameModeStatus.textContent = typeof error === 'string' ? error : '无法重启 YIERBUBU，请重试。';
    fields.disabled = false;
    gameModeAction.focus();
  }
});

function displayMacosInput(state: MacosInputStatus | undefined): void {
  macosInputState = state;
  macosInput.hidden = state === undefined;
  if (state === undefined) return;
  const { action, detail } = macosInputLabels[state];
  macosInputAction.hidden = action === undefined;
  macosInputAction.textContent = action ?? '';
  macosInputStatus.textContent = detail;
}

async function updateMacosInput(enabled?: boolean): Promise<void> {
  if (!tauri || macosInputState === undefined) return;
  const refreshing = enabled === undefined;
  if (macosInputUpdating) {
    if (refreshing) macosInputRefreshPending = true;
    return;
  }
  macosInputUpdating = true;
  macosInputAction.disabled = true;
  try {
    if (refreshing) {
      const settings = await tauri.core.invoke<PetSettings>('get_pet_settings');
      displayMacosInput(settings.macosInput);
    } else {
      displayMacosInput(await tauri.core.invoke<MacosInputStatus>('set_macos_input', { enabled }));
      status.hidden = true;
    }
  } catch (error) {
    showError(refreshing ? '读取键鼠同步状态失败。' : '更新键鼠同步状态失败。', error);
  } finally {
    macosInputUpdating = false;
    macosInputAction.disabled = false;
    if (macosInputRefreshPending) {
      macosInputRefreshPending = false;
      void updateMacosInput();
    }
  }
}

window.addEventListener('focus', () => {
  void updateMacosInput();
});

macosInputAction.addEventListener('click', () => {
  void updateMacosInput(macosInputState !== 'running');
});

function preferenceFor(input: EventTarget | null): PreferenceChange | undefined {
  if (input === updateModeSelect && isUpdateMode(updateModeSelect.value)) {
    return { kind: 'updateMode', value: updateModeSelect.value };
  }
  if (input === deviceDirection) return { kind: 'devicesFacePet', value: deviceDirection.value === 'true' };
  if (input === keyboardLayout && isKeyboardLayout(keyboardLayout.value)) {
    return { kind: 'keyboardLayout', value: keyboardLayout.value };
  }
  if (!(input instanceof HTMLInputElement)) return;
  switch (input.name) {
    case 'alwaysOnTop':
    case 'keyProjection':
    case 'powerSaving':
    case 'overFullscreen':
      return { kind: input.name, value: input.checked };
  }
}

async function updateAutostart(enabled: boolean, gameModeRequested: boolean): Promise<void> {
  if (!tauri || autostartUpdating) {
    displayAutostart(autostartEnabled, autostartGameMode);
    return;
  }
  autostartUpdating = true;
  autostartInput.disabled = true;
  autostartGameModeInput.disabled = true;
  const mayRequestElevation =
    autostartGameMode !== undefined &&
    !currentGameMode &&
    (gameModeRequested || autostartGameMode === true);
  showAutostartStatus(mayRequestElevation ? '正在请求 Windows 管理员权限…' : '');
  try {
    const result = await tauri.core.invoke<AutostartState>('set_autostart', {
      enabled,
      gameMode: gameModeRequested,
    });
    displayAutostart(result.enabled, result.gameMode);
    showAutostartStatus('');
    status.hidden = true;
  } catch (error) {
    displayAutostart(autostartEnabled, autostartGameMode);
    showAutostartStatus(
      typeof error === 'string' ? error : '更新开机自启动失败，请重试。',
      'error',
    );
  } finally {
    autostartUpdating = false;
    autostartInput.disabled = false;
    autostartGameModeInput.disabled = false;
  }
}

autostartInput.addEventListener('change', () => {
  void updateAutostart(autostartInput.checked, false);
});

autostartGameModeInput.addEventListener('change', () => {
  void updateAutostart(true, autostartGameModeInput.checked);
});

async function savePreference(change: PreferenceChange): Promise<boolean> {
  try {
    await tauri?.core.invoke('set_pet_preference', { change });
    status.hidden = true;
    return true;
  } catch (error) {
    showError('保存设置失败。', error);
    return false;
  }
}

updateCheckAction.addEventListener('click', () => {
  void runUpdateCheck();
});
shareLinkUrl.textContent = DOWNLOAD_URL;
let shareCopyBusy = false;
let shareCopyResetTimer: number | undefined;
shareAppAction.addEventListener('click', () => {
  if (shareCopyBusy) return;
  shareCopyBusy = true;
  void copyDownloadLink().then((result) => {
    shareCopyBusy = false;
    if (result !== 'copied') {
      showError('复制失败，请手动选中上面的链接复制。');
      return;
    }
    status.textContent = '';
    status.hidden = true;
    shareAppAction.textContent = '已复制 ✓';
    window.clearTimeout(shareCopyResetTimer);
    shareCopyResetTimer = window.setTimeout(() => {
      shareAppAction.textContent = '复制下载链接';
    }, 1800);
  });
});
openDownloadPageAction.addEventListener('click', () => {
  if (!tauri) {
    window.open(DOWNLOAD_URL, '_blank', 'noopener');
    return;
  }
  void tauri.core.invoke('open_download_page').catch((error: unknown) => {
    showError('打开下载页失败，请手动选中上面的链接复制。', error);
  });
});
importPackAction.addEventListener('click', () => {
  void importPack();
});
switchBuiltinAction.addEventListener('click', () => {
  void activateCharacterSelection(legacyCharacterToRef('一二'));
});

form.addEventListener('submit', (event) => event.preventDefault());
form.addEventListener('change', (event) => {
  if (event.target === restReminderEnabled || event.target === restReminderMinutes || event.target === restReminderCondition) {
    if (event.target === restReminderMinutes && !restReminderMinutes.reportValidity()) {
      restReminderMinutes.value = String(savedRestReminder.minutes);
      return;
    }
    updateRestReminderOptions();
    const revision = ++restReminderRevision;
    const value: RestReminderPreferences = {
      enabled: restReminderEnabled.checked,
      minutes: Number.isInteger(restReminderMinutes.valueAsNumber) ? restReminderMinutes.valueAsNumber : savedRestReminder.minutes,
      condition: restReminderCondition.value === 'interval' ? 'interval' : 'noFishing',
    };
    saving = saving.then(async () => {
      if (await savePreference({ kind: 'restReminder', value })) savedRestReminder = value;
      else if (revision === restReminderRevision) displayRestReminder(savedRestReminder);
    });
    return;
  }
  const change = preferenceFor(event.target);
  if (!change) return;
  saving = saving.then(async () => {
    const ok = await savePreference(change);
    if (!ok && change.kind === 'powerSaving' && powerSavingInput.checked === change.value) {
      powerSavingInput.checked = !change.value;
    }
    if (ok && change.kind === 'updateMode' && change.value === 'auto') {
      void runUpdateCheck();
    }
  });
});

void tauri?.window.getCurrentWindow().listen<PetPreferences>('pet-preferences', ({ payload }) => {
  savedAccessories = { ...(payload.accessories ?? {}) };
  renderAppearanceAccessories();
}).catch(console.error);

void tauri?.window.getCurrentWindow().listen<CharacterRef | null>('pet-selection-target-changed', ({ payload }) => {
  targetEventSeq += 1;
  targetSelection = payload && !sameCharacterRef(payload, activeSelection) ? payload : null;
  renderCharacterPacks();
}).catch(console.error);

void tauri?.window.getCurrentWindow().listen<CharacterSelectionSnapshot>('pet-character-selection', ({ payload }) => {
  if (payload.version < activeSelectionVersion) return;
  targetEventSeq += 1;
  activeSelectionVersion = payload.version;
  activeSelection = payload.selection;
  targetSelection = null;
  showPackStatus('');
  renderCharacterPacks();
}).catch(console.error);

void loadSettings();
