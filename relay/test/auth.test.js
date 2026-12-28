'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ADMIN_COOKIE,
  ADMIN_HEADER,
  cookieValue,
  isAdminRequest,
  isAdminToken,
  requestAdminToken,
  resolveAdminToken,
  resolveAdminDigest,
  tokenDigest,
} = require('../src/auth');

test('管理员令牌只取显式配置，未设置、空值或全空白均关闭管理功能', () => {
  assert.equal(resolveAdminToken({ RELAY_ADMIN_TOKEN: '  secret-1  ' }), 'secret-1');
  for (const env of [{}, { RELAY_ADMIN_TOKEN: '' }, { RELAY_ADMIN_TOKEN: ' \t ' }]) {
    assert.equal(resolveAdminToken(env), '');
    assert.equal(resolveAdminDigest(env, []), null);
    assert.throws(() => resolveAdminDigest(env, ['--require-admin']), /RELAY_ADMIN_TOKEN/);
  }
});

test('工作台启动只允许一种配置，不能用摘要本身登录', () => {
  const env = { RELAY_ADMIN_TOKEN: '  only-for-test  ' };
  const digest = resolveAdminDigest(env, ['--require-admin']);
  const hex = digest.toString('hex');
  const option = '--admin-sha256=' + hex;
  assert.deepEqual(resolveAdminDigest({}, [option]), digest);
  assert.equal(isAdminToken('only-for-test', digest), true);
  assert.equal(isAdminToken(hex, digest), false);
  assert.throws(() => resolveAdminDigest(env, [option]), /只能配置一个/);
  assert.equal(resolveAdminDigest({}, ['--require-admin'], true), null);
  assert.throws(() => resolveAdminDigest(env, [], true), /移除旧管理员令牌/);
  assert.throws(() => resolveAdminDigest({}, [option], true), /移除旧管理员令牌/);
  for (const args of [['--admin-sha256='], ['--admin-sha256=' + 'z'.repeat(64)], [option, option]]) {
    assert.throws(() => resolveAdminDigest({}, args), /--admin-sha256/);
  }
});

test('从请求头、Cookie 或查询参数里取令牌，请求头优先', () => {
  const req = (headers, url = '/status') => ({ headers, url });
  assert.equal(requestAdminToken(req({ [ADMIN_HEADER]: ' from-header ' })), 'from-header');
  assert.equal(
    requestAdminToken(req({ cookie: `a=1; ${ADMIN_COOKIE}=from%20cookie; b=2` })),
    'from cookie',
  );
  assert.equal(requestAdminToken(req({}, '/status?admin=from-query')), 'from-query');
  assert.equal(requestAdminToken(req({}, '/status?token=from-token')), 'from-token');
  assert.equal(
    requestAdminToken(req({ [ADMIN_HEADER]: 'h', cookie: `${ADMIN_COOKIE}=c` }, '/status?admin=q')),
    'h',
  );
  assert.equal(requestAdminToken(req({})), '');
  assert.equal(requestAdminToken(null), '');
  assert.equal(cookieValue('bad=%E0%A4%A', ADMIN_COOKIE), '');
  assert.equal(cookieValue(`${ADMIN_COOKIE}=%E0%A4%A`, ADMIN_COOKIE), '%E0%A4%A');
});

test('令牌校验只接受与有效配置一致的值', () => {
  const token = 'relay-secret';
  const digest = tokenDigest(token);
  for (const wrong of ['relay-secreT', 'short', '', null, 123]) {
    assert.equal(isAdminToken(wrong, digest), false);
  }
  assert.equal(isAdminRequest({ headers: { [ADMIN_HEADER]: token } }, digest), true);
  assert.equal(isAdminRequest({ headers: { cookie: `${ADMIN_COOKIE}=${token}` } }, digest), true);
  assert.equal(isAdminRequest({ headers: {}, url: `/status?admin=${token}` }, digest), true);
  assert.equal(isAdminRequest({ headers: {} }, digest), false);
  assert.equal(isAdminRequest({ headers: { [ADMIN_HEADER]: 'wrong' } }, digest), false);

  for (const disabled of [undefined, null, '', '   ']) {
    assert.equal(isAdminToken('anything', disabled), false);
    assert.equal(isAdminToken(disabled, disabled), false);
    assert.equal(isAdminRequest({ headers: { [ADMIN_HEADER]: token } }, disabled), false);
  }
});
