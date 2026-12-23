import { sharecode } from './shared.js';

const dialog = document.getElementById('rankings');
const date = dialog.querySelector('select');
const metrics = dialog.querySelectorAll('.rank-metrics button');
const message = dialog.querySelector('[role=status]');
const list = dialog.querySelector('ol');
const count = document.getElementById('rank-count');
let metric = 'keys';
let timer;
let pending;

// 与设置页共用相同的距离换算。服务端保留未舍入的原始累计值。
function score(value) {
  if (metric !== 'mousePx') return [value.toLocaleString('zh-CN'), '次'];
  const meters = value / 4000;
  if (meters >= 1000) return [(meters / 1000).toFixed(2), 'km'];
  return [meters.toFixed(meters > 0 && meters < 10 ? 1 : 0), 'm'];
}

function entry(row, best) {
  const item = document.createElement('li');
  const place = document.createElement('span');
  const name = document.createElement('span');
  const result = document.createElement('b');
  const unit = document.createElement('small');
  const bar = document.createElement('div');
  const [value, label] = score(row[metric]);
  item.dataset.rank = row.rank;
  place.textContent = row.rank;
  name.textContent = row.note || row.nickname || row.id;
  name.title = [row.note, row.nickname, row.id].filter(Boolean).join(' · ');
  unit.textContent = ' ' + label;
  result.append(value, unit);
  bar.className = 'rank-bar';
  bar.style.setProperty('--share', (row[metric] / best * 100) + '%');
  item.append(place, name, result, bar);
  return item;
}

async function refresh() {
  clearTimeout(timer);
  pending?.abort();
  const request = new AbortController();
  pending = request;
  const params = new URLSearchParams({ metric, sharecode: sharecode() });
  if (date.value) params.set('date', date.value);
  try {
    const res = await fetch('/rankings?' + params, { signal: request.signal, cache: 'no-store' });
    if (res.status === 401) return location.reload();
    if (!res.ok) throw new Error();
    const board = await res.json();
    if (request.signal.aborted || !dialog.open) return;
    date.replaceChildren(...board.dates.map(day => {
      const today = day === board.today;
      return new Option(today ? '今天 · ' + day.slice(5) : day, today ? '' : day, false, day === board.date);
    }));
    list.replaceChildren(...board.rows.map(row => entry(row, board.rows[0][metric])));
    count.textContent = board.rows.length + ' 台设备';
    message.textContent = board.rows.length ? '' : '这一天还没有该项记录';
  } catch {
    if (request.signal.aborted) return;
    list.replaceChildren();
    count.textContent = '';
    message.textContent = '暂时无法读取日榜，稍后自动重试';
  } finally {
    if (dialog.open && !request.signal.aborted) timer = setTimeout(refresh, 15000);
  }
}

function load() {
  list.replaceChildren();
  count.textContent = '';
  message.textContent = '正在读取日榜…';
  refresh();
}

document.getElementById('s-rankings').addEventListener('click', () => {
  date.value = '';
  dialog.showModal();
  load();
});
document.getElementById('rank-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => {
  clearTimeout(timer);
  pending?.abort();
});
date.addEventListener('change', load);
for (const button of metrics) {
  button.addEventListener('click', () => {
    metric = button.value;
    for (const item of metrics) item.setAttribute('aria-pressed', String(item === button));
    load();
  });
}
