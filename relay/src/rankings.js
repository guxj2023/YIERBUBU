'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { LIMITS } = require('./protocol');

const DEFAULT_FILE = path.resolve(process.env.RELAY_RANKINGS_FILE || path.join(__dirname, '..', 'data', 'rankings.json'));
const METRICS = ['keys', 'clicks', 'scrolls', 'mousePx'];
const MAX_MEMBERS = 1000;
const DAY = 86_400_000;

// 以客户端当地的日历日归档。工作台默认选择北京时间的今天。
function dateKey(now, offset = 0) {
  return new Date(now + 8 * 3_600_000 + offset * DAY).toISOString().slice(0, 10);
}

function validDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const ms = Date.parse(date);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date;
}

function validTotals(stats) {
  return METRICS.every(key => {
    const value = stats?.[key];
    return Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
      && (key === 'mousePx' || Number.isSafeInteger(value));
  });
}

function createRankings({ file = DEFAULT_FILE, now = Date.now, warn = console.warn } = {}) {
  const days = new Map();
  let timer;
  let dirty = false;
  let lastDate;

  function retainRecent(time) {
    const today = dateKey(time);
    if (today === lastDate) return;
    lastDate = today;
    for (const date of days.keys()) {
      if (date < dateKey(time, -6) || date > dateKey(time, 1)) {
        days.delete(date);
        schedule();
      }
    }
  }

  function schedule() {
    if (!file) return;
    dirty = true;
    if (!timer) timer = setTimeout(flush, 10_000).unref();
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!dirty) return;
    const temp = file + '.' + process.pid + '.tmp';
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const entries = Object.fromEntries([...days].map(([date, rows]) => [date, [...rows.values()]]));
      fs.writeFileSync(temp, JSON.stringify({ version: 1, days: entries }), { mode: 0o600 });
      fs.renameSync(temp, file);
      dirty = false;
    } catch (error) {
      warn('保存键鼠日榜失败：' + error.message);
      try { fs.rmSync(temp, { force: true }); } catch { /* 下次覆盖 */ }
      schedule();
    }
  }

  function merge(date, member, stats) {
    const { id, nickname } = member;
    if (typeof id !== 'string' || !id.trim() || id.length > LIMITS.id || /^(bot|mirror)-/.test(id)) return false;
    if (!validTotals(stats) || !METRICS.some(key => stats[key] > 0)) return false;
    const rows = days.get(date) ?? new Map();
    const previous = rows.get(id);
    if (!previous && rows.size >= MAX_MEMBERS) return false;
    // 同一安装的同一天只保留一份累计值。重复握手、切房和迟到的旧帧都不重复加分。
    const row = { id, nickname: typeof nickname === 'string' ? nickname.slice(0, LIMITS.nickname) : '' };
    for (const key of METRICS) row[key] = Math.max(previous?.[key] ?? 0, stats[key]);
    if (previous && previous.nickname === row.nickname && METRICS.every(key => previous[key] === row[key])) return false;
    rows.set(id, row);
    days.set(date, rows);
    return true;
  }

  function record(member, stats) {
    const time = now();
    retainRecent(time);
    // 各地跨午夜的时间不同。禁止单个客户端任意创建新日期。
    const date = stats?.date;
    if (!validDate(date) || date < dateKey(time, -1) || date > dateKey(time, 1)) return false;
    if (!merge(date, member, stats)) return false;
    schedule();
    return true;
  }

  function board(metric = 'keys', date) {
    const time = now();
    retainRecent(time);
    if (date === undefined) date = lastDate;
    if (!METRICS.includes(metric) || !validDate(date) || date < dateKey(time, -6) || date > dateKey(time, 1)) return null;
    const dates = [...new Set([lastDate, date, ...days.keys()])].sort().reverse();
    const rows = [...(days.get(date)?.values() ?? [])].filter(row => row[metric] > 0);
    rows.sort((a, b) => b[metric] - a[metric] || a.id.localeCompare(b.id));
    let rank = 0;
    return {
      date, dates, today: lastDate, metric,
      rows: rows.map((row, index) => {
        if (!index || row[metric] !== rows[index - 1][metric]) rank = index + 1;
        return { ...row, rank };
      }),
    };
  }

  if (file) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved?.version !== 1 || !saved.days) throw new Error('不支持的数据格式');
      for (const [date, rows] of Object.entries(saved.days)) {
        if (!validDate(date) || !Array.isArray(rows)) continue;
        for (const row of rows) if (row) merge(date, row, row);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') {
        warn('读取键鼠日榜失败，仅保留内存数据：' + error.message);
        file = null; // 保留原始文件，避免覆盖无法读取的历史。
      }
    }
  }
  retainRecent(now());
  return { record, board, flush };
}

module.exports = { createRankings };
