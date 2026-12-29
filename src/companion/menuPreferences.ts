import { headphonePreference } from '../accessories';
import type { Character } from '../bearScene';
import { tauri, type PetPreferences } from '../desktopApi';
import { renderHeadphonesMenu, type HeadphoneAction, type MenuHeadphones } from './headphoneMenu';
import { createMenuSliders, type SliderAction } from './menuSliders';

export interface MenuPreferences {
  character: Character;
  isBuiltin?: boolean;
  hat?: string | null;
  hatStyle?: string | null;
  headphones?: MenuHeadphones;
  scale?: number;
  opacity?: number;
}

type PreferenceAction = { hat: string } | { headphones: boolean } | HeadphoneAction | SliderAction;

export function createMenuPreferences() {
  const hats = document.querySelectorAll<HTMLButtonElement>('#submenu-hat [data-hat]');
  const hatToggle = document.querySelector<HTMLButtonElement>('#hat-toggle')!;
  const hatOptions = document.querySelector<HTMLDivElement>('#hat-options')!;
  const headphonesToggle = document.querySelector<HTMLButtonElement>('#headphones-toggle')!;
  const headphonesOptions = document.querySelector<HTMLDivElement>('#headphones-options')!;
  let state: MenuPreferences | null = null;
  let queue = Promise.resolve();

  // 滑条和配饰共用队列，按用户操作顺序写入。
  function apply(action: PreferenceAction) {
    queue = queue.then(async () => {
      await tauri?.core.invoke('apply_pet_menu_action', { action });
    }).catch(error => console.error('菜单操作失败', error));
    return queue;
  }

  const renderSliders = createMenuSliders(() => state, apply);

  hatToggle.addEventListener('click', () => {
    if (!state) return;
    const last = state.hatStyle && state.hatStyle !== 'none' ? state.hatStyle : 'huangdi';
    void apply({ hat: state.hat && state.hat !== 'none' ? 'none' : last });
  });
  headphonesToggle.addEventListener('click', () => {
    if (state) void apply({ headphones: !state.headphones?.enabled });
  });
  for (const item of hats) {
    item.addEventListener('click', () => {
      const hat = item.dataset.hat;
      if (hat && hat !== state?.hat) void apply({ hat });
    });
  }

  function renderAccessories(prefs: MenuPreferences) {
    const worn = !!prefs.hat && prefs.hat !== 'none';
    hatToggle.setAttribute('aria-checked', String(worn));
    hatOptions.hidden = !worn;
    for (const item of hats) {
      item.setAttribute('aria-checked', String(item.dataset.hat === (prefs.hat ?? 'none')));
    }
    const enabled = prefs.headphones?.enabled === true;
    headphonesToggle.setAttribute('aria-checked', String(enabled));
    headphonesOptions.hidden = !enabled;
    renderHeadphonesMenu(headphonesOptions, prefs, apply);
  }

  return {
    render(next: MenuPreferences) {
      state = next;
      renderSliders(next);
      if (next.isBuiltin !== false) renderAccessories(next);
    },
    update(payload: PetPreferences) {
      if (!state) return;
      state.hat = payload.hat ?? 'none';
      const variant = payload.accessories?.['builtin:hat']?.variant;
      if (variant && variant !== 'none') state.hatStyle = variant;
      if (typeof payload.scale === 'number') state.scale = payload.scale;
      if (typeof payload.opacity === 'number') state.opacity = payload.opacity;
      if (payload.accessories !== undefined || typeof payload.headphones === 'boolean') {
        const hp = headphonePreference(payload.accessories ?? {}, payload.headphones === true);
        state.headphones = { enabled: hp.enabled, model: hp.model, color: hp.color ?? '' };
      }
      // 拖动期间滑条自己维护数值，避免旧广播把用户输入改回去。
      if (state.isBuiltin !== false) renderAccessories(state);
    },
  };
}
