// 真实成员的卡片。房间是容器，这张卡片只是它的一格。
// 虚拟用户走 peerCard.js —— 那张是带输入框和按钮的控制卡，两者都放进房间的同一个格子。

import { clock, escapeHtml, headphoneModelLabel, human } from './shared.js';

/** 事件类别在流水里的标签。 */
const KIND_TEXT = { op: '键鼠', anim: '动作', touch: '手势', state: '状态' };

function headHtml(m, data) {
  const who = m.character === '布布' ? '布' : '一';
  const avatarClass = m.character === '布布' ? 'bot-avatar bubu' : 'bot-avatar';
  // 配列号是客户端上报的（服务端只截长度不白名单），进 DOM 前转义。
  const layout = m.keyboardLayout ? escapeHtml(m.keyboardLayout) + '键 · ' : '';
  const hpModel = m.headphones?.on ? headphoneModelLabel(m.headphones.model) : '';
  const hp = m.headphones && m.headphones.on
    ? '戴耳机' + (hpModel ? ' · ' + hpModel : '') + ' · '
    : '';
  const music = m.music ? '正在听歌 · ' : '';
  const ip = m.ip
    ? '<span class="ip">' + escapeHtml(m.region ? m.region + ' ' + m.ip : m.ip) + '</span>'
    : '';
  // 始终渲染 .member-now：有动作写动作名，没有就空着。头部高度必须恒定，
  // 否则冻结流水时这一行出现/消失会把下面的滚动区顶上去，看着像自己跳了一下。
  // 内置动作查 idleText 中文名；外部角色包动作 id 没有中文名，回退成「动作 xxx」。
  const idle = m.idle ? escapeHtml((data.idleText || {})[m.idle.kind] || ('动作 ' + m.idle.kind)) : '';
  const version = m.version ? '<span class="member-version" title="客户端版本">v' + escapeHtml(m.version) + '</span>' : '';
  const note = noteOf(m, data);
  const noteBadge = note
    ? '<span class="member-note" data-note-id="' + escapeHtml(m.id) + '" title="备注：' + escapeHtml(note) + '">' + escapeHtml(note) + '</span>'
    : '';
  // 备注按钮始终在：点开弹窗编辑，保存后由 tester.js 统一写回中继。
  const noteButton = m.id
    ? '<button type="button" class="member-note-btn" data-note-id="' + escapeHtml(m.id) + '" title="给 ' + escapeHtml(m.id) + ' 写备注">' + (note ? '改备注' : '备注') + '</button>'
    : '';
  return '<span class="' + avatarClass + '">' + who + '</span>' +
    '<div class="member-name"><span class="status-dot"></span>' +
    '<span class="member-nick" title="' + escapeHtml(m.id || '') + '">' + escapeHtml(m.nickname) + '</span>' +
    noteBadge + version + noteButton + '</div>' +
    '<div class="member-meta">' + layout + hp + music + human(m.connectedMs) + ip + '</div>' +
    '<div class="member-now">' + idle + '</div>';
}

/** 管理员给这个 id 写的备注；没有或旧快照不带 notes 时返回空串。 */
export function noteOf(m, data) {
  const note = data?.notes && typeof data.notes === 'object' ? data.notes[m?.id]?.note : '';
  return typeof note === 'string' ? note : '';
}

/** 卡片签名：成员字段 + 备注不在 member 里（随快照的 notes 表下发），要并进来，否则改完备注头部不重画。 */
export function memberSignature(m, data) {
  return JSON.stringify(m) + '\n' + noteOf(m, data);
}

const HAT_LABELS = {
  none: '不戴', huangdi: '皇上帽', mian: '帝王帽', beanie: '毛线帽', crown: '皇冠',
  graduation: '学士帽', santa: '圣诞帽', wizard: '魔法帽', magician: '魔术帽',
};
const ACCESSORY_LABELS = { 'builtin:hat': '帽子', 'builtin:airpodsMax': '耳机', 'builtin:beihaiBear': '北海巨熊' };

/** 客户端偏好设置（可展开）。旧客户端没上报时返回空串。 */
function prefsHtml(m) {
  const p = m.preferences;
  if (!p || typeof p !== 'object') return '';
  const rows = [];
  const add = (label, value) => {
    if (value === undefined || value === null || value === '') return;
    rows.push('<div><span>' + escapeHtml(label) + '</span><b>' + escapeHtml(String(value)) + '</b></div>');
  };
  const onOff = (value) => (value ? '开' : '关');
  if (p.scale !== undefined) add('尺寸', p.scale + '%');
  if (p.opacity !== undefined) add('透明度', p.opacity + '%');
  if (typeof p.alwaysOnTop === 'boolean') add('置顶', p.alwaysOnTop ? '是' : '否');
  if (typeof p.keyProjection === 'boolean') add('按键投影', onOff(p.keyProjection));
  if (typeof p.powerSaving === 'boolean') add('省电模式', onOff(p.powerSaving));
  if (typeof p.devicesFacePet === 'boolean') add('键鼠朝向桌宠', onOff(p.devicesFacePet));
  if (p.keyboardLayout) add('键盘配列', p.keyboardLayout + ' 键');
  if (p.updateMode) add('更新模式', p.updateMode === 'auto' ? '自动' : '手动');
  if (p.restReminder && typeof p.restReminder === 'object') {
    const reminder = p.restReminder;
    add('休息提醒', reminder.enabled
      ? (reminder.minutes ?? 30) + ' 分钟 · ' + (reminder.condition === 'interval' ? '固定间隔' : '摸鱼后重新计时')
      : '关闭');
  }
  if (p.hat) add('帽子', HAT_LABELS[p.hat] || p.hat);
  if (typeof p.headphones === 'boolean') add('耳机偏好', onOff(p.headphones));
  if (p.accessories && typeof p.accessories === 'object') {
    const enabled = Object.entries(p.accessories)
      .filter(([, item]) => item && item.enabled)
      .map(([key, item]) => {
        const base = ACCESSORY_LABELS[key] || key.replace(/^builtin:/, '');
        return item.model ? base + ' · ' + item.model : base;
      });
    add('配饰', enabled.length ? enabled.join('、') : '无');
  }
  return rows.join('');
}

/**
 * 事件流水。**旧的在上面，新的追加在下面**，像终端 tail -f。
 *
 * 为什么不是新的在上：插在顶部会把已经读到的内容往下推一格，你正在看第 3 行，
 * 200ms 后它变成第 4 行，视线得追着跑。追加在底部则完全不动已读内容 ——
 * 这也是「拖动滚动条时不该被打断」的根本解法，不需要冻结之类的补救。
 *
 * 中继的数组顺序就是「旧 → 新」（noteEvent 往末尾 push，满了 shift 删最旧），
 * 直接正序渲染，不排序 —— 同一毫秒内的事件按 at 排会乱。
 *
 * 鼠标移动是高频事件（20 条/秒），把流水刷成一片。折叠成一条汇总，
 * 只在最近一次移动里显示；真正想看轨迹就去虚拟用户的操作按钮那边。
 * 不截断：中继最多留 40 条，卡片用固定高度 + 滚动，历史都在，高度也不变。
 */
function opsHtml(m) {
  const all = m.events || [];
  const isMove = (e) => e.kind === 'op' && e.text.startsWith('移动鼠标');
  // 只合并**相邻**的同类事件：中间插过一次点击，前后两段移动就该是两条。
  // 跨时间折叠会把不同时刻的事并到最新那条上，读起来像"这些移动都发生在这一秒"。
  const rows = [];
  for (const item of all) {
    const prev = rows[rows.length - 1];
    const sameText = prev && prev.kind === item.kind && prev.text === item.text;
    const sameMove = prev && isMove(prev) && isMove(item);
    if (sameText || sameMove) {
      prev.count = (prev.count || 1) + (item.count || 1);
      // 正序遍历：prev 是更旧的一条，位移和时刻要跟着换成更新的这次。
      prev.text = item.text;
      prev.at = item.at;
      continue;
    }
    rows.push({ ...item });
  }
  return rows.length
    ? rows.map((e) => '<div><span class="at">' + clock(e.at) + '</span>' +
        '<span class="ev-kind ev-' + escapeHtml(e.kind) + '">' + (KIND_TEXT[e.kind] || e.kind) + '</span>' +
        escapeHtml(e.text) +
        (e.count > 1 ? ' <span class="count">×' + e.count + '</span>' : '') + '</div>').join('')
    : '<div class="empty">还没有事件</div>';
}

/** 整张卡。只在建卡时用一次。 */
export function renderMember(m, data) {
  const prefs = prefsHtml(m);
  return '<div class="member">' +
    '<div class="member-head">' + headHtml(m, data) + '</div>' +
    '<details class="member-prefs"' + (prefs ? '' : ' hidden') + '>' +
    '<summary>偏好设置</summary><div class="member-prefs-body">' + prefs + '</div></details>' +
    '<div class="member-ops">' + opsHtml(m) + '</div>' +
    '</div>';
}

/** 卡片插进 DOM 之后调一次：打开就看到最新那条。 */
export function stickToEnd(card) {
  const ops = card.querySelector('.member-ops');
  if (ops) ops.scrollTop = ops.scrollHeight;
}

/** 是否贴着底部（留 2px 容差，小数高度取整会差一点）。 */
function atBottom(ops) {
  return ops.scrollTop + ops.clientHeight >= ops.scrollHeight - 2;
}


/**
 * 原地更新一张已经建好的卡。
 *
 * 不能整张 innerHTML 重画：`.member-ops` 会被换成新节点，用户正拖着的滚动条
 * 当场销毁、scrollTop 归零 —— 表现就是「滚一下就被弹回顶部」。
 *
 * 拆两层：头部随便换；流水只换 `.member-ops` 的子节点，元素本身不动，
 * 滚动条也就一直在。新事件追加在底部，已读内容的位置不会变。
 *
 * 跟随规则：更新前贴着底部就跟到底（看最新），滚在中间就不动（读历史）。
 *
 * `data` 只为 idleText（动作中文名随中继走，不在前端写死）。
 */
export function updateMember(card, m, data) {
  const head = card.querySelector('.member-head');
  const ops = card.querySelector('.member-ops');
  if (!head || !ops) {
    // 结构对不上（旧缓存页 / 手改过的 DOM），退回整张重画。
    card.innerHTML = renderMember(m, data);
    stickToEnd(card);
    return;
  }

  const signature = memberSignature(m, data);
  if (card.dataset.signature === signature) return;
  card.dataset.signature = signature;
  head.innerHTML = headHtml(m, data);
  // 偏好设置是 <details>，只换内容不换元素，展开状态不会每帧被收起。
  const prefs = card.querySelector('.member-prefs');
  if (prefs) {
    const html = prefsHtml(m);
    const body = prefs.querySelector('.member-prefs-body');
    if (body) body.innerHTML = html;
    prefs.hidden = !html;
  }

  // 必须在换内容**之前**判断：换完 scrollHeight 就变了，贴底状态会失真。
  const stick = atBottom(ops);
  ops.innerHTML = opsHtml(m);
  if (stick) ops.scrollTop = ops.scrollHeight;
}

