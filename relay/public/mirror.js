// 镜像型虚拟用户：以另一个身份进房间，把某个人发的帧原样再发一遍。
// 用来测「真实用户的消息」—— 中继只认帧，不认人，同一个动作从第二个身份
// 发出来，对方窗口必须照样演，才算传输层没问题。
import { CHARACTERS, LAYOUTS, escapeHtml, sharecode, socketUrl } from './shared.js';

export function createMirrorBot(context) {
  const { list, roomInput, bots, seq, onEmpty, refreshGlobal } = context;
  const id = 'mirror-' + seq;
  const el = document.createElement('div');
  el.className = 'bot mirror';
  el.innerHTML =
    '<div class="bot-top">' +
      '<span class="bot-avatar">镜</span>' +
      '<span class="bot-status">未加入</span>' +
      '<button class="remove" title="删除这个虚拟用户">删除</button>' +
    '</div>' +
    '<div class="bot-fields">' +
      '<input class="nick" value="镜像' + seq + '" placeholder="昵称" aria-label="昵称">' +
      '<select class="char" aria-label="角色">' + CHARACTERS.map((c) => '<option>' + c + '</option>').join('') + '</select>' +
      '<select class="layout" aria-label="键盘配列">' + LAYOUTS.map((l) => '<option value="' + l + '">' + l + '键</option>').join('') + '</select>' +
    '</div>' +
    '<div class="bot-fields">' +
      '<label class="mirror-source">转发谁的 <select class="source" aria-label="转发谁的消息"><option value="">（加入后选人）</option></select></label>' +
    '</div>' +
    '<button class="join primary wide">加入房间</button>' +
    '<div class="bot-tests" hidden>' +
      '<div class="mirror-stat">已转发 <b class="fwd-count">0</b> 帧</div>' +
      '<button class="leave quiet wide">退出房间</button>' +
    '</div>';
  list.querySelector('.empty')?.remove();
  list.appendChild(el);

  const bot = { socket: null, el, mirror: true, source: '' };
  bots.set(id, bot);
  const q = (sel) => el.querySelector(sel);
  const send = (frame) => {
    if (bot.socket?.readyState === 1) bot.socket.send(JSON.stringify(frame));
  };
  const sendState = () => send({ t: 'state', character: q('.char').value, keyboardLayout: q('.layout').value });

  const setEnabled = (on) => {
    q('.join').disabled = on;
    q('.leave').disabled = !on;
    q('.bot-tests').hidden = !on;
    q('.nick').disabled = on;
    q('.char').disabled = on;
    q('.layout').disabled = on;
  };
  setEnabled(false);

  q('.remove').addEventListener('click', () => {
    bot.socket?.close();
    bots.delete(id);
    el.remove();
    if (!bots.size) onEmpty();
    refreshGlobal();
  });
  q('.leave').addEventListener('click', () => {
    bot.socket?.close();
    bot.socket = null;
    setEnabled(false);
    q('.bot-status').textContent = '已退出';
  });

  q('.join').addEventListener('click', () => {
    const socket = new WebSocket(socketUrl());
    bot.socket = socket;
    socket.onopen = () => {
      bot.room = roomInput.value.trim() || 'yierbubu';
      send({
        t: 'hello',
        room: bot.room,
        id,
        nickname: q('.nick').value.trim() || ('镜像' + seq),
        character: q('.char').value,
        keyboardLayout: q('.layout').value,
      });
      sendState();
      setEnabled(true);
      q('.bot-status').textContent = '已加入';
      void refreshSources();
    };
    socket.onclose = () => {
      setEnabled(false);
      q('.bot-status').textContent = '已断开';
    };
    socket.onerror = () => socket.close();
  });

  async function refreshSources() {
    try {
      const res = await fetch('/status?sharecode=' + encodeURIComponent(sharecode()), { cache: 'no-store' });
      const data = await res.json();
      const room = (data.detail || []).find((item) => item.room === bot.room);
      const options = ['<option value="">（选一个人）</option>']
        .concat((room?.members || [])
          .filter((m) => m.id && m.id !== id)
          .map((m) => '<option value="' + escapeHtml(m.id) + '">' + escapeHtml(m.nickname || m.id) + '</option>'));
      q('.source').innerHTML = options.join('');
      if (bot.source) q('.source').value = bot.source;
    } catch { /* 拉不到人就先空着 */ }
  }

  let watch = null;
  let forwarded = 0;
  q('.source').addEventListener('change', () => {
    bot.source = q('.source').value;
    watch?.close();
    watch = null;
    if (!bot.source) return;
    // 单开一条镜像订阅：只收原始帧，不进房间、不算在线成员。
    watch = new WebSocket(socketUrl());
    watch.onopen = () => watch.send(JSON.stringify({ t: 'watch', frames: true }));
    watch.onmessage = (event) => {
      let frame;
      try { frame = JSON.parse(event.data); } catch { return; }
      if (frame.id !== bot.source) return;
      const { id: _ignored, t, ...rest } = frame;
      if (t === 'hello' || t === 'watch') return;
      send({ t, ...rest });
      forwarded += 1;
      q('.fwd-count').textContent = forwarded;
    };
  });

  q('.char').addEventListener('change', () => {
    if (bot.socket?.readyState === 1) sendState();
  });
  q('.layout').addEventListener('change', () => {
    if (bot.socket?.readyState === 1) sendState();
  });
}
