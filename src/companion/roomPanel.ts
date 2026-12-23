import { tauri } from '../desktopApi';

type Draft = { room: string; nickname: string };

export interface MenuRoom extends Draft {
  autoJoin: boolean;
  joined: boolean;
  // 正在编辑的草稿可以和当前会话不同。
  joinedRoom: string;
}

function errorText(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.trim()) return error;
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}

export function createRoomPanel(section: HTMLElement, refresh: () => Promise<void>) {
  const core = tauri?.core;
  const feedback = section.querySelector<HTMLElement>('#room-error')!;
  const code = section.querySelector<HTMLInputElement>('#room-code')!;
  const nick = section.querySelector<HTMLInputElement>('#room-nick')!;
  const auto = section.querySelector<HTMLButtonElement>('#room-auto')!;
  const action = section.querySelector<HTMLButtonElement>('#room-action')!;
  const draft = (): Draft => ({ room: code.value.trim(), nickname: nick.value.trim() });

  let room: MenuRoom | null = null;
  let edited = false;
  let composing = false;
  let lastDraft: Draft | undefined;
  let busy = false;
  let error = '';
  let pendingAuto: { autoJoin: boolean } | undefined;
  const autoJoin = () => pendingAuto?.autoJoin ?? room?.autoJoin ?? false;

  // 只合并相邻且尚未发出的草稿。开关、加入和退出都要保留在原来的位置。
  let tail = Promise.resolve();
  let queuedDraft: Draft | undefined;
  function enqueue(write: () => Promise<void>, changes?: Draft): Promise<void> {
    queuedDraft = changes;
    const run = () => {
      if (queuedDraft === changes) queuedDraft = undefined;
      return write();
    };
    tail = tail.then(run, run);
    return tail;
  }

  function saveDraft(): void {
    if (!core || !room || busy || composing) return;
    const values = draft();
    // 部分输入法会在 compositionend 后再发一次相同的 input。
    if (lastDraft?.room === values.room && lastDraft.nickname === values.nickname) return;
    lastDraft = values;
    edited = true;
    error = '';
    update();
    if (queuedDraft) {
      Object.assign(queuedDraft, values);
      return;
    }
    void enqueue(() => core.invoke<void>('save_companion_draft', values), values).catch(reason => {
      if (queuedDraft) return;
      lastDraft = undefined;
      error = errorText(reason, '保存房间信息失败');
      update();
    });
  }

  function update(): void {
    const joined = room?.joined === true;
    code.disabled = nick.disabled = !room;
    code.readOnly = nick.readOnly = busy;
    auto.disabled = !room || busy;
    auto.setAttribute('aria-checked', String(autoJoin()));
    // 按钮只跟随当前会话。改草稿、连接中或重连都不切换操作。
    action.textContent = joined ? '退出房间' : '加入房间';
    action.classList.toggle('is-joined', joined);
    action.disabled = !room || busy || (!joined && !code.value.trim());
    action.title = room?.joined ? `退出「${room.joinedRoom}」` : '';
    feedback.textContent = error;
    feedback.hidden = !error;
  }

  function render(state: { room?: MenuRoom | null; character: string }): void {
    room = state.room ?? null;
    const character = state.character;
    nick.placeholder = character ? `默认用「${character}」` : '默认用角色名';
    if (!room) error = '';
    if (room && !edited && !composing) {
      if (code.value !== room.room) code.value = room.room;
      if (nick.value !== room.nickname) nick.value = room.nickname;
      lastDraft = draft();
    }
    update();
  }

  async function toggleAutoJoin(): Promise<void> {
    if (!core || !room || busy) return;
    const next = { autoJoin: !autoJoin() };
    pendingAuto = next;
    error = '';
    update();
    try {
      await enqueue(() => core.invoke<void>('set_companion_auto_join', next));
      if (room) room = { ...room, ...next };
    } catch (reason) {
      if (pendingAuto === next) error = errorText(reason, '保存自动加入设置失败');
    } finally {
      if (pendingAuto === next) pendingAuto = undefined;
      update();
    }
  }

  async function toggleRoom(): Promise<void> {
    if (!core || !room || action.disabled) return;
    const leaving = room.joined;
    // 入队前同时取三个值，避免等待保存期间的菜单刷新混入旧设置。
    const values = { ...draft(), autoJoin: autoJoin() };
    busy = true;
    error = '';
    update();
    try {
      await enqueue(() => leaving
        ? core.invoke<void>('leave_companion')
        : core.invoke<void>('join_companion', values));
      // 退出只结束当前会话。即使之前的草稿保存失败，也保留输入供下次加入。
      if (!leaving) {
        edited = false;
        error = '';
      }
      await refresh();
    } catch (reason) {
      error = errorText(reason, leaving ? '退出房间失败' : '加入房间失败');
    } finally {
      busy = false;
      update();
    }
  }

  for (const input of [code, nick]) {
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => {
      composing = false;
      saveDraft();
    });
    input.addEventListener('input', event => {
      if (!(event instanceof InputEvent && event.isComposing)) saveDraft();
    });
  }

  // 输入区的方向键、空格、回车和输入法确认都留给编辑器。Tab 仅切换两个输入框。
  section.addEventListener('keydown', event => {
    event.stopPropagation();
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Tab' && (event.target === code || event.target === nick)) {
      event.preventDefault();
      (event.target === code ? nick : code).focus({ preventScroll: true });
    }
  });

  // 键盘触发的 click 的 detail 为 0。忽略双击的第二次，防止刚加入又退出。
  function onMouseClick(button: HTMLButtonElement, handler: () => Promise<void>): void {
    button.addEventListener('click', event => {
      if (!composing && event.detail === 1 && event.button === 0 && !button.disabled) void handler();
    });
  }
  onMouseClick(auto, toggleAutoJoin);
  onMouseClick(action, toggleRoom);

  return render;
}
