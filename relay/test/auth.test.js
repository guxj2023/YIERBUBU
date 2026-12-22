'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ADMIN_COOKIE,
  ADMIN_HEADER,
  DEFAULT_ADMIN_TOKEN,
  cookieValue,
  isAdminRequest,
  isAdminToken,
  requestAdminToken,
  resolveAdminToken,
  tokenEquals,
} = require('../src/auth');

test('管理员令牌：环境变量优先，未配置时回退到内置默认值', () => {
  assert.equal(resolveAdminToken({ RELAY_ADMIN_TOKEN: '  secret-1  ' }), 'secret-1');
  assert.equal(resolveAdminToken({ RELAY_ADMIN_TOKEN: '' }), DEFAULT_ADMIN_TOKEN);
  assert.equal(resolveAdminToken({}), DEFAULT_ADMIN_TOKEN);
  assert.ok(DEFAULT_ADMIN_TOKEN.length >= 12);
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

test('令牌校验：匹配才通过，缺失或错误都拒绝；未配置令牌时全部放行', () => {
  assert.equal(tokenEquals('abc', 'abc'), true);
  assert.equal(tokenEquals('abc', 'abd'), false);
  assert.equal(tokenEquals('abc', 'abcd'), false);
  assert.equal(tokenEquals('', 'abc'), false);
  assert.equal(tokenEquals(null, 'abc'), false);
  assert.equal(tokenEquals(123, 123), false);

  const expected = 'relay-secret';
  assert.equal(isAdminRequest({ headers: { [ADMIN_HEADER]: expected } }, expected), true);
  assert.equal(isAdminRequest({ headers: { cookie: `${ADMIN_COOKIE}=${expected}` } }, expected), true);
  assert.equal(isAdminRequest({ headers: {}, url: `/status?admin=${expected}` }, expected), true);
  assert.equal(isAdminRequest({ headers: {} }, expected), false);
  assert.equal(isAdminRequest({ headers: { [ADMIN_HEADER]: 'wrong' } }, expected), false);

  assert.equal(isAdminToken('anything', ''), true);
});
