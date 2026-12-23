// 镜像型虚拟用户：以另一个身份进房间，把某个人发的帧原样再发一遍。
// 用来测「真实用户的消息」—— 中继只认帧，不认人，同一个动作从第二个身份
// 发出来，对方窗口必须照样演，才算传输层没问题。
//
// 身份和连接走 peerCard 的公共骨架，这里只加「转发订阅」那一段。

import { escapeHtml, sharecode, socketUrl } from './shared.js';
import { createPeer, mirrorPanel, mirrorSourcePanel } from './peerCard.js';

export function createMirrorBot({ list, room, bots, seq, onCreate, onCount, refreshGlobal }) {
  const peer = createPeer({
    kind: 'mirror',
    list,
    room,
    extraHtml: mirrorPanel(),
    preHtml: mirrorSourcePanel(),
    prefix: '镜像',
    seq,
    extraClass: 'mirror',
    // 角色锁死：镜像要完整跟随转发源，包括换角色的交接动画。
    // 自己能选的话，源切角色时镜像不会跟着切。
    lockCharacter: true,
  });
  const { id } = peer;
  // 没选人不能加入 —— 不知道跟谁，加了也是个空壳。
  peer.q('.join').disabled = true;
  peer.q('.bot-avatar').textContent = '镜';
  onCreate?.(peer);
  onCount?.();
  bots.set(id, peer);

  const q = peer.q;
  const bot = { source: '', room: '' };
  /** 源 id → 身份（角色 / 配列 / 昵称 / 帽子），从 /status 的成员表拿，选源时对齐用。 */
  const characters = new Map();
  let watch = null;
  let forwarded = 0;

  peer.onToggle = (on) => {
    refreshGlobal();
    onCount?.();
    if (!on) {
      watch?.close();
      watch = null;
    }
  };
  peer.onConnected = () => {
    bot.room = peer.room;
    void refreshSources();
    // 断线时 onToggle(false) 会关掉 watch，重新加入必须重建。
    // watch 单独断线时主 socket 还活着，不会被清；重试耗尽后它停在 CLOSED 上，
    // 所以不能只判 `!watch`。
    if (bot.source && (!watch || watch.readyState > 1)) {
      watchRetry = 0;
      watch = openWatch();
    }
  };
  // 加入前就得看到人列表：先选人再加入。
  void refreshSources();
  peer.onReconnect = () => {
    watch?.close();
    watch = null;
  };
  peer.onRemove = () => {
    // watch 由 onToggle(false) 清 —— dispose 会先 disconnect 再走到这里。
    bots.delete(id);
    onCount?.();
    refreshGlobal();
  };

  async function refreshSources() {
    try {
      const res = await fetch('/status?sharecode=' + encodeURIComponent(sharecode()), { cache: 'no-store' });
      const data = await res.json();
      const found = (data.detail || []).find((item) => item.room === room);
      if (!found) return;
      for (const m of found.members || []) {
        characters.set(m.id, {
          character: m.character,
          keyboardLayout: m.keyboardLayout,
          nickname: m.nickname,
          hat: typeof m.hat === 'string' ? m.hat : '',
          headphones: m.headphones && typeof m.headphones === 'object'
            ? {
              on: m.headphones.on === true,
              color: typeof m.headphones.color === 'string' ? m.headphones.color : '',
              model: typeof m.headphones.model === 'string' ? m.headphones.model : '',
            }
            : null,
          music: m.music === true,
        });
      }
      const options = ['<option value="">（选一个人）</option>']
        .concat((found.members || [])
          .filter((m) => m.id && m.id !== id)
          .map((m) => '<option value="' + escapeHtml(m.id) + '">' + escapeHtml(m.nickname || m.id) + '</option>'));
      q('.source').innerHTML = options.join('');
      if (bot.source) q('.source').value = bot.source;
    } catch { /* 拉不到人就先空着 */ }
  }

  /** 打开镜像订阅。转发全靠它，断线要能自己接回来。 */
  let watchRetry = 0;
  const openWatch = () => {
    const socket = new WebSocket(socketUrl());
    socket.onopen = () => {
      watchRetry = 0;
      socket.send(JSON.stringify({ t: 'watch', frames: true }));
    };
    socket.onclose = () => {
      // 源被换掉或镜像退房时会主动 close()，那种情况不重连。
      if (socket !== watch) return;
      watchRetry += 1;
      if (watchRetry > 20) return;
      setTimeout(() => { if (socket === watch) watch = openWatch(); }, Math.min(1000 * watchRetry, 8000));
    };
    socket.onerror = () => socket.close();
    // 处理器挂在 openWatch 里，重建出来的 watch 也要能收帧。
    socket.onmessage = (event) => {
      let frame;
      try { frame = JSON.parse(event.data); } catch { return; }
      if (frame.id !== bot.source) return;
      const { id: _ignored, t, ...rest } = frame;
      if (t === 'hello' || t === 'watch') return;
      // state 帧顺手把身份对齐：角色和配列都跟源走，对方窗口按源的配列画键盘。
      if (t === 'state') {
        // 帽子也是身份的一部分：不记下来的话，镜像重连/重发 state 时会把帽子丢掉。
        peer.setIdentity({
          character: rest.character,
          keyboardLayout: rest.keyboardLayout,
          ...(typeof rest.hat === 'string' ? { hat: rest.hat } : {}),
          ...(rest.headphones && typeof rest.headphones === 'object' ? { headphones: rest.headphones } : {}),
          ...(typeof rest.music === 'boolean' ? { music: rest.music } : {}),
        });
      }
      peer.send({ t, ...rest });
      forwarded += 1;
      q('.fwd-count').textContent = forwarded;
    };
    return socket;
  };

  q('.source').addEventListener('change', () => {
    bot.source = q('.source').value;
    peer.q('.join').disabled = !bot.source;
    watch?.close();
    watch = null;
    if (!bot.source) return;
    // 选源后立刻把身份对齐一次，别等源下一次发 state。
    const who = characters.get(bot.source);
    if (who) {
      peer.setIdentity({
        source: who.nickname || bot.source,
        character: who.character,
        keyboardLayout: who.keyboardLayout,
        hat: who.hat || '',
        ...(who.headphones ? { headphones: who.headphones } : {}),
        music: who.music === true,
      });
      if (peer.connected()) peer.sendState();
    }
    // 单开一条镜像订阅：只收原始帧，不进房间、不算在线成员。
    watch = openWatch();
  });
  return peer;
}
