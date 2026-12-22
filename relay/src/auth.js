'use strict';

/**
 * 工作台管理员令牌。
 *
 * 网关的 sharecode 已经装在每个客户端里（下载链接上也带着），它只能挡住没有链接的人，
 * 挡不住拿到下载页的普通用户顺手打开工作台。所以工作台的数据接口（/status、
 * /push-update、/release）和 watch 订阅再要一道管理员令牌。
 *
 * 令牌来源：环境变量 RELAY_ADMIN_TOKEN 优先；没有配置时用内置默认值，仅用于挡住
 * 顺手点开工作台的普通用户（仓库公开、源码可读，不要当成强安全边界）。
 */

const crypto = require('node:crypto');

const DEFAULT_ADMIN_TOKEN = 'relay-admin-7f4a9c2e6b1d';
const ADMIN_COOKIE = 'relay_admin';
const ADMIN_HEADER = 'x-relay-admin';

function resolveAdminToken(env = process.env) {
  const configured = String(env.RELAY_ADMIN_TOKEN || '').trim();
  return configured || DEFAULT_ADMIN_TOKEN;
}

function tokenEquals(given, expected) {
  if (typeof given !== 'string' || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** 从 Cookie 头里取某个字段的值（解码失败时用原值）。 */
function cookieValue(header, name) {
  if (typeof header !== 'string' || !header) return '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const raw = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return '';
}

/**
 * 从 HTTP 请求里取管理员令牌：请求头优先，其次 Cookie（浏览器工作台页面用），
 * 最后是查询参数（本地调试 / 脚本直连；网关会剥掉 query，线上一般拿不到）。
 */
function requestAdminToken(req) {
  const headers = req?.headers || {};
  const header = headers[ADMIN_HEADER];
  if (typeof header === 'string' && header.trim()) return header.trim();
  const cookie = cookieValue(headers.cookie, ADMIN_COOKIE);
  if (cookie) return cookie;
  try {
    const url = new URL(req?.url || '', 'https://placeholder');
    return url.searchParams.get('admin') || url.searchParams.get('token') || '';
  } catch {
    return '';
  }
}

function isAdminToken(given, expected) {
  if (!expected) return true;
  return tokenEquals(given, expected);
}

function isAdminRequest(req, expected) {
  return isAdminToken(requestAdminToken(req), expected);
}

module.exports = {
  ADMIN_COOKIE,
  ADMIN_HEADER,
  DEFAULT_ADMIN_TOKEN,
  resolveAdminToken,
  tokenEquals,
  cookieValue,
  requestAdminToken,
  isAdminToken,
  isAdminRequest,
};
