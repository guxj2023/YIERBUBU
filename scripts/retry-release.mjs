// 重跑原始标签的单个平台任务，复用原提交、签名和发布检查。
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const repo = 'guxj2023/YIERBUBU';
const builds = {
  windows: 'build-windows',
  macos: 'Build macOS universal DMG',
  linux: 'build-linux',
};
const retryable = new Set(['failure', 'cancelled', 'timed_out', 'startup_failure']);

export function selectJob(jobs, platform) {
  // 新版 Linux 经 workflow_call 运行，名称带调用方前缀。
  const stepName = j => j.name.split(' / ').at(-1);
  const build = jobs.find(j => stepName(j) === builds[platform]);
  const publish = jobs.find(j => j.name.split(' / ')[0] === 'publish-' + platform);
  if (!build) throw new Error('未找到对应平台构建任务');
  if (publish?.conclusion === 'success') throw new Error('该平台已发布，无需重试');
  if (retryable.has(build.conclusion)) return build;
  if (retryable.has(publish?.conclusion)) return publish;
  // Linux 有两项安装验证，重新构建可一起触发验证和发布。
  if (platform === 'linux' && jobs.some(j =>
    stepName(j).startsWith('Install baseline package on ') && retryable.has(j.conclusion))) return build;
  throw new Error('没有可重试的失败任务');
}

export async function retryRelease(args, api, resolveTag) {
  const [tag, platform, flag] = args;
  if (!/^v\d+\.\d+\.\d+$/.test(tag) || !Object.hasOwn(builds, platform)
    || args.length > 3 || (flag && flag !== '--execute')) {
    throw new Error('用法：npm run release:retry -- v0.7.0 windows|macos|linux [--execute]');
  }
  const { sha, workflow, canResume } = resolveTag(tag, platform);
  const { workflow_runs: runs } = await api(`actions/workflows/${workflow}/runs?event=push&head_sha=${sha}`);
  const matches = runs.filter(r => r.head_branch === tag && r.head_sha === sha && r.event === 'push');
  if (matches.length !== 1) throw new Error('无法唯一确认该标签的原始发布流程');
  const [run] = matches;
  if (run.status !== 'completed') throw new Error('发布流程尚未结束，请勿重复提交');
  const { jobs } = await api(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
  const job = selectJob(jobs, platform);
  if (flag === '--execute') {
    const latest = await api('releases/latest');
    if (latest.tag_name !== tag) throw new Error('仅允许补发当前最新版');
    // 清单写入中断时，只有新版发布作业能逐一核对并复用同一批构建产物。
    const resume = canResume && job.name.split(' / ')[0] === 'publish-' + platform;
    if (!resume && latest.assets.some(a => a.name === 'SHA256SUMS-' + platform + '.txt')) {
      throw new Error('已有该平台发布文件，请先核对清单');
    }
    await api(`actions/jobs/${job.id}/rerun`, 'POST');
  }
  return `${flag ? '已请求重试' : '仅预览'} ${tag} · ${job.name}\n${run.html_url}`;
}

async function github(path, method = 'GET') {
  const endpoint = 'repos/' + repo + '/' + path;
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) {
    try {
      const data = execFileSync('gh', ['api', '--hostname', 'github.com', '-X', method, endpoint], { encoding: 'utf8' });
      return method === 'GET' ? JSON.parse(data) : null;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (method === 'POST') throw new Error('请先登录 GitHub CLI 或设置有 Actions 写权限的 GH_TOKEN');
    }
  }
  const res = await fetch('https://api.github.com/' + endpoint, {
    method, headers: token ? { Authorization: 'Bearer ' + token } : {},
  });
  if (!res.ok) throw new Error(`GitHub HTTP ${res.status}：${(await res.json()).message}`);
  return method === 'GET' ? res.json() : null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const resolveTag = (tag, platform) => {
    const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
    const sha = git('rev-parse', '--verify', 'refs/tags/' + tag + '^{commit}');
    const release = git('show', sha + ':.github/workflows/release.yml');
    const legacyLinux = platform === 'linux' && !release.includes('  publish-linux:');
    const workflow = legacyLinux ? 'linux.yml' : 'release.yml';
    const yaml = legacyLinux ? git('show', sha + ':.github/workflows/linux.yml') : release;
    if (!yaml.includes('  publish-' + platform + ':') || !yaml.includes('uses: ./.github/workflows/publish-platform.yml')) {
      throw new Error('原标签不支持独立签名发布，已停止');
    }
    return { sha, workflow, canResume: release.includes('scripts/release-plan.mjs ci') };
  };
  retryRelease(process.argv.slice(2), github, resolveTag).then(console.log).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
