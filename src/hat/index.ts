import type { drawHat as draw } from './render';

export { isHat, type HatId } from './geometry';
export type { HatSpace } from './render';

let renderer: typeof draw | undefined;
let pending: Promise<void> | undefined;

export function loadHats(): Promise<void> {
  return pending ??= import('./render').then(module => {
    renderer = module.drawHat;
  }).catch(error => {
    pending = undefined;
    throw error;
  });
}

export function drawHat(...args: Parameters<typeof draw>): void {
  renderer?.(...args);
}
