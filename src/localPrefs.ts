/**
 * 本机显示偏好的读取与应用。
 *
 * 尺寸、透明度、键鼠方向、按键投影、角色都是**本端设置**：我怎么设，
 * 桌宠在我屏幕上就长什么样。陪伴模式里对端只负责「他在做什么」，
 * 不负责「他在我这里该多大、多透明」。
 *
 * 主窗和对方窗口共用这一套：启动时读一次，之后监听 pet-preferences。
 * 两个窗口的差别只在「设置变了之后要额外做什么」，那个由 onDevicesChanged
 * 回调交给各自的调用方。
 */
import { defaultRestReminder, tauri, type PetPreferences } from './desktopApi';

export interface ApplyOptions {
  /** stage 元素，透明度设在它上面。 */
  stage: HTMLElement | null;
  /** 投影层，关掉投影或换键鼠方向时要清空。 */
  projectionLayer: HTMLElement | null;
  /** 键鼠方向变了：主窗要重置手的姿态，对方窗口没有手，可以为空。 */
  onDevicesChanged?: () => void;
}

/** 当前生效的偏好。初值是默认值，读完设置会被覆盖。 */
export const localPrefs: PetPreferences = {
  character: '一二',
  scale: 100,
  opacity: 100,
  alwaysOnTop: true,
  keyProjection: false,
  devicesFacePet: false,
  updateMode: 'manual',
  keyboardLayout: '87',
  restReminder: defaultRestReminder,
};

export function setOpacity(stage: HTMLElement | null, percentage: number): void {
  if (!stage) return;
  const opacity = String(percentage / 100);
  if (stage.style.opacity !== opacity) stage.style.opacity = opacity;
}

/**
 * 把一份偏好应用到画面上。
 *
 * 返回「键鼠方向是否变了」——调用方要据此决定要不要重置手的姿态。
 * 不在这里做，因为只有主窗有手。
 */
export function applyLocalPrefs(next: PetPreferences, options: ApplyOptions): boolean {
  const devicesChanged = next.devicesFacePet !== localPrefs.devicesFacePet;
  Object.assign(localPrefs, next);
  setOpacity(options.stage, next.opacity);
  if (!next.keyProjection || devicesChanged) options.projectionLayer?.replaceChildren();
  if (devicesChanged) options.onDevicesChanged?.();
  return devicesChanged;
}

/**
 * 挂上「设置变了」的监听。
 *
 * 不 await：Tauri 的 listen() 返回的 Promise 在对方窗口里不一定 resolve，
 * await 会把后面所有监听都堵死。
 */
export function watchLocalPrefs(options: ApplyOptions): void {
  const petWindow = tauri?.window.getCurrentWindow();
  if (!petWindow) return;
  void petWindow.listen<PetPreferences>('pet-preferences', ({ payload }) => {
    applyLocalPrefs(payload, options);
  });
}
