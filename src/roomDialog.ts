/**
 * 陪伴房间设置小窗（右键菜单「房间 → 房间设置…」打开）。
 *
 * 房间相关的输入与按钮逻辑在 roomSettings.ts，这里只负责启动和窗口重新聚焦时刷新。
 */
import './settings.css';
import { initRoomSettings, refreshRoom } from './roomSettings';

initRoomSettings();
void refreshRoom();
window.addEventListener('focus', () => {
  void refreshRoom();
});
