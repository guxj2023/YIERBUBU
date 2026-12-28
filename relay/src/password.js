'use strict';

const { randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');

const PASSWORD_FILE = path.join(__dirname, '..', 'data', 'admin-password.json');
const MIN_LENGTH = 6;
const MAX_LENGTH = 128;
const PASSWORD_RANGE = `${MIN_LENGTH} 至 ${MAX_LENGTH} 个字符`;
const derive = promisify(scrypt);

// 版本 1 固定使用 32 MiB 的 scrypt 参数，文件不能指定计算成本。
function hash(password, salt) {
  return derive(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
}

function passwordError(password) {
  const size = [...password].length;
  if (!password.trim()) return '密码不能全是空白字符。';
  if (size < MIN_LENGTH || size > MAX_LENGTH) return `密码长度需要在 ${PASSWORD_RANGE}之间，可以用中文短句。`;
  return '';
}

async function savePassword(password, file = PASSWORD_FILE) {
  const error = passwordError(password);
  if (error) throw new Error(error);
  const salt = randomBytes(16);
  const key = await hash(password, salt);
  const record = { version: 1, salt: salt.toString('hex'), hash: key.toString('hex') };
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomBytes(8).toString('hex') + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(record) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function loadPassword(file = PASSWORD_FILE) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  let record;
  try { record = JSON.parse(raw); } catch { /* 不把文件内容写进日志 */ }
  if (record?.version !== 1 || !/^[0-9a-f]{32}$/.test(record.salt) || !/^[0-9a-f]{64}$/.test(record.hash)) {
    throw new Error('工作台密码文件无效，请在本机重新设置密码');
  }
  const salt = Buffer.from(record.salt, 'hex');
  const key = Buffer.from(record.hash, 'hex');
  return async password => timingSafeEqual(await hash(password, salt), key);
}

module.exports = { PASSWORD_FILE, PASSWORD_RANGE, passwordError, savePassword, loadPassword };
