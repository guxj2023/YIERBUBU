import {
  AIRPODS_MAX_COLORS,
  BEIHAI_BEAR_COLORS,
  BEIHAI_BEAR_MODEL_ID,
  BUILTIN_AIRPODS_MAX_ID,
  EARPODS_MODEL_ID,
  HEADPHONE_MODELS,
  resolveAirPodsMaxColor,
  resolveBeihaiBearColor,
} from '../accessories';

export interface MenuHeadphones {
  enabled: boolean;
  model: string;
  color: string;
}

export type HeadphoneAction = { headphoneModel: string } | { headphoneColor: string };

function groupLabel(text: string): HTMLDivElement {
  const label = document.createElement('div');
  label.className = 'menu-group-label';
  label.setAttribute('role', 'presentation');
  label.textContent = text;
  return label;
}

function radioButton(label: string, checked: boolean): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('role', 'menuitemradio');
  btn.setAttribute('aria-checked', String(checked));
  btn.textContent = label;
  return btn;
}

function colorButton(label: string, swatch: string | undefined, checked: boolean): HTMLButtonElement {
  const btn = radioButton('', checked);
  if (swatch) {
    const dot = document.createElement('span');
    dot.className = 'menu-swatch';
    dot.style.background = swatch;
    dot.setAttribute('aria-hidden', 'true');
    btn.append(dot);
  }
  btn.append(document.createTextNode(label));
  return btn;
}

/** 键盘选中后菜单会重绘：记下焦点项目的标识，重绘后把焦点还回去。 */
function headphoneFocusSelector(headphonesOptions: HTMLElement, active: Element | null): string | null {
  if (!(active instanceof HTMLButtonElement) || !headphonesOptions.contains(active)) return null;
  if (active.dataset.hpModel) return `[data-hp-model="${active.dataset.hpModel}"]`;
  if (active.dataset.hpColor) return `[data-hp-color="${active.dataset.hpColor}"]`;
  return null;
}

export function renderHeadphonesMenu(
  headphonesOptions: HTMLElement,
  state: { character: string; headphones?: MenuHeadphones },
  applyMenuAction: (action: HeadphoneAction) => Promise<void>,
): void {
  const hp = state.headphones ?? { enabled: false, model: BUILTIN_AIRPODS_MAX_ID, color: '' };
  const character = state.character === '布布' ? '布布' : '一二';
  const refocus = headphoneFocusSelector(headphonesOptions, document.activeElement);
  headphonesOptions.replaceChildren();

  // 「戴耳机」开关在选项上面；关着时选项整块隐藏。勾选就是当前戴的型号 / 配色。
  headphonesOptions.append(groupLabel('型号'));
  for (const model of HEADPHONE_MODELS) {
    const btn = radioButton(model.label, hp.model === model.id);
    btn.dataset.hpModel = model.id;
    btn.addEventListener('click', () => {
      if (hp.enabled && hp.model === model.id) return;
      void applyMenuAction({ headphoneModel: model.id });
    });
    headphonesOptions.append(btn);
  }

  const colors: readonly { id: string; label: string; swatch?: string }[] = hp.model === BEIHAI_BEAR_MODEL_ID
    ? BEIHAI_BEAR_COLORS
    : hp.model === EARPODS_MODEL_ID
      ? []
      : AIRPODS_MAX_COLORS;
  headphonesOptions.append(groupLabel('颜色'));
  if (colors.length > 0) {
    // 配色横排（3 个/行）；没戴时也展开，选配色即戴上。面板高度不随佩戴开关 / 型号变化。
    const colorOptions = document.createElement('div');
    colorOptions.className = 'menu-color-options';
    colorOptions.setAttribute('role', 'group');
    colorOptions.setAttribute('aria-label', '颜色');
    const activeColor = hp.model === BEIHAI_BEAR_MODEL_ID
      ? (BEIHAI_BEAR_COLORS.some((c) => c.id === hp.color) ? hp.color : resolveBeihaiBearColor(character, hp.color))
      : resolveAirPodsMaxColor(character, hp.color);
    for (const color of colors) {
      const btn = colorButton(color.label, color.swatch, color.id === activeColor);
      btn.dataset.hpColor = color.id;
      btn.addEventListener('click', () => {
        if (hp.enabled && color.id === activeColor) return;
        void applyMenuAction({ headphoneColor: color.id });
      });
      colorOptions.append(btn);
    }
    headphonesOptions.append(colorOptions);
  } else {
    // BearPods 没有配色：留同样高的占位，切型号时面板高度不变。
    const note = document.createElement('div');
    note.className = 'menu-color-empty';
    note.setAttribute('aria-hidden', 'true');
    note.textContent = '这个型号没有配色';
    headphonesOptions.append(note);
  }

  if (refocus && !headphonesOptions.closest('[hidden]')) {
    const target = headphonesOptions.querySelector<HTMLButtonElement>(refocus);
    (target ?? headphonesOptions.querySelector<HTMLButtonElement>('button:not(:disabled)'))?.focus({ preventScroll: true });
  }
}
