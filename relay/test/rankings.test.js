'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const WebSocket = require('ws');
const { attach } = require('../src/hub');
const { createRankings } = require('../src/rankings');
const { fakeSocket, connect, freshRoom } = require('./socket');
const { startRelay } = require('./start-relay');

const now = () => Date.parse('2026-12-23T23:59:59+08:00');
const totals = require('./contract.json').inputStats.stats;
const user = { id: 'a', nickname: '小一' };

test('同一 ID 重连和迟到的快照不叠加，四项独立排序，同分并列', () => {
  const { record, board } = createRankings({ file: null, now });
  assert(record(user, totals));
  assert(!record(user, totals));
  assert(record({ ...user, nickname: '改名' }, { ...totals, keys: 1, clicks: 2400 }));
  assert(record({ id: 'b' }, { ...totals, scrolls: 0 }));
  assert(record({ id: 'c' }, { ...totals, keys: 2, scrolls: 2000, mousePx: 3000000 }));
  assert.deepEqual(board().rows.map(row => [row.id, row.keys, row.rank]),
    [['a', 12345, 1], ['b', 12345, 1], ['c', 2, 3]]);
  assert.equal(board('clicks').rows[0].nickname, '改名');
  assert.equal(board('clicks').rows[0].clicks, 2400);
  assert.deepEqual(board('scrolls').rows.map(row => row.id), ['c', 'a']);
  assert.equal(board('mousePx').rows[0].id, 'c');
});

test('只收有效设备和临近日期的非负有限汇总，空记录和虚拟成员不入榜', () => {
  const { record, board } = createRankings({ file: null, now });
  for (const id of ['', undefined, ' ', 'bot-1', 'mirror-1']) assert(!record({ id }, totals));
  for (const bad of [{ keys: -1 }, { clicks: 1.5 }, { scrolls: '3' }, { mousePx: Infinity },
    { date: '2026-02-30' }, { date: '2026-12-21' }, { date: '2026-12-25' },
    { keys: 0, clicks: 0, scrolls: 0, mousePx: 0 }]) assert(!record(user, { ...totals, ...bad }));
  assert(!record(user, null));
  assert(!record(user, { date: totals.date, keys: 10 }));
  assert.deepEqual(board().rows, []);
  assert.equal(board('id'), null);
  assert.equal(board('keys', '2026-12-16'), null);
  assert(record(user, { ...totals, date: '2026-12-24' }));
  assert(record(user, { ...totals, date: '2026-12-22' }));
  assert.deepEqual(board().dates, ['2026-12-24', '2026-12-23', '2026-12-22']);
});

test('按客户端日期分日，重启后保留汇总并清理过期数据，文件不含明细或 IP', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yb-rankings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'rankings.json');
  let time = now();
  const open = () => createRankings({ file, now: () => time });
  const rankings = open();
  rankings.record({ ...user, ip: '127.0.0.1' }, { ...totals, perKey: { A: 10 }, keysByHour: [5] });
  time += 2000;
  assert.deepEqual(rankings.board().rows, []);
  rankings.record(user, { ...totals, date: '2026-12-24', keys: 9 });
  rankings.flush();
  const load = () => JSON.parse(fs.readFileSync(file, 'utf8')).days;
  assert.deepEqual(load()[totals.date], [{ ...user, keys: totals.keys, clicks: totals.clicks,
    scrolls: totals.scrolls, mousePx: totals.mousePx }]);
  const restored = open();
  assert.equal(restored.board().rows[0].keys, 9);
  assert.equal(restored.board('keys', totals.date).rows[0].keys, totals.keys);
  time += 6 * 86400000;
  assert.deepEqual(restored.board().dates, ['2026-12-30', '2026-12-24']);
  restored.flush();
  assert.deepEqual(Object.keys(load()), ['2026-12-24']);
});

test('房间协作帧不计分，日榜只用握手身份，不广播、不进镜像或快照', t => {
  const { record, board } = createRankings({ file: null, now });
  const room = freshRoom();
  const sender = fakeSocket(), peer = connect(), mirror = fakeSocket();
  t.after(() => { sender.close(); peer.close(); });
  let changes = 0;
  attach(sender, { onChange() { changes++; }, onInputStats: record, frameWatchers: new Set([mirror]) });
  sender.emit({ t: 'hello', room, ...user });
  peer.emit({ t: 'hello', room, id: 'peer' });
  sender.emit({ t: 'op', op: '按键 A' });
  assert.equal(board().rows.length, 0);
  assert.equal(peer.frames().at(-1).t, 'peerOp');
  assert.equal(mirror.frames().at(-1).t, 'op');
  const before = changes;
  sender.emit({ t: 'inputStats', id: 'peer', stats: { ...totals, id: 'peer' } });
  assert.equal(board().rows[0].id, 'a');
  assert.equal(changes, before);
  assert.deepEqual(peer.frames(), []);
  assert.deepEqual(mirror.frames(), []);
});

test('真实中继接收未进房的快照，退出前落盘，重启后仅管理员可以查询', { timeout: 15000 }, async t => {
  const token = 'only-for-test';
  const { base, restart } = await startRelay(t, token);
  const headers = { 'x-relay-admin': token };
  const get = (at, query = '') => fetch(at + '/rankings' + query, { headers });
  const { date } = await (await get(base)).json();
  const ws = new WebSocket(base.replace('http:', 'ws:'));
  t.after(() => ws.terminate());
  await once(ws, 'open', { signal: AbortSignal.timeout(5000) });
  ws.send(JSON.stringify({ t: 'hello', room: '', ...user }));
  ws.send(JSON.stringify({ t: 'inputStats', stats: { ...totals, date } }));
  const closed = once(ws, 'close');
  ws.close();
  await closed;
  assert.equal((await fetch(base + '/rankings')).status, 401);
  assert.equal((await get(base, '?metric=ip')).status, 400);
  assert.equal((await get(base, '?date=bad')).status, 400);
  assert.equal((await fetch(base + '/rankings', { headers, method: 'POST' })).status, 405);
  const result = await get(base, '?metric=mousePx&date=' + date);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  const board = await result.json();
  assert.deepEqual(board.rows, [{ ...user, keys: totals.keys, clicks: totals.clicks, scrolls: totals.scrolls,
    mousePx: totals.mousePx, note: '', rank: 1 }]);
  const next = await restart();
  assert.deepEqual((await (await get(next, '?date=' + date)).json()).rows, board.rows);
});
