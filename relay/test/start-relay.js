'use strict';

const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');

// 每个用例独立启动真实中继。只监听本机，端口由系统分配，不继承部署令牌。
async function startRelay(t, token, args = [], password) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yierbubu-relay-'));
  const env = {
    ...process.env,
    RELAY_HOST: '127.0.0.1',
    PORT: '0',
    RELAY_RANKINGS_FILE: path.join(dir, 'rankings.json'),
    RELAY_NOTES_FILE: path.join(dir, 'notes.json'),
    RELAY_ADMIN_PASSWORD_FILE: path.join(dir, 'admin-password.json'),
    UPDATER_DIR: path.join(dir, 'updater'),
  };
  if (token === undefined) delete env.RELAY_ADMIN_TOKEN;
  else env.RELAY_ADMIN_TOKEN = token;
  if (password) await require('../src/password').savePassword(password, env.RELAY_ADMIN_PASSWORD_FILE);

  let child;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function restart() {
    await stop();
    child = spawn(process.execPath, [path.join(__dirname, '../src/server.js'), ...args], {
      env, stdio: ['ignore', 'pipe', 'inherit'],
    });
    const timeout = setTimeout(() => child.kill(), 10000);
    try {
      for await (const line of createInterface({ input: child.stdout })) {
        const ready = /^relay listening on (\d+)$/.exec(line);
        if (ready) return 'http://127.0.0.1:' + ready[1];
      }
      throw new Error('中继未能在 10 秒内启动');
    } finally {
      clearTimeout(timeout);
    }
  }

  return { base: await restart(), restart };
}

module.exports = { startRelay };
