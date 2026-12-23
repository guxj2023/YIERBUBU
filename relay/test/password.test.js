'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomBytes } = require('node:crypto');
const WebSocket = require('ws');
const { startRelay } = require('./start-relay');
const { loadPassword, passwordError, savePassword } = require('../src/password');
const { createSessions } = require('../src/sessions');
const { bundle } = require('../scripts/bundle');
const { setup } = require('../scripts/password');

// 用恰好 6 个字符走完整的设置、打包、登录和重启流程。
const password = '测试' + randomBytes(2).toString('hex');
const basic = value => 'Basic ' + Buffer.from('admin:' + value).toString('base64');

test('密码长度按字符计数，接受 6 至 128 个字符，拒绝全空白', () => {
  assert.match(passwordError('字'.repeat(5)), /6 至 128/);
  assert.equal(passwordError('字'.repeat(6)), '');
  assert.equal(passwordError('字'.repeat(128)), '');
  assert.match(passwordError('字'.repeat(129)), /6 至 128/);
  assert.match(passwordError(' '.repeat(6)), /空白/);
});

test('密码设置在确认前检查长度，输入不一致可重试，取消不覆盖旧文件', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-setup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'admin-password.json');
  const prompts = [];
  const replies = ['short', password, password + 'x', password, password];
  await setup(async label => {
    assert(!fs.existsSync(file));
    assert(replies.length > 0);
    prompts.push(label);
    return replies.shift();
  }, file);
  assert.match(prompts[0], /6 至 128/);
  assert.match(prompts[1], /6 至 128.*\n尚未保存/);
  assert.match(prompts[2], /再次输入/);
  assert.match(prompts[3], /不一致，尚未保存.*\n.*6 至 128/);
  assert.equal(prompts.length, 5);
  assert(await loadPassword(file)(password));
  const original = fs.readFileSync(file);
  let first = true;
  await assert.rejects(setup(async () => {
    if (!first) throw new Error('取消');
    first = false;
    return password + 'new';
  }, file), /取消/);
  assert.deepEqual(fs.readFileSync(file), original);
});

test('本地设置密码，只打包加盐校验值和运行文件，错误配置不能启动', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-password-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'admin-password.json');
  assert.throws(() => bundle(file), /设置工作台密码/);
  await assert.rejects(savePassword('short', file), /6 至 128/);
  await savePassword(password, file);
  const first = fs.readFileSync(file, 'utf8');
  assert(!first.includes(password));
  await savePassword(password, file);
  assert.notEqual(fs.readFileSync(file, 'utf8'), first);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0);
  fs.writeFileSync(path.join(dir, 'notes.json'), '{}');
  fs.writeFileSync(path.join(dir, 'rankings.json'), '{}');
  const out = bundle(file);
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  assert.deepEqual(fs.readdirSync(path.join(out, 'data')), ['admin-password.json']);
  assert(!fs.existsSync(path.join(out, 'public', 'admin-password.json')));
  const verify = loadPassword(path.join(out, 'data', 'admin-password.json'));
  assert(await verify(password));
  assert(!await verify(JSON.parse(first).hash));
  assert.match(JSON.parse(fs.readFileSync(path.join(out, 'package.json'))).scripts.start, /--require-admin/);
  fs.writeFileSync(file, 'invalid');
  assert.throws(() => loadPassword(file), /无效/);
});

test('POST 登录检查来源、JSON 格式和大小，缺少凭据不会误报密码错误', async t => {
  const { base } = await startRelay(t, undefined, [], password);
  const url = base + '/admin/session';
  const post = (body, headers = {}) => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: base, ...headers }, body,
  });
  const missing = await fetch(url);
  assert.equal(missing.status, 401);
  assert.equal(await missing.text(), '');
  assert.equal((await post(JSON.stringify({ password }), { origin: 'https://other.invalid' })).status, 403);
  assert.equal((await post(JSON.stringify({ password }), { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post('invalid')).status, 400);
  assert.equal((await post('{}')).status, 400);
  assert.equal((await post(JSON.stringify({ password: '大'.repeat(1024) }))).status, 413);
  const wrong = await post(JSON.stringify({ password: 'wrong' }));
  assert.equal(wrong.status, 401);
  assert.deepEqual(await wrong.json(), { ok: false, code: 'password_mismatch' });
  assert.equal(wrong.headers.get('set-cookie'), null);
  assert.equal((await post(JSON.stringify({ password }))).status, 204);
});

test('密码登录后 HTTP 与 watch 共用会话，退出后立即撤销，重启后需要重新登录', async t => {
  const { base, restart } = await startRelay(t, undefined, ['--require-admin'], password);
  const get = (path, headers) => fetch(base + path, { headers });
  const login = () => fetch(base + '/admin/session?sharecode=test', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }),
  });
  const page = await (await get('/')).text();
  assert.match(page, /type="password"/);
  assert.doesNotMatch(page, /tester\.js|s-push-update/);
  assert.equal((await get('/download')).status, 200);
  assert.equal((await get('/data/admin-password.json')).status, 404);
  assert.equal((await get('/admin/setup')).status, 404);
  assert.equal((await get('/admin/session', { authorization: basic('wrong') })).status, 401);
  assert.equal((await get('/admin/session', { authorization: basic(password), origin: 'https://other.invalid' })).status, 403);
  for (const route of ['/status', '/rankings', '/notes', '/release', '/push-update']) {
    assert.equal((await get(route, { 'x-relay-admin': encodeURIComponent(password) })).status, 401);
  }
  const response = await login();
  assert.equal(response.status, 204);
  const header = response.headers.get('set-cookie');
  assert.match(header, /HttpOnly; Secure; SameSite=Strict; Max-Age=43200/);
  assert(!header.includes(password));
  const cookie = header.split(';')[0];
  assert.match(await (await get('/', { cookie })).text(), /data-auth="password"/);
  assert.equal((await get('/status', { cookie })).status, 200);
  assert.equal((await get('/rankings', { cookie })).status, 200);
  assert.equal((await get('/notes', { cookie, origin: 'https://other.invalid' })).status, 401);
  assert.equal((await get('/push-update', { cookie })).status, 403);
  assert.equal((await get('/notes?id=test&note=abc', { cookie })).status, 403);
  assert.equal((await get('/notes?id=test&note=abc', { cookie, 'x-relay-action': 'write' })).status, 200);
  assert.equal((await (await get('/notes', { cookie })).json()).notes.test.note, 'abc');

  const socket = new WebSocket(base.replace(/^http:/, 'ws:'), { headers: { cookie }, origin: base });
  t.after(() => socket.terminate());
  await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
  socket.send(JSON.stringify({ t: 'watch' }));
  const [frame] = await once(socket, 'message', { signal: AbortSignal.timeout(5000) });
  assert.equal(JSON.parse(frame).t, 'snapshot');
  const closed = once(socket, 'close', { signal: AbortSignal.timeout(5000) });
  assert.equal((await get('/admin/logout', { cookie })).status, 403);
  const logout = await get('/admin/logout', { cookie, 'x-relay-action': 'logout' });
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await closed)[0], 4401);
  assert.equal((await get('/notes', { cookie })).status, 401);
  assert.equal((await get('/rankings', { cookie })).status, 401);
  const nextCookie = (await login()).headers.get('set-cookie').split(';')[0];
  assert.notEqual(nextCookie, cookie);
  const next = await restart();
  assert.equal((await fetch(next + '/status', { headers: { cookie: nextCookie } })).status, 401);
  assert.equal((await fetch(next + '/admin/session', { headers: { authorization: basic(password) } })).status, 204);
});

test('单管理员限制连续错误，等待窗口结束后可登录，会话按时过期', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const sessions = createSessions(async value => value === password);
  const req = { method: 'GET', headers: { authorization: basic('wrong') } };
  const headers = {};
  const res = { setHeader: (key, value) => { headers[key] = value; },
    writeHead: status => { res.status = status; }, end() {} };
  for (let i = 0; i < 6; i++) {
    await sessions.handle(req, res, false);
    assert.equal(res.status, 401);
  }
  req.headers.authorization = basic(password);
  await sessions.handle(req, res, false);
  assert.equal(res.status, 429);
  t.mock.timers.tick(60001);
  await sessions.handle(req, res, false);
  assert.equal(res.status, 204);
  req.headers.cookie = headers['Set-Cookie'].split(';')[0];
  assert(sessions.lookup(req));
  t.mock.timers.tick(12 * 60 * 60 * 1000);
  assert(!sessions.lookup(req));
});
