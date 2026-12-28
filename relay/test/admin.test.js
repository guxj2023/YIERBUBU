'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const path = require('node:path');
const test = require('node:test');
const { startRelay } = require('./start-relay');

function run(args, env) {
  return spawnSync(process.execPath, args, {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, RELAY_ADMIN_TOKEN: '', RELAY_BASE_URL: '',
      RELAY_ADMIN_PASSWORD_FILE: path.join(__dirname, 'no-password.json'), ...env },
    encoding: 'utf8', timeout: 10000,
  });
}

test('工作台模式缺少令牌时退出，不启动只提供公开功能的中继', () => {
  const result = run(['src/server.js', '--require-admin'], { RELAY_HOST: '127.0.0.1', PORT: '0' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /设置工作台密码/);
  assert.doesNotMatch(result.stdout, /relay listening/);
});

test('仅通过启动命令配置摘要，可用原令牌验收工作台，摘要和空白页不能通过', async t => {
  const token = randomBytes(32).toString('hex');
  const result = run(['scripts/admin.js', 'digest'], { RELAY_ADMIN_TOKEN: token });
  assert.equal(result.status, 0);
  const digest = result.stdout.trim();
  assert.equal(digest, createHash('sha256').update(token).digest('hex'));
  const { base } = await startRelay(t, undefined, ['--require-admin', '--admin-sha256=' + digest]);
  const url = base + '/?sharecode=test';
  const check = (secret, address = url) => run(['scripts/admin.js', 'check'], {
    RELAY_ADMIN_TOKEN: secret, RELAY_BASE_URL: address,
  });

  const headers = { 'x-relay-admin': token };
  const note = 'private-fixture';
  assert.equal((await fetch(base + '/notes?id=test&note=' + note, { headers })).status, 200);
  const valid = check(token);
  assert.equal(valid.status, 0, valid.stderr);
  const mismatch = run(['scripts/admin.js', 'check'], {
    RELAY_ADMIN_TOKEN: token, RELAY_BASE_URL: url, RELAY_VERSION: 'different-version',
  });
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /目标版本/);
  const invalid = check(digest);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /管理员 \//);
  for (const response of [valid, invalid, mismatch]) {
    for (const value of [token, digest, note, url]) {
      assert(!(response.stdout + response.stderr).includes(value));
    }
  }
  assert.equal(check(token, url + '&id=test').status, 1);
  const { notes } = await (await fetch(base + '/notes', { headers })).json();
  assert.equal(notes.test.note, note);
});
