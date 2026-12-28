'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const { ADMIN_COOKIE, resolveAdminToken, tokenDigest } = require('../src/auth');
const { version } = require('../package.json');
const { promptPassword } = require('./password');

const token = resolveAdminToken();
let step = 'RELAY_BASE_URL 是否为中继 HTTPS 根地址，仅可带 sharecode';

async function check() {
  const url = new URL(process.env.RELAY_BASE_URL);
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  assert(url.protocol === 'https:' || (local && url.protocol === 'http:'));
  assert(!url.username && !url.password && !url.hash && url.pathname === '/');
  // /notes 带 id 的 GET 会写入备注，禁止透传其他参数。
  assert([...url.searchParams.keys()].every(key => key === 'sharecode'));

  const headers = {};
  const expected = process.env.RELAY_VERSION || version;
  async function get(path, { admin = true, status = 200 } = {}) {
    step = (admin ? '管理员 ' : '匿名 ') + path;
    url.pathname = path;
    const res = await fetch(url, {
      headers: admin ? headers : {}, redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    assert.equal(res.status, status);
    if (status === 401) return res.body?.cancel();
    return path === '/' ? res.text() : res.json();
  }

  const health = await get('/health', { admin: false });
  step = '/health 状态和目标版本';
  assert(health.ok && health.version === expected);
  await get('/notes', { admin: false, status: 401 });
  await get('/rankings', { admin: false, status: 401 });
  if (token) {
    headers.cookie = ADMIN_COOKIE + '=' + encodeURIComponent(token);
  } else {
    step = '工作台密码或网关登录请求';
    const password = await promptPassword('请输入 ' + url.host + ' 的工作台密码');
    url.pathname = '/admin/session';
    const res = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }), redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (res.status === 401 && (await res.json().catch(() => null))?.code === 'password_mismatch') {
      step = '工作台密码是否与已部署的校验文件匹配';
    } else if (res.status !== 204) step = '网关和中继登录接口（HTTP ' + res.status + '）';
    assert.equal(res.status, 204);
    const session = res.headers.getSetCookie().find(value => value.startsWith('relay_session='));
    assert(session);
    headers.cookie = session.split(';')[0];
  }
  try {
    await checkWorkbench(url, headers, get, expected);
  } finally {
    if (!token) {
      url.pathname = '/admin/logout';
      const res = await fetch(url, {
        headers: { ...headers, 'x-relay-action': 'logout' }, redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      assert.equal(res.status, 204);
    }
  }
  console.log('工作台、/notes、/rankings、/status 和 watch 验收通过');
}

async function checkWorkbench(url, headers, get, expected) {
  assert((await get('/')).includes('<title>桌宠中继工作台</title>'));
  const { ok, notes } = await get('/notes');
  assert(ok === true && notes && typeof notes === 'object' && !Array.isArray(notes));
  const rankings = await get('/rankings');
  assert(rankings.ok && Array.isArray(rankings.rows));
  assert.equal((await get('/status')).version, expected);

  step = 'WebSocket watch';
  const target = new URL(url);
  target.pathname = '/';
  target.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:';
  const socket = new WebSocket(target, { headers, handshakeTimeout: 5000, followRedirects: false });
  try {
    await once(socket, 'open');
    const next = once(socket, 'message', { signal: AbortSignal.timeout(5000) });
    socket.send(JSON.stringify({ t: 'watch' }));
    const [raw] = await next;
    const frame = JSON.parse(raw.toString());
    assert(frame.t === 'snapshot' && frame.data.version === expected);
  } finally {
    socket.terminate();
  }
}

if (process.argv[2] === 'digest') {
  if (!/^[0-9a-f]{64}$/i.test(token)) {
    console.error('请用 32 个随机字节生成 64 位十六进制 RELAY_ADMIN_TOKEN');
    process.exitCode = 1;
  } else {
    console.log(tokenDigest(token).toString('hex'));
  }
} else if (process.argv[2] === 'check') {
  check().catch(() => {
    // 网络错误可能含 URL、Cookie 或响应内容，只输出失败步骤。
    console.error('验收失败，检查' + step);
    process.exitCode = 1;
  });
} else {
  console.error('请选择 digest 或 check');
  process.exitCode = 1;
}
