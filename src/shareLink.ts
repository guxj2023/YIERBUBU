import { tauri } from './desktopApi';

/** 好友下载安装入口：中继公开下载页（列出最新版本三端安装包，下载走中继代理，国内不用访问 GitHub）。 */
export const DOWNLOAD_URL = 'https://pet-companion-relay.app.workbuddy.host/download?sharecode=VCYXUQH3BT';

export type CopyResult = 'copied' | 'unavailable';

/** 复制文本：桌面端优先系统原生剪贴板（macOS 稳定），不行再退浏览器接口 / execCommand。 */
export async function copyText(text: string): Promise<CopyResult> {
  if (tauri) {
    try {
      await tauri.core.invoke('copy_text', { text });
      return 'copied';
    } catch {
      // 其他平台没有原生命令，或原生复制失败：走下面的回退路径
    }
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return 'copied';
    }
  } catch {
    // 继续走 execCommand
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '-9999px';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok ? 'copied' : 'unavailable';
}

export function copyDownloadLink(): Promise<CopyResult> {
  return copyText(DOWNLOAD_URL);
}
