#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

/**
 * 校验更新说明（latest.json 的 notes / GitHub Release 正文）只写客户端可见的变化。
 *
 * 更新说明会直接显示在客户端更新弹窗里，只应包含桌面客户端的功能、修复与体验变化；
 * 中继/服务端（工作台、状态页、成员卡等）、CI、部署脚本、文档等改动不应写进来。
 *
 * 用法:
 *   node scripts/check-release-notes.mjs <notes 文件>
 */

const SERVER_ONLY_RULES = [
  { pattern: /服务端/, label: '服务端' },
  { pattern: /工作台/, label: '工作台' },
  { pattern: /状态页/, label: '状态页' },
  { pattern: /成员卡/, label: '成员卡' },
  { pattern: /(^|[^A-Za-z])relay([^A-Za-z]|$)/i, label: 'relay' },
  { pattern: /\bCI\b|GitHub Actions|workflow/i, label: 'CI/workflow' },
  { pattern: /部署/, label: '部署' },
  { pattern: /chore\(release\)/i, label: 'chore(release) 提交标题' },
];

function main() {
  const file = process.argv[2];
  if (!file) {
    console.error('用法: node scripts/check-release-notes.mjs <notes 文件>');
    process.exit(1);
  }
  const notesPath = file === '-' ? 0 : path.resolve(file);
  if (file !== '-' && !fs.existsSync(notesPath)) {
    console.error(`更新说明文件不存在: ${notesPath}`);
    process.exit(1);
  }
  const text = fs.readFileSync(notesPath, 'utf8').trim();
  if (!text) {
    console.error('更新说明为空：请填写本次客户端可见的更新内容');
    process.exit(1);
  }

  const problems = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    for (const rule of SERVER_ONLY_RULES) {
      if (rule.pattern.test(trimmed)) {
        problems.push(`  [${rule.label}] ${trimmed}`);
        break;
      }
    }
  }

  if (problems.length > 0) {
    console.error('更新说明里出现了服务端/内部改动，请只保留客户端用户可见的内容：');
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }

  console.log(`更新说明校验通过（${text.split(/\r?\n/).filter((line) => line.trim()).length} 行）`);
}

main();
