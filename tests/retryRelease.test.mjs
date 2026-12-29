import test from 'node:test';
import assert from 'node:assert/strict';
import { retryRelease, selectJob } from '../scripts/retry-release.mjs';

const job = (id, name, conclusion) => ({ id, name, conclusion });
const jobs = [
  job(1, 'build-windows', 'success'),
  job(2, 'publish-windows / publish', 'success'),
  job(3, 'Build macOS universal DMG', 'cancelled'),
];

test('仅选择失败的平台任务，发布失败复用构建，安装验证失败重走 Linux 构建', () => {
  assert.equal(selectJob(jobs, 'macos').id, 3);
  assert.throws(() => selectJob(jobs, 'windows'), /已发布/);
  assert.equal(selectJob([jobs[0], job(4, 'publish-windows / publish', 'failure')], 'windows').id, 4);
  assert.equal(selectJob([job(5, 'build-linux', 'success'),
    job(6, 'Install baseline package on ubuntu-24.04', 'cancelled')], 'linux').id, 5);
  assert.equal(selectJob([job(7, 'build-linux / build-linux', 'success'),
    job(8, 'build-linux / Install baseline package on ubuntu-22.04', 'failure')], 'linux').id, 7);
});

test('重试只允许原标签、原提交和已结束的运行，默认预览不发 POST', async () => {
  const run = { id: 10, head_sha: 'abc', head_branch: 'v0.7.0', status: 'completed', event: 'push' };
  const latest = { tag_name: run.head_branch, assets: [] };
  const writes = [];
  const api = async (path, method) => {
    if (method === 'POST') return writes.push(path);
    if (path === 'releases/latest') return latest;
    if (path.startsWith('actions/workflows/release.yml/runs?')) return { workflow_runs: [run] };
    if (path.startsWith('actions/runs/10/jobs?')) return { jobs };
    assert.fail(path);
  };
  const retry = (...flags) => retryRelease(['v0.7.0', 'macos', ...flags], api, () => ({ sha: 'abc', workflow: 'release.yml' }));
  await retry();
  await assert.rejects(retry('--all'));
  run.head_sha = 'def';
  await assert.rejects(retry('--execute'), /唯一/);
  run.head_sha = 'abc';
  run.status = 'queued';
  await assert.rejects(retry('--execute'), /尚未结束/);
  run.status = 'completed';
  latest.assets.push({ name: 'SHA256SUMS-macos.txt' });
  await assert.rejects(retry('--execute'), /已有/);
  latest.assets.pop();
  assert.deepEqual(writes, []);
  await retry('--execute');
  assert.deepEqual(writes, ['actions/jobs/3/rerun']);
});

test('安装包已上传时，只允许支持文件比对的原发布作业续传', async () => {
  const writes = [];
  const api = async (path, method) => {
    if (method === 'POST') return writes.push(path);
    if (path === 'releases/latest') return { tag_name: 'v0.7.3', assets: [{ name: 'SHA256SUMS-macos.txt' }] };
    if (path.startsWith('actions/workflows/')) return { workflow_runs: [
      { id: 1, event: 'push', head_branch: 'v0.7.3', head_sha: 'abc', status: 'completed' },
    ] };
    if (path.startsWith('actions/runs/1/jobs?')) return { jobs: [
      job(2, 'Build macOS universal DMG', 'success'), job(3, 'publish-macos / publish', 'failure'),
    ] };
    assert.fail(path);
  };
  const retry = canResume => retryRelease(['v0.7.3', 'macos', '--execute'], api,
    () => ({ sha: 'abc', workflow: 'release.yml', canResume }));
  await assert.rejects(retry(false), /已有/);
  await retry(true);
  assert.deepEqual(writes, ['actions/jobs/3/rerun']);
});
