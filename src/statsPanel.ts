import './statsPanel.css';
import { tauri, type InputStats } from './desktopApi';

// 按约 4,000 个移动单位折算 1 米，实际距离受设备与系统缩放影响。
function distance(px: number): string {
  const meters = px / 4_000;
  if (meters >= 1_000) return `${(meters / 1_000).toFixed(2)} km`;
  return `${meters.toFixed(meters > 0 && meters < 10 ? 1 : 0)} m`;
}

export function startStatsPanel(): void {
  const api = tauri;
  if (!api) return;
  const panel = document.querySelector<HTMLElement>('#stats')!;
  const error = panel.querySelector<HTMLElement>('#stats-error')!;
  const output = (id: string) => panel.querySelector<HTMLOutputElement>('#stat-' + id)!;
  let timer: number | undefined;
  let reading = false;
  panel.hidden = false;

  const refresh = async (): Promise<void> => {
    window.clearTimeout(timer);
    if (document.hidden || reading) return;
    reading = true;
    try {
      const today = await api.core.invoke<InputStats>('get_input_stats');
      output('keys').value = today.keys.toLocaleString('zh-CN');
      output('clicks').value = today.clicks.toLocaleString('zh-CN');
      output('scrolls').value = today.scrolls.toLocaleString('zh-CN');
      output('distance').value = distance(today.mousePx);
      error.hidden = true;
    } catch {
      error.hidden = false;
    } finally {
      reading = false;
      if (!document.hidden) timer = window.setTimeout(refresh, 5_000);
    }
  };
  document.addEventListener('visibilitychange', refresh);
  void refresh();
}
