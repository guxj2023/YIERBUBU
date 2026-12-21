/**
 * 小键盘 → 87 键主键区的别名映射（给 '87' 配列的 aliases 用）。
 *
 * 87 没有数字键盘：对端用小键盘时，至少能在主键区亮一个对应的位置，
 * 而不是什么都不显示。
 */
export const numpadAliases87: Readonly<Record<string, string>> = {
  Numpad0: 'Digit0',
  Numpad1: 'Digit1',
  Numpad2: 'Digit2',
  Numpad3: 'Digit3',
  Numpad4: 'Digit4',
  Numpad5: 'Digit5',
  Numpad6: 'Digit6',
  Numpad7: 'Digit7',
  Numpad8: 'Digit8',
  Numpad9: 'Digit9',
  NumpadDecimal: 'Period',
  NumpadAdd: 'Equal',
  NumpadSubtract: 'Minus',
  NumpadMultiply: 'Digit8',
  NumpadDivide: 'Slash',
};
