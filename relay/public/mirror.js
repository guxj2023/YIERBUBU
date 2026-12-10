// 镜像型虚拟用户：以另一个身份进房间，把某个人发的帧原样再发一遍。
// 用来测「真实用户的消息」—— 中继只认帧，不认人，同一个动作从第二个身份
// 发出来，对方窗口必须照样演，才算传输层没问题。
//
// 身份和连接走 peerCard 的公共骨架，这里只加「转发订阅」那一段。

import { escapeHtml, sharecode, socketUrl } from './shared.js';
import { createPeer, mirrorPanel, mirrorSourcePanel } from './peerCard.js';

export function createMirrorBot({ list, bots, seq, onEmpty, refreshGlobal, roomInput }) {
  const id = 'mirror-' + seq;
  const peer = createPeer({
    id,
    list,
    extraHtml: mirrorPanel(),
    preHtml: mirrorSourcePanel(),
    prefix: '镜像',
    seq,
    extraClass: 'mirror',
    // 角色锁死：镜像要完整跟随转发源，包括换角色的交接动画。
    // 自己能选的话，源切角色时镜像不会跟着切。
    lockCharacter: true,
  });
  // 没选人不能加入 —— 不知道跟谁，加了也是个空壳。
  peer.q('.join').disabled = true;
  peer.q('.bot-avatar').textContent = '镜';
  bots.set(id, peer);

  const q = peer.q;
  const bot = { source: '', room: '' };
  /** 源 id → 角色，从 /status 的成员表拿，选源时对齐用。 */
  const characters = new Map();
  let watch = null;
  let forwarded = 0;

  peer.onToggle = (on) => {
    refreshGlobal();
    if (!on) {
      watch?.close();
      watch = null;
    }
  };
  peer.onConnected = () => {
    bot.room = peer.room;
    void refreshSources();
  };
  // 加入前就得看到人列表：先选人再加入。房间码跟着输入框走。
  void refreshSources();
  roomInput?.addEventListener('change', () => { bot.source = ''; void refreshSources(); });
  peer.onReconnect = () => {
    watch?.close();
    watch = null;
  };
  peer.onRemove = () => {
    watch?.close();
    bots.delete(id);
    onEmpty?.();
    refreshGlobal();
  };

  async function refreshSources() {
    try {
      const res = await fetch('/status?sharecode=' + encodeURIComponent(sharecode()), { cache: 'no-store' });
      const data = await res.json();
      // 加入前 bot.room 还是空的，房间码从输入框读
      const roomName = bot.room || (roomInput?.value.trim() || 'yierbubu');
      const room = (data.detail || []).find((item) => item.room === roomName);
      if (!room) return;
      for (const m of room?.members || []) {
        characters.set(m.id, { character: m.character, keyboardLayout: m.keyboardLayout, nickname: m.nickname });
      }
      const options = ['<option value="">（选一个人）</option>']
        .concat((room?.members || [])
          .filter((m) => m.id && m.id !== id)
          .map((m) => '<option value="' + escapeHtml(m.id) + '">' + escapeHtml(m.nickname || m.id) + '</option>'));
      q('.source').innerHTML = options.join('');
      if (bot.source) q('.source').value = bot.source;
    } catch { /* 拉不到人就先空着 */ }
  }

  q('.source').addEventListener('change', () => {
    bot.source = q('.source').value;
    peer.q('.join').disabled = !bot.source;
    watch?.close();
    watch = null;
    if (!bot.source) return;
    // 选源后立刻把身份对齐一次，别等源下一次发 state。
    const who = characters.get(bot.source);
    if (who) {
      peer.setIdentity({ source: who.nickname || bot.source, character: who.character, keyboardLayout: who.keyboardLayout });
      if (peer.connected()) peer.sendState();
    }
    // 单开一条镜像订阅：只收原始帧，不进房间、不算在线成员。
    watch = new WebSocket(socketUrl());
    watch.onopen = () => watch.send(JSON.stringify({ t: 'watch', frames: true }));
    watch.onmessage = (event) => {
      let frame;
      try { frame = JSON.parse(event.data); } catch { return; }
      if (frame.id !== bot.source) return;
      const { id: _ignored, t, ...rest } = frame;
      if (t === 'hello' || t === 'watch') return;
      // state 帧顺手把身份对齐：角色和配列都跟源走，对方窗口按源的配列画键盘。
      if (t === 'state') {
        peer.setIdentity({ character: rest.character, keyboardLayout: rest.keyboardLayout });
      }
      peer.send({ t, ...rest });
      forwarded += 1;
      q('.fwd-count').textContent = forwarded;
    };
  });
}
