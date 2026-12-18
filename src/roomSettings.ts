/**
 * 设置页的「房间」区块：加入 / 退出 / 记住下次自动加入。
 *
 * 单独一个模块，让 settings.ts 相对 main 少改一点。
 */
import './roomSettings.css';
import { tauri } from './desktopApi';

/** 中继侧返回的房间状态。`connected` 是 websocket 是否真的连上了。 */
interface CompanionView {
  companion: { autoJoin: boolean; room: string; nickname: string };
  /** websocket 真的连上了（app 开着一般都连上）。 */
  connected: boolean;
  /** 这次启动在不在房间里。false = 只在线，不和其他人协同。 */
  joined: boolean;
}

let roomJoined = false;
let roomBusy = false;
/// 当前房间身份，用来判断输入框有没有被改过（改过就该「重新加入」）。
let roomCurrent = { room: '', nickname: '' };

/// 这个按钮此刻该干什么：进去 / 出来 / 带着新昵称或新房间码重进。
function roomActionKind(): 'join' | 'leave' | 'rejoin' {
  if (!roomJoined) return 'join';
  const same = roomCode.value.trim() === roomCurrent.room
    && roomNick.value.trim() === roomCurrent.nickname;
  return same ? 'leave' : 'rejoin';
}

function syncRoomAction(): void {
  const kind = roomActionKind();
  roomAction.textContent = kind === 'leave' ? '退出房间' : kind === 'rejoin' ? '重新加入' : '加入房间';
  // 退出不需要房间码；加入/重新加入需要一个。
  roomAction.disabled = roomBusy || (kind !== 'leave' && roomCode.value.trim() === '');
}

function roomHintText(view: CompanionView): string {
  const { autoJoin, room } = view.companion;
  if (!view.joined) {
    if (!room) return '在线，还没加入房间。填一个房间码，和想一起玩的人用同一个。';
    // 退出房间不断线：别人看得到你在用，但看不到你的桌宠在做什么。
    return autoJoin
      ? `在线，未加入房间（下次启动会回到「${room}」）`
      : '在线，未加入房间';
  }
  const suffix = autoJoin ? '，下次启动会自动加入' : '';
  return view.connected ? `已加入「${room}」${suffix}` : `正在加入「${room}」…`;
}

/** 把服务端的房间状态画到设置页，顺便理一遍按钮的可用状态。 */
function applyRoomView(view: CompanionView): void {
  roomJoined = view.joined;
  roomCode.value = view.companion.room || roomCode.value;
  if (view.companion.nickname) roomNick.value = view.companion.nickname;
  roomAuto.checked = view.companion.autoJoin;
  roomCurrent = {
    room: (view.companion.room || '').trim(),
    nickname: (view.companion.nickname || '').trim(),
  };
  syncRoomAction();
  roomHint.textContent = roomHintText(view);
}

export async function refreshRoom(): Promise<void> {
  if (!tauri) return;
  try {
    applyRoomView(await tauri.core.invoke<CompanionView>('get_companion'));
  } catch {
    // 读不到就留空
  }
}

/** 加入 / 退出之后刷新几次：`connected` 要等 websocket 真连上才变。 */
async function settleRoom(): Promise<void> {
  await refreshRoom();
  window.setTimeout(() => void refreshRoom(), 800);
  window.setTimeout(() => void refreshRoom(), 2400);
}

async function runRoomAction(action: () => Promise<CompanionView>): Promise<void> {
  if (!tauri || roomBusy) return;
  roomBusy = true;
  roomAction.disabled = true;
  try {
    applyRoomView(await action());
    void settleRoom();
  } catch (error) {
    roomHint.textContent = error instanceof Error ? error.message : `房间操作失败：${String(error)}`;
  } finally {
    roomBusy = false;
    void refreshRoom();
  }
}

const roomNick = document.querySelector<HTMLInputElement>('#room-nick')!;
const roomCode = document.querySelector<HTMLInputElement>('#room-code')!;
const roomAction = document.querySelector<HTMLButtonElement>('#room-action')!;
const roomAuto = document.querySelector<HTMLInputElement>('#room-auto')!;
const roomHint = document.querySelector<HTMLParagraphElement>('#room-hint')!;

/** 绑定房间区块的按钮与输入框。settings.ts 启动时调一次。 */
export function initRoomSettings(): void {
  // ---- 房间：加入 / 退出 / 记住下次自动加入 ----
  roomCode.addEventListener('input', syncRoomAction);
  roomNick.addEventListener('input', syncRoomAction);
  roomAction.addEventListener('click', () => {
    const client = tauri;
    if (!client) return;
    if (roomActionKind() === 'leave') {
      void runRoomAction(() => client.core.invoke<CompanionView>('leave_companion'));
      return;
    }
    void runRoomAction(() => client.core.invoke<CompanionView>('join_companion', {
      room: roomCode.value.trim(),
      nickname: roomNick.value.trim(),
      autoJoin: roomAuto.checked,
    }));
  });
  roomAuto.addEventListener('change', () => {
    // 还没加入时不用单独存：按「加入房间」会把这个勾选一起提交。
    if (!tauri || roomBusy || !roomJoined) return;
    void tauri.core.invoke<CompanionView>('set_companion_auto_join', { autoJoin: roomAuto.checked })
      .then(applyRoomView)
      .catch((error: unknown) => {
        roomHint.textContent = error instanceof Error ? error.message : String(error);
      });
  });
}
