interface SliderControl {
  kind: 'scale' | 'opacity';
  slider: HTMLInputElement;
  number: HTMLInputElement;
}

function renderSliderControl(control: SliderControl, value: number): void {
  const min = Number(control.slider.min);
  const max = Number(control.slider.max);
  const clamped = Math.min(max, Math.max(min, Math.round(value)));
  control.slider.value = String(clamped);
  control.number.value = String(clamped);
  control.slider.style.setProperty('--fill', `${((clamped - min) / (max - min)) * 100}%`);
}

export type SliderAction = { scale: number } | { opacity: number };
type SliderValues = Partial<Record<SliderControl['kind'], number>>;

export function createMenuSliders(
  currentState: () => SliderValues | null,
  applyMenuAction: (action: SliderAction) => Promise<void>,
) {
  // 范围由 pet-menu.html 的 min/max 提供，与原生窗口的限制保持一致。
  const sliderControls = (['scale', 'opacity'] as const).map(kind => ({
    kind,
    slider: document.querySelector<HTMLInputElement>(`#${kind}-slider`)!,
    number: document.querySelector<HTMLInputElement>(`#${kind}-number`)!,
  }));

  const pendingSliderChanges: SliderValues = {};
  let sliderApplyRunning = false;

  /** 拖动只保留最后一个待发值，中间值合并掉，避免对主窗连续 resize。 */
  function queueSliderChange(kind: SliderControl['kind'], value: number): void {
    const state = currentState();
    if (state) state[kind] = value;
    pendingSliderChanges[kind] = value;
    if (sliderApplyRunning) return;
    sliderApplyRunning = true;
    void (async () => {
      while (pendingSliderChanges.scale !== undefined || pendingSliderChanges.opacity !== undefined) {
        const scale = pendingSliderChanges.scale;
        if (scale !== undefined) {
          delete pendingSliderChanges.scale;
          await applyMenuAction({ scale });
        }
        const opacity = pendingSliderChanges.opacity;
        if (opacity !== undefined) {
          delete pendingSliderChanges.opacity;
          await applyMenuAction({ opacity });
        }
      }
      sliderApplyRunning = false;
    })();
  }

  function commitSlider(control: SliderControl, value: number): void {
    renderSliderControl(control, value);
    queueSliderChange(control.kind, Number(control.slider.value));
  }

  for (const control of sliderControls) {
    const { slider, number } = control;
    slider.addEventListener('input', () => {
      commitSlider(control, Number(slider.value));
    });
    number.addEventListener('input', () => {
      if (!/^\d+$/.test(number.value)) return;
      const value = Number(number.value);
      if (value < Number(slider.min) || value > Number(slider.max)) return;
      commitSlider(control, value);
    });
    number.addEventListener('change', () => {
      const parsed = number.value.trim() === '' ? Number.NaN : Number(number.value);
      const min = Number(slider.min);
      const max = Number(slider.max);
      const previous = Number(slider.value);
      const clamped = Number.isFinite(parsed)
        ? Math.min(max, Math.max(min, Math.round(parsed)))
        : previous;
      renderSliderControl(control, clamped);
      if (clamped !== previous) queueSliderChange(control.kind, clamped);
    });
  }

  return function renderSliders(state: SliderValues) {
    for (const control of sliderControls) {
      const value = state[control.kind];
      if (typeof value === 'number') renderSliderControl(control, value);
    }
  };
}
