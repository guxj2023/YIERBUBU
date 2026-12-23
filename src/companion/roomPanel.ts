import { tauri } from '../desktopApi';

type Draft = { room: string; nickname: string };

export interface MenuRoom extends Draft {
  autoJoin: boolean;
  joined: boolean;
  connected: boolean;
  // 正在编辑的草稿可以和当前会话不同。
  joinedRoom: string;
  joinedNickname: string;
}

interface MenuHost {
  refresh(): Promise<void>;
  visible(): boolean;
  keyboardFocus(): boolean;
}

function errorText(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.trim()) return error;
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}

export function createRoomPanel(section: HTMLElement, host: MenuHost) {
  const core = tauri?.core;
  const note = section.querySelector<HTMLElement>('#room-note')!;
  const code = section.querySelector<HTMLInputElement>('#room-code')!;
  const nick = section.querySelector<HTMLInputElement>('#room-nick')!;
  const auto = section.querySelector<HTMLButtonElement>('#room-auto')!;
  const join = section.querySelector<HTMLButtonElement>('#room-join')!;
  const leave = section.querySelector<HTMLButtonElement>('#room-leave')!;
  const draft = (): Draft => ({ room: code.value.trim(), nickname: nick.value.trim() });

  let room: MenuRoom | null = null;
  let character = '';
  let edited = false;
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
    if (!core || !room || busy) return;
    edited = true;
    error = '';
    update();
    const values = draft();
    if (queuedDraft) {
      Object.assign(queuedDraft, values);
      return;
    }
    void enqueue(() => core.invoke<void>('save_companion_draft', values), values).catch(reason => {
      if (queuedDraft || busy) return;
      error = errorText(reason, '保存房间信息失败');
      update();
    });
  }

  function focusables(): HTMLElement[] {
    return [code, nick, auto, join, leave].filter(el => !el.disabled && !el.closest('[hidden]'));
  }

  function restoreFocus(force = false): void {
    if (!host.keyboardFocus() || !host.visible()) return;
    const active = document.activeElement;
    if (!force && !section.contains(active)) return;
    const controls = focusables();
    if (active instanceof HTMLElement && controls.includes(active)) return;
    controls[0]?.focus({ preventScroll: true });
  }

  function update(): void {
    const joined = room?.joined === true;
    const values = draft();
    code.disabled = nick.disabled = !room;
    code.readOnly = nick.readOnly = busy;
    auto.disabled = !room || busy;
    auto.setAttribute('aria-checked', String(autoJoin()));
    join.textContent = joined ? '重新加入' : '加入房间';
    join.hidden = room?.joined === true && values.room === room.joinedRoom
      && (values.nickname || character) === room.joinedNickname;
    join.disabled = !room || busy || !values.room;
    leave.hidden = !joined;
    leave.disabled = !joined || busy;

    note.dataset.state = 'idle';
    if (!room) note.textContent = '中继未启动';
    else if (error) note.textContent = error;
    else if (!joined) note.textContent = '在线，未加入房间';
    else {
      note.textContent = room.connected ? `已加入「${room.joinedRoom}」` : `正在加入「${room.joinedRoom}」…`;
      note.dataset.state = room.connected ? 'joined' : 'joining';
    }
    restoreFocus();
  }

  function render(state: { room?: MenuRoom | null; character: string }): void {
    room = state.room ?? null;
    character = state.character;
    nick.placeholder = character ? `默认用「${character}」` : '默认用角色名';
    if (!room?.joined || room.connected) stopPolling();
    if (!room) error = '';
    if (room && !edited) {
      if (code.value !== room.room) code.value = room.room;
      if (nick.value !== room.nickname) nick.value = room.nickname;
    }
    update();
  }

  // 最多刷新四次，一次只挂一个定时器。连接成功、退出或关闭菜单后停止。
  let timer: number | undefined;
  const delays = [350, 550, 900, 1400];
  function stopPolling(): void {
    window.clearTimeout(timer);
    timer = undefined;
  }

  function poll(index = 0): void {
    if (index >= delays.length || !room?.joined || room.connected || !host.visible()) return;
    const id = window.setTimeout(async () => {
      if (!host.visible() || !room?.joined || room.connected) return;
      await host.refresh().catch(console.error);
      if (timer === id) poll(index + 1);
    }, delays[index]);
    timer = id;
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

  async function runAction(kind: 'join' | 'leave'): Promise<void> {
    if (!core || !room || busy) return;
    // 入队前同时取三个值，避免等待保存期间的菜单刷新混入旧设置。
    const values = { ...draft(), autoJoin: autoJoin() };
    if (kind === 'join' && !values.room) return;
    stopPolling();
    busy = true;
    error = '';
    update();
    try {
      await enqueue(() => kind === 'leave'
        ? core.invoke<void>('leave_companion')
        : core.invoke<void>('join_companion', values));
      edited = false;
      error = '';
      await host.refresh();
      if (kind === 'join') poll();
    } catch (reason) {
      error = errorText(reason, kind === 'leave' ? '退出房间失败' : '加入房间失败');
    } finally {
      busy = false;
      update();
      restoreFocus(true);
    }
  }

  for (const input of [code, nick]) {
    input.addEventListener('input', saveDraft);
    input.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      if (!join.hidden && !join.disabled) void runAction('join');
    });
  }
  auto.addEventListener('click', toggleAutoJoin);
  join.addEventListener('click', () => void runAction('join'));
  leave.addEventListener('click', () => void runAction('leave'));

  return { render, focusables, stopPolling };
}
