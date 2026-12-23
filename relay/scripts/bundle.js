'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { loadPassword, PASSWORD_FILE } = require('../src/password');

// 只打包运行时需要的文件。备注、下载缓存和本地工具不随发布上传。
function bundle(passwordFile = PASSWORD_FILE) {
  if (!loadPassword(passwordFile)) throw new Error('请先双击「设置工作台密码.command」设置密码');
  const root = path.join(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yierbubu-workbuddy-'));
  try {
    for (const name of ['public', 'src', 'package-lock.json']) {
      fs.cpSync(path.join(root, name), path.join(dir, name), { recursive: true });
    }
    const manifest = { ...require('../package.json'), scripts: { start: 'node src/server.js --require-admin' } };
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
    fs.mkdirSync(path.join(dir, 'data'), { mode: 0o700 });
    fs.copyFileSync(passwordFile, path.join(dir, 'data', 'admin-password.json'));
    return dir;
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

if (require.main === module) {
  try { console.log(bundle()); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { bundle };
