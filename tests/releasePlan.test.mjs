import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fromAnnotation, missingPlatforms, selection } from '../scripts/release-plan.mjs';

test('普通版本标签默认三端，附注选项只接受有效平台和构建机', () => {
  assert.deepEqual(fromAnnotation('chore(release): v0.7.2'), {
    names: ['windows', 'macos', 'linux'], runner: 'arm64',
  });
  assert.deepEqual(selection('macos', 'intel'), { names: ['macos'], runner: 'intel' });
  for (const list of ['', 'window', 'windows,', 'macos,macos', 'all,linux']) assert.throws(() => selection(list));
  assert.throws(() => selection('all', 'self-hosted'));
  assert.throws(() => fromAnnotation('Platforms: windows\nPlatforms: linux'));
});

test('补发仅选当前最新版本缺失的平台', () => {
  const release = { tagName: 'v0.7.2', assets: [{ name: 'latest.json' }, { name: 'SHA256SUMS-windows.txt' }] };
  assert.deepEqual(missingPlatforms(release, 'v0.7.2', ['windows', 'macos']), ['macos']);
  assert.throws(() => missingPlatforms(release, 'v0.7.2', ['windows']), /重试原发布任务/);
  assert.throws(() => missingPlatforms(release, 'v0.7.1', ['macos']), /最新版/);
});

test('标签选端与补发检出同一提交，分支演练默认不发布，旧版本标签不受当前分支影响', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yb-release-plan-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cwd = path.join(dir, 'repo');
  const files = ['package.json', 'package-lock.json', 'src-tauri/tauri.conf.json', 'src-tauri/Cargo.toml',
    'src-tauri/Cargo.lock', 'scripts/bump-version.mjs', 'scripts/check-versions.mjs', 'scripts/check-release-notes.mjs', 'scripts/release-plan.mjs'];
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.copyFileSync(new URL('../' + file, import.meta.url), path.join(cwd, file));
  }
  const tag = 'v' + JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'))).version;
  const env = { ...process.env, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file' };
  const run = (app, args, extra) => execFileSync(app, args, {
    cwd, env: { ...env, ...extra }, encoding: 'utf8', stdio: 'pipe',
  }).trim();
  const git = (...args) => run('git', args);
  git('init', '-q');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.invalid');
  git('remote', 'add', 'origin', '.');
  git('add', ...files);
  git('commit', '-qm', 'release', '-m', '新增可点播动作');
  const sha = git('rev-parse', 'HEAD');
  run(process.execPath, ['scripts/release-plan.mjs', 'tag', 'windows,linux']);
  assert.equal(git('log', '-1', '--format=%b'), '新增可点播动作');
  git('commit', '--allow-empty', '-qm', 'later');
  const branch = git('rev-parse', 'HEAD');
  const output = path.join(dir, 'output');
  function plan(extra) {
    fs.writeFileSync(output, '');
    run(process.execPath, ['scripts/release-plan.mjs', 'ci'], {
      GITHUB_OUTPUT: output, GITHUB_REF: 'refs/heads/feat/companion', GITHUB_EVENT_NAME: 'workflow_dispatch',
      GITHUB_SHA: branch, VERSION: '', PLATFORMS: 'macos', PUBLISH: 'false', MAC_RUNNER: 'intel', ...extra,
    });
    return Object.fromEntries(fs.readFileSync(output, 'utf8').trim().split('\n').map(line => line.split('=')));
  }
  const push = { GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: tag, GITHUB_SHA: sha };
  assert.deepEqual(plan(push), { sha, tag, publish: 'true', windows: 'true', linux: 'true', macos: 'false', runner: 'macos-15' });
  assert.throws(() => plan({ ...push, GITHUB_SHA: branch }));
  assert.equal(plan({}).publish, 'false');
  assert.equal(plan({}).sha, branch);
  const fill = { VERSION: tag, PUBLISH: 'false' };
  assert.deepEqual(plan(fill), { sha, tag, publish: 'false', windows: 'false', linux: 'false', macos: 'true', runner: 'macos-15-intel' });
  assert.throws(() => plan({ PUBLISH: 'true' }));
  assert.throws(() => plan({ ...fill, PUBLISH: 'true', GITHUB_REF: 'refs/heads/main' }));
  assert.throws(() => plan({ ...fill, VERSION: 'v1.0.0/other' }));
  run(process.execPath, ['scripts/bump-version.mjs']);
  run(process.execPath, ['scripts/check-versions.mjs']);
  const changes = git('diff', '--numstat', '--', 'src-tauri/tauri.conf.json');
  assert.equal(changes, '1\t1\tsrc-tauri/tauri.conf.json');
});
