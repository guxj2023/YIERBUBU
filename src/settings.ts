import './settings.css';
import { startStatsPanel } from './statsPanel';
import { tauri, type LinuxInputStatus, type MacosInputStatus, type PetPreferences, type PetSettings, type PreferenceChange } from './desktopApi';
import { defaultKeyboardLayout, isKeyboardLayout } from './keyboard';
import { visibleCharacter } from './characters';

const form = document.querySelector<HTMLFormElement>('#settings')!;
const fields = document.querySelector<HTMLFieldSetElement>('#settings-fields')!;
const status = document.querySelector<HTMLParagraphElement>('#settings-status')!;
const ranges = (['scale', 'opacity'] as const).map((kind) => ({
  kind,
  input: document.querySelector<HTMLInputElement>(`#pet-${kind}`)!,
  output: document.querySelector<HTMLOutputElement>(`#${kind}-value`)!,
}));
const deviceDirection = document.querySelector<HTMLSelectElement>('#device-direction')!;
const keyboardLayout = document.querySelector<HTMLSelectElement>('#keyboard-layout')!;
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
    detail: '请在系统设置的「隐私与安全性 → 输入监控」中允许 YIERBUBU。若系统提示，请重新打开应用。',
  },
  unavailable: { action: '重试', detail: '暂时无法开启键鼠同步，请重试或重新打开应用。' },
  unsupported: { detail: '全局键鼠同步需要 macOS 10.15 或更高版本。' },
};
let macosInputState: MacosInputStatus | undefined;
let macosInputUpdating = false;
let macosInputRefreshPending = false;
let saving = Promise.resolve();

function displayPercentage(input: HTMLInputElement, output: HTMLOutputElement): void {
  const label = `${input.value}%`;
  output.value = label;
  input.setAttribute('aria-valuetext', label);
}

function displayPreferences(preferences: PetPreferences, autostart: boolean, overFullscreen?: boolean): void {
  for (const { kind, input, output } of ranges) {
    input.value = String(preferences[kind]);
    displayPercentage(input, output);
  }
  deviceDirection.value = String(preferences.devicesFacePet);
  keyboardLayout.value = isKeyboardLayout(preferences.keyboardLayout)
    ? preferences.keyboardLayout : defaultKeyboardLayout;
  macosOverFullscreen.hidden = overFullscreen === undefined;
  for (const input of form.querySelectorAll<HTMLInputElement>('input[type="radio"], input[type="checkbox"]')) {
    if (input.name === 'autostart' || input.name === 'overFullscreen') {
      input.checked = (input.name === 'autostart' ? autostart : overFullscreen) === true;
      continue;
    }
    const value = preferences[input.name as keyof PetPreferences];
    const expected = input.name === 'character' ? visibleCharacter(value) : value;
    input.checked = input.type === 'radio' ? input.value === String(expected) : value === true;
  }
}

function showError(message: string, error?: unknown): void {
  if (error) console.error(message, error);
  status.textContent = message;
  status.hidden = false;
}

async function loadSettings(): Promise<void> {
  if (!tauri) {
    showError('请从桌宠打开设置。');
    return;
  }
  try {
    const { preferences, autostart, gameMode: gameModeEnabled, macosInput, overFullscreen, linuxInput } =
      await tauri.core.invoke<PetSettings>('get_pet_settings');
    displayPreferences(preferences, autostart, overFullscreen);
    displayMacosInput(macosInput);
    gameMode.hidden = gameModeEnabled === undefined;
    gameModeAction.hidden = gameModeEnabled === true;
    gameModeActive.hidden = gameModeEnabled !== true;
    linuxInputStatus.hidden = linuxInput === undefined;
    linuxInputStatus.textContent = linuxInput === undefined ? '' : linuxInputLabels[linuxInput];
    fields.disabled = false;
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
  if (input === deviceDirection) return { kind: 'devicesFacePet', value: deviceDirection.value === 'true' };
  if (input === keyboardLayout && isKeyboardLayout(keyboardLayout.value)) {
    return { kind: 'keyboardLayout', value: keyboardLayout.value };
  }
  if (!(input instanceof HTMLInputElement)) return;
  switch (input.name) {
    case 'character':
      return { kind: 'character', value: visibleCharacter(input.value) };
    case 'alwaysOnTop':
      return { kind: 'alwaysOnTop', value: input.checked };
    case 'keyProjection':
      return { kind: 'keyProjection', value: input.checked };
    case 'autostart':
    case 'overFullscreen':
      return { kind: input.name, value: input.checked };
  }
}

async function savePreference(change: PreferenceChange): Promise<void> {
  try {
    await tauri?.core.invoke('set_pet_preference', { change });
    status.hidden = true;
  } catch (error) {
    showError('保存设置失败。', error);
  }
}

for (const { kind, input, output } of ranges) {
  let pending: number | undefined;
  let queued = false;
  input.addEventListener('input', () => {
    displayPercentage(input, output);
    pending = input.valueAsNumber;
    if (queued) return;
    queued = true;
    saving = saving.then(async () => {
      // 拖动快于设置更新时，跳过中间值，保留最后一次选择。
      while (pending !== undefined) {
        const value = pending;
        pending = undefined;
        await savePreference({ kind, value });
      }
      queued = false;
    });
  });
}

form.addEventListener('submit', (event) => event.preventDefault());
form.addEventListener('change', (event) => {
  const change = preferenceFor(event.target);
  if (!change) return;
  saving = saving.then(() => savePreference(change));
});

void loadSettings();
startStatsPanel();
