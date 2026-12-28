// 虚拟用户的公共骨架：一个身份卡片 + 一条到中继的连接。
// 普通测试员和镜像用户共用这一套 —— 它们的差别只在「加入之后挂什么」：
// 测试员挂四组按钮，镜像挂一条转发订阅。身份、连接、退出这些不该写两遍。

import {
  CHARACTERS, HATS, HEADPHONE_COLORS_BY_MODEL, HEADPHONE_MODELS, LAYOUTS, headphoneModelLabel, socketUrl,
} from './shared.js';

// 中继只允许同一 id 在线一次。不同工作台都从序号 1 开始，需要区分页签。
const pageId = crypto.getRandomValues(new Uint32Array(2)).join('-');

/**
 * 建一个虚拟用户。
 *   kind          bot 或 mirror，保留中继识别虚拟用户的前缀
 *   list          卡片挂到哪个容器
 *   room          加入哪个房间（不猜默认值）
 *   extraHtml     加入后展开的区域（按钮组 / 镜像面板）
 *   prefix        昵称默认前缀
 *   seq           编号，用来起默认昵称
 *   extraClass    卡片附加的 class
 *   lockCharacter 角色 / 配列跟转发源走（镜像），不渲染两个下拉
 *   preHtml       加入前就显示的区域（镜像的「转发谁」）
 */
export function createPeer({ kind, list, room, extraHtml, prefix, seq, extraClass = '', lockCharacter = false, preHtml = '' }) {
  const id = kind + '-' + pageId + '-' + seq;
  const el = document.createElement('div');
  el.className = ('bot ' + extraClass).trim();
  el.innerHTML =
    '<div class="bot-top">' +
      '<span class="bot-avatar">一</span>' +
      '<span class="bot-status">未加入</span>' +
      '<button class="remove" title="删除这个虚拟用户" aria-label="删除这个虚拟用户"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>' +
    '</div>' +
    '<div class="bot-fields">' +
      '<input class="nick" value="' + prefix + seq + '" placeholder="昵称" aria-label="昵称">' +
      (lockCharacter
        // 镜像：身份（角色 + 配列）跟转发源走，两个下拉都锁死 → 干脆不渲染，
        // 换成一行只读的跟随状态。锁死的控件留着既不能改、也看不出「跟谁」。
        ? '<span class="follow-id" title="角色、键盘配列、帽子、耳机和听歌状态跟随转发源">跟随 <b class="follow-who">—</b> · <b class="follow-char">—</b> · <b class="follow-layout">—</b> · 耳机 <b class="follow-hp">—</b></span>'
        : '<select class="char" aria-label="角色">' + CHARACTERS.map((c) => '<option>' + c + '</option>').join('') + '</select>' +
      '<select class="layout" aria-label="键盘配列">' + LAYOUTS.map((l) => '<option value="' + l + '">' + l + '键</option>').join('') + '</select>' +
      '<select class="hat" aria-label="帽子">' + HATS.map(([id, label]) => '<option value="' + id + '">' + label + '</option>').join('') + '</select>' +
      '<select class="headphones" aria-label="耳机"><option value="off">不戴耳机</option><option value="on">戴上耳机</option></select>' +
      '<select class="hp-model" aria-label="耳机型号">' +
        HEADPHONE_MODELS.map(([id, label]) => '<option value="' + id + '">' + label + '</option>').join('') + '</select>' +
      '<select class="hp-color" aria-label="耳机配色"><option value="">默认配色</option></select>' +
      '<select class="music" aria-label="听歌状态"><option value="off">没有在听歌</option><option value="on">戴着耳机听歌中</option></select>') +
    '</div>' +
    preHtml +
    '<button class="join primary wide">加入房间</button>' +
    '<div class="bot-tests" hidden>' + extraHtml + '</div>';
  list.appendChild(el);

  const q = (sel) => el.querySelector(sel);
  // 镜像没有这两个下拉，身份（角色 + 配列 + 是谁）由 mirror.js 通过 setIdentity 维护。
  // 加入前身份是空的，跟随条显示「—」；选了源才填。
  const identity = {
    source: '', character: '', keyboardLayout: '', hat: '',
    headphones: { on: false, color: '', model: 'airpodsMax' },
    music: false,
  };
  const syncAvatar = () => {
    if (lockCharacter) {
      el.querySelector('.bot-avatar').textContent = identity.character ? identity.character.slice(0, 1) : '镜';
      const who = el.querySelector('.follow-who');
      const chr = el.querySelector('.follow-char');
      const lay = el.querySelector('.follow-layout');
      const hp = el.querySelector('.follow-hp');
      if (who) who.textContent = identity.source || '—';
      if (chr) chr.textContent = identity.character || '—';
      if (lay) lay.textContent = identity.keyboardLayout ? identity.keyboardLayout + '键' : '—';
      if (hp) {
        const model = headphoneModelLabel(identity.headphones.model);
        hp.textContent = identity.headphones.on ? '戴上' + (model ? ' · ' + model : '') : '不戴';
      }
      return;
    }
    const who = q('.char').value;
    q('.bot-avatar').textContent = who === '布布' ? '布' : '一';
    q('.bot-avatar').classList.toggle('bubu', who === '布布');
  };
  syncAvatar();

  const peer = { id, el, socket: null, room: '' };
  let leaving = false;
  const connected = () => peer.socket?.readyState === 1;
  const send = (frame) => {
    if (connected()) peer.socket.send(JSON.stringify(frame));
  };
  const headphoneColors = (model) => HEADPHONE_COLORS_BY_MODEL[model] || [];
  const validHeadphoneColor = (model, color) =>
    headphoneColors(model).some(([id]) => id === color) ? color : '';
  /** 按型号重建配色下拉：BearPods 没有配色，隐藏它。 */
  const paintHeadphoneColors = (model, selected = '') => {
    const select = q('.hp-color');
    if (!select) return;
    const colors = headphoneColors(model);
    select.hidden = colors.length === 0;
    select.innerHTML = '<option value="">默认配色</option>' +
      colors.map(([id, label]) => '<option value="' + id + '">' + label + '</option>').join('');
    select.value = validHeadphoneColor(model, selected);
  };
  if (!lockCharacter) paintHeadphoneColors(q('.hp-model').value || 'airpodsMax');
  const headphonesState = () => {
    if (lockCharacter) {
      return {
        on: identity.headphones.on,
        color: identity.headphones.color || '',
        model: identity.headphones.model || 'airpodsMax',
      };
    }
    const model = q('.hp-model').value || 'airpodsMax';
    return {
      on: q('.headphones').value === 'on',
      color: validHeadphoneColor(model, q('.hp-color').value || ''),
      model,
    };
  };
  const sendState = (overrideHeadphones) => {
    const hp = overrideHeadphones || headphonesState();
    if (lockCharacter) {
      const state = {
        t: 'state',
        character: identity.character,
        keyboardLayout: identity.keyboardLayout,
        hat: identity.hat || 'none',
        headphones: hp,
        music: identity.music,
      };
      return send(state);
    }
    send({
      t: 'state',
      character: q('.char').value,
      keyboardLayout: q('.layout').value,
      hat: q('.hat').value,
      headphones: hp,
      music: q('.music').value === 'on',
    });
  };

  /** 两态：未加入只显示身份字段和「加入房间」；加入后展开 extraHtml。 */
  const paint = (on) => {
    el.classList.toggle('live', on);
    q('.bot-status').textContent = on ? '在线' : '未加入';
    q('.join').hidden = on;
    q('.bot-tests').hidden = !on;
    q('.nick').disabled = on;
    if (peer.onToggle) peer.onToggle(on);
  };

  const connect = () => {
    const socket = new WebSocket(socketUrl());
    peer.socket = socket;
    socket.onopen = () => {
      // 房间由建它的那个房间区块传进来，中继和卡片都不再猜默认值。
      peer.room = room;
      send({
        t: 'hello',
        room: peer.room,
        id,
        nickname: q('.nick').value.trim() || (prefix + seq),
        character: lockCharacter ? identity.character : q('.char').value,
        keyboardLayout: lockCharacter ? identity.keyboardLayout : q('.layout').value,
        hat: lockCharacter ? identity.hat || 'none' : q('.hat').value,
        headphones: headphonesState(),
      });
      sendState();
      // 和真实客户端一样：加入时演入场动画。
      send({ t: 'anim', kind: 'entrance', on: true });
      paint(true);
      peer.onConnected?.();
    };
    socket.onclose = () => {
      if (peer.socket !== socket) return;
      peer.socket = null;
      leaving = false;
      paint(false);
      peer.onDisconnected?.();
    };
    socket.onerror = () => socket.close();
  };

  const disconnect = () => {
    const socket = peer.socket;
    peer.socket = null;
    leaving = false;
    socket?.close();
    paint(false);
  };

  /** 换房间：值没变就不动，否则会把正在发的帧掐掉。 */
  const reconnect = (room) => {
    if (room === peer.room) return;
    peer.onReconnect?.();
    const previous = peer.socket;
    peer.socket = null;
    if (previous) {
      previous.onclose = null;
      previous.close();
    }
    paint(false);
    connect();
  };

  q('.join').addEventListener('click', connect);
  q('.leave')?.addEventListener('click', () => {
    // 和真实客户端一样：戴着耳机先摘耳机（1.55s），再演退场（2.7s），最后断开。
    if (!connected()) {
      disconnect();
      return;
    }
    if (leaving) return;
    leaving = true;
    const hp = headphonesState();
    // BearPods 戴摘更慢（3.33s），和桌面端 HeadphoneController 的时长保持一致。
    const takeOff = hp.on ? (hp.model === 'earPods' ? EARPODS_TAKE_OFF_MS : HEADPHONE_TAKE_OFF_MS) : 0;
    if (hp.on) sendState({ on: false, color: hp.color, model: hp.model });
    setTimeout(() => {
      send({ t: 'anim', kind: 'exit', on: true });
      setTimeout(() => { leaving = false; disconnect(); }, EXIT_ANIM_MS);
    }, takeOff);
  });
  /**
   * 彻底移除一张卡片：先撤 DOM，再断连接，最后通知调用方。
   * 顺序是刻意的 —— onRemove 里通常要重算房间计数，得让它看到移除后的状态。
   * list 现在是「房间的虚拟用户容器」，空了什么都不用塞，.room-block-bots:empty
   * 会用 CSS 显示提示；塞 tpl-empty 会把「还没有房间」错放进房间里。
   */
  const dispose = () => {
    el.remove();
    disconnect();
    peer.onRemove?.();
  };
  q('.remove').addEventListener('click', dispose);
  q('.char')?.addEventListener('change', () => {
    syncAvatar();
    if (connected()) sendState();
  });
  q('.layout')?.addEventListener('change', () => {
    if (connected()) sendState();
  });
  q('.hat')?.addEventListener('change', () => {
    if (connected()) sendState();
  });
  q('.headphones')?.addEventListener('change', () => {
    if (connected()) sendState();
  });
  q('.hp-model')?.addEventListener('change', () => {
    paintHeadphoneColors(q('.hp-model').value);
    if (connected()) sendState();
  });
  q('.hp-color')?.addEventListener('change', () => {
    if (connected()) sendState();
  });
  q('.music')?.addEventListener('change', () => {
    if (connected()) sendState();
  });

  /** 镜像用：源的身份变了（角色 / 配列 / 帽子 / 耳机 / 是谁），更新只读条和 hello 要带的值。 */
  const setIdentity = (next) => {
    if (next.source) identity.source = next.source;
    if (next.character) identity.character = next.character;
    if (next.keyboardLayout) identity.keyboardLayout = next.keyboardLayout;
    if (next.hat !== undefined) identity.hat = next.hat || '';
    if (typeof next.music === 'boolean') identity.music = next.music;
    if (next.headphones && typeof next.headphones === 'object') {
      identity.headphones = {
        on: next.headphones.on === true,
        color: typeof next.headphones.color === 'string' ? next.headphones.color : '',
        model: typeof next.headphones.model === 'string' && next.headphones.model
          ? next.headphones.model
          : 'airpodsMax',
      };
    }
    syncAvatar();
  };
  // 回调（onToggle 等）是调用方事后挂上来的，必须和内部看到的是同一个对象 ——
  // 不能展开成副本，否则内部调 peer.onConnected 时永远是 undefined。
  Object.assign(peer, { q, connected, send, sendState, paint, connect, disconnect, reconnect, syncAvatar, setIdentity, dispose });
  return peer;
}

/** 测试员加入后的测试按钮。 */
export function testerPanels(keyOps, mouseOps, gestures, anims) {
  const button = (attr, value, label, cls = '') =>
    '<button ' + (cls ? 'class="' + cls + '" ' : '') + 'data-' + attr + '="' + value + '">' + label + '</button>';
  return (
    groupHtml('键盘', keyOps.map(([label, op]) => button('op', op, label, 'key')).join(''), 'keys') +
    groupHtml('鼠标', mouseOps.map(([label, op]) => button('op', op, label)).join(''), 'mouse') +
    groupHtml('手势', gestures.map(([label, kind, target]) =>
      '<button data-gesture="' + kind + '" data-gesture-target="' + target + '">' + label + '</button>').join(''), 'gestures') +
    groupHtml('动作', anims.map(([label, kind]) => button('anim', kind, label)).join(''), 'anims') +
    groupHtml('客户端动作', '', 'catalog') +
    '<button class="leave quiet wide">退出房间</button>'
  );
}

/** 镜像的「转发谁」：加入前就要选 —— 不选不知道跟谁，也就不该加入。 */
export function mirrorSourcePanel() {
  return (
    '<div class="bot-fields">' +
      '<label class="mirror-source">转发谁 <select class="source" aria-label="转发谁的消息"><option value="">（先选人）</option></select></label>' +
    '</div>'
  );
}

/** 镜像加入后的面板。 */
export function mirrorPanel() {
  return (
    '<div class="mirror-stat">已转发 <b class="fwd-count">0</b> 帧</div>' +
    '<button class="leave quiet wide">退出房间</button>'
  );
}

function groupHtml(title, buttons, kind) {
  return '<section class="bot-group" data-kind="' + kind + '">' +
    '<div class="bot-group-head"><h3>' + title + '</h3>' +
      '<button class="run-start quiet">开始</button>' +
      '<div class="run-controls" hidden>' +
        '<button class="run-pause quiet">暂停</button>' +
        '<button class="run-stop quiet">结束</button>' +
      '</div></div>' +
    '<div class="bot-pane">' + buttons + '</div>' +
    '<div class="run-progress" hidden><span class="run-label"></span><span class="run-count"></span></div>' +
    '</section>';
}

const EXIT_ANIM_MS = 2700;
/** 和桌面端 HeadphoneController 的摘耳机时长一致：戴着耳机退出前先摘再演退场。 */
const HEADPHONE_TAKE_OFF_MS = 1550;
/** BearPods（EarPods）逐侧摘下更慢，和 headphoneState.ts 的 EARPODS_TAKE_OFF_MS 对齐。 */
const EARPODS_TAKE_OFF_MS = 3333;

