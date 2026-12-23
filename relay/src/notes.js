'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { LIMITS } = require('./protocol');

/**
 * 管理员给成员 id 写的备注。按 id 存，服务端持久化到一个小 JSON 文件：
 * 换设备/换浏览器打开工作台也能看到，离线成员的备注也留着。
 *
 * 存储位置默认 relay/data/notes.json（可用 RELAY_NOTES_FILE 覆盖），
 * 文件不进 git；写入先写临时文件再 rename，避免写一半断电留下半截 JSON。
 */

const MAX_NOTE = 120;
const DEFAULT_FILE = path.resolve(process.env.RELAY_NOTES_FILE || path.join(__dirname, '..', 'data', 'notes.json'));

/** 备注文本归一化：控制字符换成空格、压掉多余空白；长度由调用方校验。 */
function cleanNote(raw) {
  return String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

function cleanId(raw) {
  return typeof raw === 'string' ? raw.trim().slice(0, LIMITS.id) : '';
}

function createNoteStore({ file = DEFAULT_FILE, maxNote = MAX_NOTE, warn = console.warn } = {}) {
  /** id -> { note, updatedAt }，只存非空备注。 */
  let notes = new Map();

  function load() {
    notes = new Map();
    if (!file) return;
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') warn(`读取备注文件失败（${file}）：${error.message}`);
      return;
    }
    try {
      const data = JSON.parse(raw);
      // 兼容两种形状：{ notes: { id: {note, updatedAt} } } 和直接的 { id: {...} }
      const source = data && typeof data === 'object' && data.notes && typeof data.notes === 'object'
        ? data.notes : data;
      if (!source || typeof source !== 'object' || Array.isArray(source)) return;
      for (const [rawId, entry] of Object.entries(source)) {
        const id = cleanId(rawId);
        const text = typeof entry === 'string' ? entry : entry?.note;
        if (!id || typeof text !== 'string') continue;
        const cleaned = cleanNote(text).slice(0, maxNote);
        if (!cleaned) continue;
        const updatedAt = Number(entry?.updatedAt);
        notes.set(id, { note: cleaned, updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0 });
      }
    } catch (error) {
      warn(`解析备注文件失败（${file}）：${error.message}`);
    }
  }

  function save() {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const payload = {
      version: 1,
      notes: Object.fromEntries([...notes.entries()].sort(([a], [b]) => a.localeCompare(b))),
    };
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n');
    fs.renameSync(tmp, file);
  }

  function all() {
    return Object.fromEntries([...notes.entries()].map(([id, entry]) => [id, { ...entry }]));
  }

  /**
   * 写备注。note 为空（或只有空白）= 删除该 id 的备注。
   * 返回 { ok, id, note, changed } 或 { ok: false, error }（校验/落盘失败时不改内存）。
   */
  function set(rawId, rawNote) {
    const id = cleanId(rawId);
    if (!id) return { ok: false, error: '缺少 id' };
    const note = cleanNote(rawNote);
    if (note.length > maxNote) return { ok: false, error: `备注最多 ${maxNote} 字` };
    const previous = notes.get(id);
    if ((previous?.note ?? '') === note) return { ok: true, id, note, changed: false };
    if (note) notes.set(id, { note, updatedAt: Date.now() });
    else notes.delete(id);
    try {
      save();
    } catch (error) {
      if (previous) notes.set(id, previous);
      else notes.delete(id);
      return { ok: false, error: `保存备注失败：${error.message}` };
    }
    return { ok: true, id, note, changed: true };
  }

  load();
  return { file, maxNote, all, set, reload: load };
}

module.exports = { MAX_NOTE, DEFAULT_FILE, cleanNote, createNoteStore };
