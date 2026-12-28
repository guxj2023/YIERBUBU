'use strict';

const { execFileSync } = require('node:child_process');
const { createInterface } = require('node:readline/promises');
const { Writable } = require('node:stream');
const { PASSWORD_FILE, PASSWORD_RANGE, passwordError, savePassword } = require('../src/password');

// 只在本机运行。密码从原生隐藏输入框或终端读取，不经过命令行参数。
async function promptPassword(label) {
  if (process.platform === 'darwin') {
    try {
      const value = execFileSync('/usr/bin/osascript', [
        '-e', 'on run args',
        '-e', 'return text returned of (display dialog (item 1 of args) with title "桌宠中继" default answer "" with hidden answer buttons {"取消", "确定"} default button "确定" cancel button "取消")',
        '-e', 'end run', label,
      ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      return value.replace(/\r?\n$/, '');
    } catch {
      throw new Error('未完成密码输入，原设置保持不变。');
    }
  }
  if (!process.stdin.isTTY) throw new Error('请在本机终端中输入密码。');
  const silent = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const reader = createInterface({ input: process.stdin, output: silent, terminal: true });
  process.stderr.write(label + ' ');
  try { return await reader.question(''); } finally {
    reader.close();
    process.stderr.write('\n');
  }
}

async function setup(ask = promptPassword, file = PASSWORD_FILE) {
  let label = `设置工作台密码（${PASSWORD_RANGE}，可以用中文短句）`;
  for (;;) {
    const password = await ask(label);
    const error = passwordError(password);
    if (error) {
      label = error + '\n尚未保存，请重新输入。';
      continue;
    }
    if (password !== await ask('请再次输入工作台密码，确认后保存')) {
      label = `两次输入不一致，尚未保存。\n请重新设置工作台密码（${PASSWORD_RANGE}）。`;
      continue;
    }
    await savePassword(password, file);
    return;
  }
}

function report(title, detail) {
  console.log(title + '\n' + detail);
  if (process.platform !== 'darwin') return;
  try {
    execFileSync('/usr/bin/osascript', [
      '-e', 'on run args',
      '-e', 'display alert (item 1 of args) message (item 2 of args) buttons {"好"} default button "好"',
      '-e', 'end run', title, detail,
    ], { stdio: 'ignore' });
  } catch {
    // 关闭结果窗口不会改变已经完成的保存操作，终端保留结果。
  }
}

if (require.main === module) {
  setup().then(() => {
    report('工作台密码已保存在本机', '校验文件已写入 ' + PASSWORD_FILE + '\n\n重新发布中继后，新密码才会在线上生效。');
  }).catch(error => {
    process.exitCode = 1;
    report('工作台密码未保存', error.message);
  });
}

module.exports = { promptPassword, setup };
