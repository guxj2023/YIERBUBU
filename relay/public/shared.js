// 状态页和测试台共用的常量。
// 待机动作的中文名不在这里 —— 服务端随快照一起下发（idleText），两边各存一份迟早漂移。

export const CHARACTERS = ['一二', '布布'];
export const LAYOUTS = ['87', '98', '104', '108'];
// 和桌宠 hat.ts 的白名单对齐；id 是协议里传的帽子字符串。
export const HATS = [
  ['none', '不戴'], ['huangdi', '皇上帽'], ['mian', '帝王帽'], ['beanie', '毛线帽'],
  ['crown', '皇冠'], ['graduation', '学士帽'], ['santa', '圣诞帽'],
  ['wizard', '魔法帽'], ['magician', '魔术帽'],
];
// 和桌宠 accessories.ts 对齐；id 是协议里传的耳机型号与配色。
export const HEADPHONE_MODELS = [
  ['airpodsMax', 'BearPods Max'],
  ['earPods', 'BearPods'],
  ['beihaiBear', '北海巨熊'],
];
// AirPods Max 配色。
export const HEADPHONE_COLORS = [
  ['silver', '银白色'], ['midnight', '午夜黑'], ['starlight', '星光色'],
  ['blue', '蓝色'], ['purple', '紫色'], ['orange', '橙色'],
];
// 北海巨熊配色（BearPods 没有配色）。
export const BEIHAI_BEAR_COLORS = [
  ['bear-black', '黑色'], ['bear-pink', '粉色'],
  ['bear-cat-black', '萌猫版黑色'], ['bear-cat-pink', '萌猫版粉色'],
];
export const HEADPHONE_COLORS_BY_MODEL = {
  airpodsMax: HEADPHONE_COLORS,
  earPods: [],
  beihaiBear: BEIHAI_BEAR_COLORS,
};
export function headphoneModelLabel(id) {
  const hit = HEADPHONE_MODELS.find(([key]) => key === id);
  return hit ? hit[1] : '';
}

// 各配列在画面上真正画出来的键（code 顺序就是遍历顺序）。
// 和 YIERBUBU 的 keyboard.ts 对齐；遍历按键时只发这张表里的键。
const MAIN_BLOCK = [
  'Escape', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
  'Backquote', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6',
  'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus', 'Equal', 'Backspace',
  'Tab', 'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP',
  'BracketLeft', 'BracketRight', 'Backslash',
  'CapsLock', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL',
  'Semicolon', 'Quote', 'Enter',
  'ShiftLeft', 'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM',
  'Comma', 'Period', 'Slash', 'ShiftRight',
  'ControlLeft', 'MetaLeft', 'AltLeft', 'Space', 'AltRight', 'MetaRight', 'ControlRight',
];
const NAV_KEYS = [
  'PrintScreen', 'ScrollLock', 'Pause',
  'Insert', 'Home', 'PageUp', 'Delete', 'End', 'PageDown',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
];
const NUMPAD_KEYS = [
  'NumLock', 'NumpadDivide', 'NumpadMultiply', 'NumpadSubtract',
  'Numpad7', 'Numpad8', 'Numpad9', 'NumpadAdd',
  'Numpad4', 'Numpad5', 'Numpad6',
  'Numpad1', 'Numpad2', 'Numpad3', 'NumpadEnter',
  'Numpad0', 'NumpadDecimal',
];
const MEDIA_KEYS = ['AudioVolumeMute', 'AudioVolumeDown', 'AudioVolumeUp', 'LaunchApp2'];

export const LAYOUT_KEYS = {
  '87': [...MAIN_BLOCK, ...NAV_KEYS.slice(9)],
  '98': [...MAIN_BLOCK, ...NAV_KEYS, ...NUMPAD_KEYS],
  '104': [...MAIN_BLOCK, ...NAV_KEYS, ...NUMPAD_KEYS],
  '108': [...MAIN_BLOCK, ...NAV_KEYS, ...NUMPAD_KEYS, ...MEDIA_KEYS],
};

// 部分 WebView 在确认候选词时已经结束组字，只有键码 229 仍标识这次按键属于输入法。
export function trackComposition(root) {
  let composing = false;
  root.addEventListener('compositionstart', () => { composing = true; });
  root.addEventListener('compositionend', () => { composing = false; });
  root.addEventListener('focusout', () => { composing = false; });
  return event => composing || event?.isComposing || event?.keyCode === 229;
}

export function human(ms) {
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + ' 秒';
  if (s < 3600) return Math.floor(s / 60) + ' 分钟';
  return Math.floor(s / 3600) + ' 小时';
}

export function clock(ms) {
  const d = new Date(ms);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0');
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

export function socketUrl(path = '/') {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return scheme + '//' + location.host + path + '?sharecode=' + encodeURIComponent(sharecode());
}

let cachedSharecode;
export function sharecode() {
  if (cachedSharecode === undefined) {
    cachedSharecode = new URLSearchParams(location.search).get('sharecode') || '';
  }
  return cachedSharecode;
}

// 仅兼容旧的令牌部署。密码模式由服务端签发 HttpOnly 会话，脚本不读写会话。
const ADMIN_KEY = 'relay_admin';
let adminCheckedUrl = false;

function saveAdminToken(token) {
  const clean = String(token || '').trim();
  if (!clean) return;
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = ADMIN_KEY + '=' + encodeURIComponent(clean) + '; path=/; max-age=31536000; SameSite=Lax' + secure;
}

/** 地址栏带 ?admin= 时写入 Cookie（只处理一次）。 */
export function initAdminToken() {
  if (adminCheckedUrl) return;
  adminCheckedUrl = true;
  const fromUrl = new URLSearchParams(location.search).get('admin') || '';
  if (fromUrl) saveAdminToken(fromUrl);
}
