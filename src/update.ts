import './update.css';
import { formatVersion, tauri, type UpdatePromptState } from './desktopApi';

const versionEl = document.querySelector<HTMLParagraphElement>('#update-version')!;
const forcedNoticeEl = document.querySelector<HTMLParagraphElement>('#forced-notice')!;
const notesEl = document.querySelector<HTMLDivElement>('#update-notes')!;
const progressBox = document.querySelector<HTMLElement>('#progress-box')!;
const progressLabel = document.querySelector<HTMLSpanElement>('#progress-label')!;
const progressDetail = document.querySelector<HTMLSpanElement>('#progress-detail')!;
const progressBar = document.querySelector<HTMLProgressElement>('#progress-bar')!;
const errorEl = document.querySelector<HTMLParagraphElement>('#update-error')!;
const ignoreVersionBtn = document.querySelector<HTMLButtonElement>('#btn-ignore-version')!;
const ignoreBtn = document.querySelector<HTMLButtonElement>('#btn-ignore')!;
const quitBtn = document.querySelector<HTMLButtonElement>('#btn-quit')!;
const updateBtn = document.querySelector<HTMLButtonElement>('#btn-update')!;

let autoInstallStarted = false;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function render(state: UpdatePromptState): void {
  versionEl.textContent = `${formatVersion(state.currentVersion)} → ${formatVersion(state.version)}`;
  const notes = state.notes.trim();
  notesEl.textContent = notes.length > 0 ? notes : '本次更新包含功能优化与问题修复。';

  const busy = state.phase === 'downloading' || state.phase === 'installing';
  forcedNoticeEl.hidden = !state.forced;
  forcedNoticeEl.textContent = state.forced ? '当前版本已不再受支持，请先完成更新再继续使用。' : '';
  ignoreVersionBtn.hidden = state.forced || !state.allowIgnoreVersion;
  ignoreVersionBtn.disabled = busy;
  ignoreBtn.hidden = state.forced;
  ignoreBtn.disabled = busy;
  quitBtn.hidden = !state.forced;
  quitBtn.disabled = busy;
  updateBtn.disabled = busy;
  updateBtn.textContent = state.phase === 'error' ? '重试更新' : '更新';

  if (state.forced && state.phase === 'available' && !autoInstallStarted) {
    autoInstallStarted = true;
    void tauri?.core.invoke('install_pending_update').catch((error) => {
      console.error('failed to install forced update', error);
    });
  }

  if (state.phase === 'downloading') {
    progressBox.hidden = false;
    progressLabel.textContent = '正在下载更新…';
    if (state.total && state.total > 0) {
      const ratio = Math.min(100, Math.round((state.downloaded / state.total) * 100));
      progressBar.max = 100;
      progressBar.value = ratio;
      progressDetail.textContent = `${ratio}% (${formatBytes(state.downloaded)} / ${formatBytes(state.total)})`;
    } else {
      progressBar.removeAttribute('value');
      progressDetail.textContent = formatBytes(state.downloaded);
    }
  } else if (state.phase === 'installing') {
    progressBox.hidden = false;
    progressLabel.textContent = '正在校验并安装更新…';
    progressDetail.textContent = '即将自动重启';
    progressBar.max = 100;
    progressBar.value = 100;
  } else {
    progressBox.hidden = true;
    progressDetail.textContent = '';
  }

  if (state.phase === 'error' && state.error) {
    errorEl.textContent = state.error;
    errorEl.hidden = false;
  } else {
    errorEl.textContent = '';
    errorEl.hidden = true;
  }
}

async function init(): Promise<void> {
  if (!tauri) {
    errorEl.textContent = '请从桌宠打开更新窗口。';
    errorEl.hidden = false;
    ignoreBtn.disabled = true;
    updateBtn.disabled = true;
    return;
  }

  void tauri.window
    .getCurrentWindow()
    .listen<UpdatePromptState>('update-state', ({ payload }) => {
      render(payload);
    })
    .catch(console.error);

  try {
    const state = await tauri.core.invoke<UpdatePromptState | null>('get_update_state');
    if (state) {
      render(state);
    } else {
      await tauri.core.invoke('dismiss_update');
    }
  } catch (error) {
    console.error('failed to load update state', error);
    errorEl.textContent = '读取更新信息失败，请关闭后重试。';
    errorEl.hidden = false;
  }
}

updateBtn.addEventListener('click', () => {
  if (!tauri || updateBtn.disabled) return;
  void tauri.core.invoke('install_pending_update').catch((error) => {
    console.error('failed to install update', error);
  });
});

ignoreBtn.addEventListener('click', () => {
  if (!tauri || ignoreBtn.disabled) return;
  void tauri.core.invoke('dismiss_update').catch(console.error);
});

ignoreVersionBtn.addEventListener('click', () => {
  if (!tauri || ignoreVersionBtn.disabled) return;
  void tauri.core.invoke('ignore_current_update_version').catch(console.error);
});

quitBtn.addEventListener('click', () => {
  if (!tauri || quitBtn.disabled) return;
  void tauri.core.invoke('quit_app').catch(console.error);
});

void init();
