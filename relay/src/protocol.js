'use strict';

/**
 * 陪伴模式的线上协议。桌面端 net.rs 按这份格式收发，改字段前两边一起改。
 *
 * 方向  类型          字段
 * c→s   hello         {room, id, nickname, character, keyboardLayout, hat?, selection?, headphones?, version?, preferences?}
 * c→s   state         {character, keyboardLayout, hat?, selection?, headphones?, music?, preferences?}
 * c→s   op            {op}                      协作事件，广播 + 记进状态页
 *                                                （op / anim / touch / state 四类都会落事件流水）
 * c→s   inputStats    {stats:{date,keys,clicks,scrolls,mousePx}} 设备本地当日累计，仅供中继日榜
 * c→s   actionCatalog {actions:[{kind, label, character?, ms 或 holdMs}]} 只供工作台
 * c→s   anim          {kind, on, ms?}
 * c→s   animOff       {}                        测试入口用：结束当前动作
 * c→s   touch         {target, kind, x, y, on, to?}
 * c→s   watch         {}                        状态页订阅快照，不进房间
 * s→c   peer          {id, nickname, character, keyboardLayout, hat?, selection?, headphones?, music?}
 * s→c   peerState     {id, character, keyboardLayout, hat?, selection?, headphones?, music?}
 * s→c   peerOp        {id, op}
 * s→c   peerAnim      {id, kind, on}
 * s→c   peerTouch     {id, target, kind, x, y, on, to}
 * s→c   peerBye       {id}
 * s→c   snapshot      {data}                    给 watch 的
 *
 * 房间 state 只暂存在内存里，给后加入的一方补一次画面。inputStats 单独持久化，不广播。
 */

/** 各字段的长度上限。中继不解释内容，只防单个客户端把内存撑爆。 */
const LIMITS = {
  room: 32,
  id: 64,
  nickname: 32,
  character: 8,
  keyboardLayout: 3,
  kind: 16,
  op: 40,
  hat: 16,
  headphonesColor: 16,
  headphonesModel: 16,
  version: 16,
  // 内置动作名很短，但外部角色包的动作 id 直接作为 anim kind 透传，最长 64 字节。
  animKind: 64,
  actions: 64,
  packId: 64,
  memberId: 64,
};

/**
 * 外部角色包的动作 id：和桌面端 validator.rs 的 is_valid_ident 对齐。
 * 首字符字母数字，其余可含 `_`/`-`，最长 64 字节。只放行这种安全标识符，
 * 避免任意字符串被当成动作名广播出去。
 */
const ACTION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function isActionId(kind) {
  return typeof kind === 'string' && ACTION_ID.test(kind);
}

// 进出场是连接事件，不属于可点播的客户端动作。
const LIFECYCLE = new Map([['entrance', '刚进场'], ['exit', '下班离场']]);

/** 角色选择（支持外部角色包）：{packId, memberId}。缺省/非法返回 null。 */
function parseSelection(value) {
  if (!value || typeof value !== 'object') return null;
  if (typeof value.packId !== 'string' || typeof value.memberId !== 'string') return null;
  const packId = value.packId.slice(0, LIMITS.packId).trim();
  const memberId = value.memberId.slice(0, LIMITS.memberId).trim();
  if (!packId || !memberId) return null;
  return { packId, memberId };
}

/** 耳机状态：{on, color, model}。缺省/非法返回 null（旧客户端不带这个字段）。
 *  model 是耳机型号（airpodsMax / earPods / beihaiBear），旧客户端不带时为空字符串，
 *  接收端按默认的 BearPods Max 处理。中继只截长度，不解释型号和色号。 */
function parseHeadphones(value) {
  if (!value || typeof value !== 'object') return null;
  if (typeof value.on !== 'boolean') return null;
  const color = typeof value.color === 'string'
    ? value.color.slice(0, LIMITS.headphonesColor).trim()
    : '';
  const model = typeof value.model === 'string'
    ? value.model.slice(0, LIMITS.headphonesModel).trim()
    : '';
  return { on: value.on, color, model };
}

function clip(value, fallback, max) {
  return String(value ?? fallback).slice(0, max);
}

/**
 * 客户端偏好设置快照：只保留已知字段并做类型/范围裁剪，避免任意 JSON 撑爆快照。
 * 返回 null 表示旧客户端没带这个字段。
 */
function parsePreferences(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  const number = (raw, min, max) => (
    Number.isFinite(raw) ? Math.max(min, Math.min(max, Math.round(raw))) : null
  );
  if (typeof value.character === 'string') out.character = clip(value.character, '', LIMITS.character);
  const scale = number(value.scale, 1, 1000);
  if (scale !== null) out.scale = scale;
  const opacity = number(value.opacity, 0, 100);
  if (opacity !== null) out.opacity = opacity;
  for (const key of ['alwaysOnTop', 'keyProjection', 'powerSaving', 'headphones', 'devicesFacePet']) {
    if (typeof value[key] === 'boolean') out[key] = value[key];
  }
  if (typeof value.keyboardLayout === 'string') {
    out.keyboardLayout = clip(value.keyboardLayout, '', LIMITS.keyboardLayout);
  }
  if (typeof value.updateMode === 'string') out.updateMode = clip(value.updateMode, '', 16);
  if (typeof value.hat === 'string') out.hat = clip(value.hat, '', LIMITS.hat);
  if (value.restReminder && typeof value.restReminder === 'object' && !Array.isArray(value.restReminder)) {
    const reminder = {};
    if (typeof value.restReminder.enabled === 'boolean') reminder.enabled = value.restReminder.enabled;
    const minutes = number(value.restReminder.minutes, 0, 1440);
    if (minutes !== null) reminder.minutes = minutes;
    if (typeof value.restReminder.condition === 'string') {
      reminder.condition = clip(value.restReminder.condition, '', 16);
    }
    if (Object.keys(reminder).length) out.restReminder = reminder;
  }
  if (value.accessories && typeof value.accessories === 'object' && !Array.isArray(value.accessories)) {
    const accessories = {};
    let count = 0;
    for (const [rawKey, item] of Object.entries(value.accessories)) {
      if (count >= 16 || !item || typeof item !== 'object') continue;
      const entry = { enabled: item.enabled === true };
      if (typeof item.model === 'string' && item.model) entry.model = clip(item.model, '', LIMITS.headphonesModel);
      if (typeof item.variant === 'string' && item.variant) entry.variant = clip(item.variant, '', 16);
      accessories[clip(rawKey, '', 48)] = entry;
      count += 1;
    }
    if (count) out.accessories = accessories;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * 解析客户端的 hello。返回 null 表示不合法，调用方直接断开。
 * hello 必须是连接后的第一帧。`room` 为空表示只在线、不进房间。
 */
function parseHello(frame) {
  if (!frame || frame.t !== 'hello') return null;
  // 只截长度不 trim 的话，'   ' 也能建出一个名字全是空格的房间 —— 工作台上看得到、
  // 但桌宠那边（客户端会 trim）永远连不进去。
  // 空房间码是合法的：app 只要开着就连上来，房间只决定要不要协同。
  const room = (typeof frame.room === 'string' ? frame.room.slice(0, LIMITS.room) : '').trim();
  return {
    room,
    id: clip(frame.id, '', LIMITS.id),
    nickname: clip(frame.nickname, '对方', LIMITS.nickname),
    character: clip(frame.character, '一二', LIMITS.character),
    keyboardLayout: clip(frame.keyboardLayout, '87', LIMITS.keyboardLayout),
    hat: typeof frame.hat === 'string' ? clip(frame.hat, '', LIMITS.hat) : '',
    selection: parseSelection(frame.selection),
    headphones: parseHeadphones(frame.headphones),
    version: typeof frame.version === 'string' ? frame.version.slice(0, LIMITS.version).trim() : '',
    preferences: parsePreferences(frame.preferences),
  };
}

/**
 * 把客户端的 state 帧整理成成员字段 + 一份转发帧：
 *   character / keyboardLayout / hat / selection / headphones —— 要写回成员记录的值
 *   forward —— 转给同房间其他人的 peerState 帧（JSON 文本）
 * character 缺省沿用原值；keyboardLayout 只有带了才更新；
 * hat / selection / headphones / music 不带沿用原值、带了就透传。
 */
function applyState(frame, member) {
  const character = clip(frame.character, member.character, LIMITS.character);
  const keyboardLayout = frame.keyboardLayout
    ? clip(frame.keyboardLayout, member.keyboardLayout, LIMITS.keyboardLayout)
    : member.keyboardLayout;
  const hasHat = typeof frame.hat === 'string';
  const hat = hasHat ? clip(frame.hat, '', LIMITS.hat) : (member.hat || '');
  const parsedSelection = parseSelection(frame.selection);
  const selection = parsedSelection ?? member.selection ?? null;
  const parsedHeadphones = parseHeadphones(frame.headphones);
  const headphones = parsedHeadphones ?? member.headphones ?? null;
  // 听歌状态（戴着耳机正在放音乐）：不带沿用原值，带了就透传。
  const hasMusic = typeof frame.music === 'boolean';
  const music = hasMusic ? frame.music : member.music === true;
  // 偏好设置只留在中继工作台展示，不转发给同房间的其他客户端。
  const preferences = parsePreferences(frame.preferences) ?? member.preferences ?? null;
  const out = { t: 'peerState', id: member.id, character, keyboardLayout };
  // 帽子和「当前正在演的动作」也要透传：漏掉的话，中途进房间的人永远看到对方是醒着的。
  if (hasHat) out.hat = hat;
  if (parsedSelection) out.selection = selection;
  if (parsedHeadphones) out.headphones = headphones;
  if (hasMusic) out.music = music;
  // 长待机状态。显式原样透传 null —— 收端靠它区分「不待机」和「旧版本没这个字段」。
  if (frame.idle === null) out.idle = null;
  else if (frame.idle && typeof frame.idle === 'object' && Number.isFinite(frame.idle.elapsedMs)) {
    out.idle = { elapsedMs: Math.max(0, Math.min(86400000, frame.idle.elapsedMs)) };
  }
  if (isActionId(frame.anim?.kind)) {
    out.anim = {
      kind: frame.anim.kind,
      on: frame.anim.on === true,
      ms: Number.isFinite(frame.anim.ms) ? Math.max(0, Math.min(60000, frame.anim.ms)) : null,
    };
    // 已经演了多久：对端用它把姿态进度对齐（睡觉的头越垂越低）。
    // 上限给一天，够覆盖「睡了很久才有人进来」。
    if (Number.isFinite(frame.anim.elapsed)) {
      out.anim.elapsed = Math.max(0, Math.min(86400000, frame.anim.elapsed));
    }
  }
  return { character, keyboardLayout, hat, selection, headphones, music, preferences, anim: out.anim, forward: JSON.stringify(out) };
}

/** touch 的坐标限制在 ±200，超出或非数字一律记 0。 */
function clampCoordinate(value) {
  return Number.isFinite(value) ? Math.max(-200, Math.min(200, value)) : 0;
}

// 只收展示所需字段。进出场由连接控制。
function parseActionCatalog(actions) {
  const result = new Map();
  if (!Array.isArray(actions)) return result;
  for (const item of actions.slice(0, LIMITS.actions)) {
    if (!isActionId(item?.kind) || LIFECYCLE.has(item.kind)) continue;
    const label = typeof item.label === 'string' ? item.label.trim().replace(/^正在/, '').slice(0, 32) : '';
    // ms 是播放截止时间，holdMs 只供测试员安排显式结束。两者必须且只能提供一个。
    if (!label || Object.hasOwn(item, 'ms') === Object.hasOwn(item, 'holdMs')) continue;
    const field = Object.hasOwn(item, 'ms') ? 'ms' : 'holdMs';
    const duration = item[field];
    if (!Number.isInteger(duration) || duration < 100 || duration > 60000) continue;
    const action = { kind: item.kind, label, [field]: duration };
    if (typeof item.character === 'string' && item.character.trim()) {
      action.character = item.character.trim().slice(0, LIMITS.character);
    }
    result.set(item.kind, action);
  }
  return result;
}

module.exports = {
  parseActionCatalog,
  LIFECYCLE, LIMITS, applyState, clampCoordinate, clip, isActionId, parseHeadphones, parseHello, parsePreferences, parseSelection,
};
