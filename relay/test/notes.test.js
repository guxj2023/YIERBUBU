'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startRelay } = require('./start-relay');
const { createNoteStore, MAX_NOTE } = require('../src/notes');
const { snapshot } = require('../src/rooms');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'yierbubu-notes-'));
}

test('备注按 id 持久化：写入后重新加载仍在，清空即删除', () => {
  const dir = tempDir();
  const file = path.join(dir, 'nested', 'notes.json');
  try {
    const store = createNoteStore({ file, warn() {} });
    assert.deepEqual(store.all(), {});
    const saved = store.set('user-1', '  同事的 MacBook  ');
    assert.equal(saved.ok, true);
    assert.equal(saved.changed, true);
    assert.equal(saved.note, '同事的 MacBook');
    assert.equal(store.all()['user-1'].note, '同事的 MacBook');
    assert.equal(store.all()['user-1'].updatedAt > 0, true);

    // 同一内容重复保存：不重写、不算变化
    const again = store.set('user-1', '同事的 MacBook');
    assert.equal(again.changed, false);

    // 重新加载同一份文件
    const reloaded = createNoteStore({ file, warn() {} });
    assert.equal(reloaded.all()['user-1'].note, '同事的 MacBook');

    // 空备注 = 删除
    const cleared = reloaded.set('user-1', '   ');
    assert.equal(cleared.ok, true);
    assert.equal(cleared.changed, true);
    assert.deepEqual(reloaded.all(), {});
    assert.deepEqual(createNoteStore({ file, warn() {} }).all(), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('备注校验：缺 id、超长、写入失败不改内存', () => {
  const dir = tempDir();
  const file = path.join(dir, 'notes.json');
  try {
    const store = createNoteStore({ file, warn() {} });
    assert.equal(store.set('   ', 'x').ok, false);
    assert.equal(store.set('ok-id', 'x'.repeat(MAX_NOTE + 1)).ok, false);

    // 把数据文件的位置先占成一个普通文件，mkdir/rename 失败 → 拒绝并回滚
    const blocked = path.join(dir, 'blocked');
    fs.writeFileSync(blocked, 'not a directory');
    const failing = createNoteStore({ file: path.join(blocked, 'notes.json'), warn() {} });
    const result = failing.set('id-1', '备注');
    assert.equal(result.ok, false);
    assert.match(result.error, /保存备注失败/);
    assert.deepEqual(failing.all(), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('快照带上备注表', () => {
  const data = snapshot(Date.now(), 'test', { abc: { note: '同事的 Mac', updatedAt: 1 } });
  assert.equal(data.notes.abc.note, '同事的 Mac');
  assert.deepEqual(snapshot(Date.now(), 'test').notes, {});
});

test('HTTP：/notes 需要管理员令牌，写读落盘、重启后仍在', async (t) => {
  const token = 'test-admin-token';
  const { base, restart } = await startRelay(t, token);
  const auth = { headers: { 'x-relay-admin': token } };

  assert.equal((await fetch(base + '/notes')).status, 401);

  const setRes = await fetch(base + '/notes?id=id-a&note=' + encodeURIComponent('同事的 Mac'), auth);
  const setBody = await setRes.json();
  assert.equal(setRes.status, 200);
  assert.equal(setBody.ok, true);
  assert.equal(setBody.notes['id-a'].note, '同事的 Mac');

  // POST JSON 也能写
  const postRes = await fetch(base + '/notes', {
    method: 'POST',
    headers: { 'x-relay-admin': token, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'id-b', note: '朋友的 Windows' }),
  });
  assert.equal(postRes.status, 200);

  const status = await (await fetch(base + '/status', auth)).json();
  assert.equal(status.notes['id-a'].note, '同事的 Mac');
  assert.equal(status.notes['id-b'].note, '朋友的 Windows');

  // 重启后从同一临时目录恢复
  const restarted = await restart();
  const list = await (await fetch(restarted + '/notes', auth)).json();
  assert.equal(list.notes['id-a'].note, '同事的 Mac');
  assert.equal(list.notes['id-b'].note, '朋友的 Windows');

  // 空备注删除
  const clearRes = await fetch(restarted + '/notes?id=id-a&note=', auth);
  const cleared = await clearRes.json();
  assert.equal(cleared.notes['id-a'], undefined);
  assert.equal(cleared.notes['id-b'].note, '朋友的 Windows');
});
