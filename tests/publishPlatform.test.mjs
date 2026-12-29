import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tag = 'v0.7.2';
const win = 'YIERBUBU_0.7.2_x64-setup.exe';
const dmg = 'YIERBUBU_0.7.2_universal.dmg';
const update = 'YIERBUBU_0.7.2_universal.app.tar.gz';
const base = 'https://github.com/guxj2023/YIERBUBU/releases/download/' + tag + '/';
const sig = Buffer.from('trusted comment: timestamp:123\tversion:0.7.2\n').toString('base64');
const previous = {
  version: '0.7.2', notes: '原来的更新说明', minSupportedVersion: '0.6.0',
  platforms: { 'windows-x86_64': { url: base + win, signature: sig } },
};

// origin 指向临时仓库自身。gh 只在夹具目录间复制文件，minisign 只模拟通过或拒绝。
function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'yb-publish-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = name => path.join(cwd, name);
  const write = (name, data) => fs.writeFileSync(file(name), data);
  const stub = (name, body) => fs.writeFileSync(file('bin/' + name),
    '#!/bin/bash\nset -eu\n' + body, { mode: 0o755 });
  for (const dir of ['bin', 'src-tauri', 'scripts', 'assets', 'incoming', 'uploads']) fs.mkdirSync(file(dir));
  for (const name of ['publish-platform.sh', 'check-release-notes.mjs', 'generate-updater-manifests.mjs']) {
    fs.copyFileSync(new URL('../scripts/' + name, import.meta.url), file('scripts/' + name));
  }
  const env = {
    PATH: file('bin') + ':' + process.env.PATH, HOME: cwd, TMPDIR: cwd,
    GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_NOSYSTEM: '1',
  };
  const git = (...args) => execFileSync('git',
    ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd, env, encoding: 'utf8' }).trim();
  write('package.json', '{"version":"0.7.2"}');
  write('src-tauri/tauri.conf.json', '{"plugins":{"updater":{"pubkey":"dGVzdA=="}}}');
  git('init', '-q');
  git('remote', 'add', 'origin', '.');
  git('add', 'src-tauri', 'package.json');
  git('commit', '-qm', 'fixture', '-m', '桌宠可以一起工作了。\nMin-Supported: 0.6.0');
  git('tag', '-a', tag, '-m', tag, '--no-sign');
  const sha = git('rev-parse', 'HEAD');
  write('assets/latest.json', JSON.stringify(previous));
  write('assets/SHA256SUMS-windows.txt', 'fixture');
  write('assets/' + win, 'valid');
  write('assets/' + win + '.sig', sig);
  write('incoming/' + dmg, 'installer');
  write('incoming/SHA256SUMS-macos.txt', createHash('sha256').update('installer').digest('hex') + '  ' + dmg + '\n');
  write('incoming/' + update, 'valid');
  write('incoming/' + update + '.sig', sig);
  write('incoming/unrelated.txt', 'never upload');
  stub('gh', `
    [[ "$GH_REPO" == guxj2023/YIERBUBU ]]
    if [[ "$1" == run ]]; then
      [[ "$2" == download && "$3" == 123 && "$5" == yierbubu-macos-universal-dmg && "$6" == -D ]]
      cp -R "$HOME/incoming" "$7"
      exit 0
    fi
    [[ "$1" == release ]]
    case "$2" in
      view)
        if [[ ! -e "$HOME/assets" ]]; then echo 'release not found' >&2; exit 1; fi
        if [[ "$3" == --json ]]; then echo v0.7.2; else ls -1 "$HOME/assets"; fi ;;
      create|edit) echo "$2" >> "$HOME/events" ;;
      download)
        shift 3
        files=()
        while [[ "$1" == -p ]]; do files+=("$HOME/assets/$2"); shift 2; done
        [[ "$1" == -D ]]
        cp "\${files[@]}" "$2/" ;;
      upload)
        shift 3
        for item in "$@"; do
          if [[ "$item" != --clobber ]]; then cp "$item" "$HOME/uploads/"; fi
        done ;;
      *) exit 2 ;;
    esac`);
  stub('minisign', `
    [[ "$1" == -V && "$4" == -m ]]
    basename "$5" >> "$HOME/checked"
    grep -qx valid "$5"`);
  const run = () => spawnSync('bash', ['scripts/publish-platform.sh', '--local-macos', tag, sha, file('incoming')],
    { cwd, env, encoding: 'utf8' });
  const ci = (event, ref, overrides) => spawnSync('bash', ['scripts/publish-platform.sh'], {
    cwd, encoding: 'utf8', env: { ...env, GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'guxj2023/YIERBUBU',
      GITHUB_EVENT_NAME: event, GITHUB_REF: ref, GITHUB_SHA: sha, GITHUB_RUN_ID: '123',
      RELEASE_TAG: tag, RELEASE_SHA: sha, PLATFORM: 'macos', ...overrides },
  });
  return { file, write, run, ci };
}

const options = { skip: process.platform === 'win32' };
test('本机补发合并原有 Windows 和两个 Mac 架构，保留更新说明和最低版本', options, t => {
  const { file, run } = fixture(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readFileSync(file('checked'), 'utf8').trim().split('\n').sort(), [win, update].sort());
  assert.deepEqual(fs.readdirSync(file('uploads')).sort(),
    [dmg, update, update + '.sig', 'SHA256SUMS-macos.txt', 'latest.json', 'latest-gitcode.json'].sort());
  const manifest = JSON.parse(fs.readFileSync(file('uploads/latest.json'), 'utf8'));
  assert.equal(manifest.notes, previous.notes);
  assert.equal(manifest.minSupportedVersion, previous.minSupportedVersion);
  const mac = { url: base + update, signature: sig };
  assert.deepEqual(manifest.platforms, { ...previous.platforms, 'darwin-aarch64': mac, 'darwin-x86_64': mac });
});

for (const [reason, name] of [
  ['已有 macOS 安装包', 'assets/' + dmg],
  ['安装包校验和不符', 'incoming/' + dmg],
  ['新更新包验签失败', 'incoming/' + update],
  ['已有 Windows 包验签失败', 'assets/' + win],
]) {
  test('本机补发拒绝上传：' + reason, options, t => {
    const { file, run, write } = fixture(t);
    write(name, 'invalid');
    const result = run();
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(fs.readdirSync(file('uploads')), []);
  });
}

test('推送标签可首次发布，版本说明与强制更新门槛分开', options, t => {
  const { file, ci } = fixture(t);
  fs.renameSync(file('assets'), file('absent'));
  const result = ci('push', 'refs/tags/' + tag);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(file('events'), 'utf8'), 'create\nedit\n');
  const manifest = JSON.parse(fs.readFileSync(file('uploads/latest.json'), 'utf8'));
  assert.equal(manifest.notes, '桌宠可以一起工作了。');
  assert.equal(manifest.minSupportedVersion, '0.6.0');
  assert.deepEqual(Object.keys(manifest.platforms).sort(), ['darwin-aarch64', 'darwin-x86_64']);
});

test('手动工作流固定原标签，拒绝错误的 ref、提交或缺失旧平台', options, t => {
  const { ci, file } = fixture(t);
  const branch = 'refs/heads/feat/companion';
  assert.notEqual(ci('workflow_dispatch', 'refs/heads/main').status, 0);
  assert.notEqual(ci('workflow_dispatch', branch, { RELEASE_SHA: 'f'.repeat(40) }).status, 0);
  fs.unlinkSync(file('assets/' + win));
  assert.notEqual(ci('workflow_dispatch', branch).status, 0);
  assert.deepEqual(fs.readdirSync(file('uploads')), []);
  fs.writeFileSync(file('assets/' + win), 'valid');
  const result = ci('workflow_dispatch', branch, { GITHUB_SHA: 'f'.repeat(40) });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(file('events')), false);
});

test('重跑发布只补齐缺失的文件，已上传的内容必须完全一致', options, t => {
  const { ci, file, write } = fixture(t);
  write('assets/' + dmg, 'old');
  assert.notEqual(ci('push', 'refs/tags/' + tag).status, 0);
  assert.deepEqual(fs.readdirSync(file('uploads')), []);
  write('assets/' + dmg, 'installer');
  const result = ci('push', 'refs/tags/' + tag);
  assert.equal(result.status, 0, result.stderr);
  assert(!fs.existsSync(file('uploads/' + dmg)));
  assert(fs.existsSync(file('uploads/' + update)));
});

test('补发中断后，原作业重试可复用已上传的相同产物并补齐更新清单', options, t => {
  const { ci, run, file, write } = fixture(t);
  for (const name of [dmg, update, update + '.sig', 'SHA256SUMS-macos.txt']) {
    fs.copyFileSync(file('incoming/' + name), file('assets/' + name));
  }
  const retry = attempt => ci('workflow_dispatch', 'refs/heads/feat/companion', { GITHUB_RUN_ATTEMPT: attempt });
  assert.notEqual(run().status, 0);
  assert.notEqual(retry('1').status, 0);
  write('assets/' + dmg, 'different');
  assert.notEqual(retry('2').status, 0);
  assert.deepEqual(fs.readdirSync(file('uploads')), []);
  write('assets/' + dmg, 'installer');
  const result = retry('3');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readdirSync(file('uploads')).sort(), ['latest-gitcode.json', 'latest.json']);
  assert.ok(JSON.parse(fs.readFileSync(file('uploads/latest.json'))).platforms['darwin-aarch64']);
});
