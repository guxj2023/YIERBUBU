// 房间、大厅和其他工作台的虚拟用户共用只读成员卡。

import { clock, escapeHtml, headphoneModelLabel, human } from './shared.js';

/** 事件类别在流水里的标签。 */
const KIND_TEXT = { op: '键鼠', anim: '动作', touch: '手势', state: '状态' };

function metaHtml(m) {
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
  return layout + hp + music + human(m.connectedMs) + ip;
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

// 成员在场期间保留按钮和流水容器。按下与松开鼠标之间替换按钮会丢失 click。
function createMemberCard(container, id) {
  const el = document.getElementById('tpl-member').content.firstElementChild.cloneNode(true);
  const q = selector => el.querySelector(selector);
  const nick = q('.member-nick');
  const badge = q('.member-note');
  const edit = q('.member-note-btn');
  const version = q('.member-version');
  const meta = q('.member-meta');
  const now = q('.member-now');
  const prefs = q('.member-prefs');
  const ops = q('.member-ops');
  nick.title = id;
  edit.hidden = !id;
  if (id) {
    badge.dataset.noteId = edit.dataset.noteId = id;
    edit.title = '给 ' + id + ' 写备注';
  }
  container.appendChild(el);

  let lastMeta, lastPreferences, lastEvents;
  function update(m, data) {
    if (nick.textContent !== m.nickname) nick.textContent = m.nickname;
    const note = id && data.notes?.[id]?.note || '';
    if (badge.textContent !== note) {
      badge.textContent = note;
      badge.title = '备注：' + note;
      badge.hidden = !note;
      edit.textContent = note ? '改备注' : '备注';
    }
    const label = m.version ? 'v' + m.version : '';
    if (version.textContent !== label) {
      version.textContent = label;
      version.hidden = !label;
    }
    const html = metaHtml(m);
    if (lastMeta !== html) {
      meta.innerHTML = html;
      lastMeta = html;
    }
    const idle = m.idle ? data.idleText?.[m.idle.kind] || ('动作 ' + m.idle.kind) : '';
    if (now.textContent !== idle) now.textContent = idle;

    const preferences = JSON.stringify(m.preferences);
    if (preferences !== lastPreferences) {
      const content = prefsHtml(m);
      q('.member-prefs-body').innerHTML = content;
      prefs.hidden = !content;
      lastPreferences = preferences;
    }

    const events = JSON.stringify(m.events || []);
    if (events === lastEvents) return;
    // 首次展示或原本贴底才跟到最新，保留用户阅读历史的位置。
    const stick = !lastEvents || ops.scrollTop + ops.clientHeight >= ops.scrollHeight - 2;
    ops.innerHTML = opsHtml(m);
    if (stick) ops.scrollTop = ops.scrollHeight;
    lastEvents = events;
  }
  return { el, update };
}

export function syncMemberCards(cards, container, members, data) {
  const seen = new Set();
  for (const [index, member] of members.entries()) {
    // 旧客户端可能没有 id。用数字作临时键，和真实的字符串 id 分开。
    const key = member.id || index;
    seen.add(key);
    let card = cards.get(key);
    if (!card) {
      card = createMemberCard(container, member.id);
      cards.set(key, card);
    }
    card.update(member, data);
  }
  for (const [key, card] of cards) {
    if (seen.has(key)) continue;
    card.el.remove();
    cards.delete(key);
  }
}
