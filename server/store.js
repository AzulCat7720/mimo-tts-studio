import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  AUDIO_DIR,
  SAMPLE_DIR,
  HISTORY_FILE,
  SAMPLES_FILE,
  ensureDirs,
  readJson,
  writeJson,
} from './config.js';

const MAX_HISTORY = 200;
const MAX_SAMPLES = 50;

export function newId(prefix = '') {
  const stamp = Date.now().toString(36);
  const rand = crypto.randomBytes(3).toString('hex');
  return `${prefix}${stamp}-${rand}`;
}

export function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

/* ------------------------------- 历史 / 缓存 ------------------------------- */

export function listHistory() {
  const items = readJson(HISTORY_FILE, []);
  return Array.isArray(items) ? items : [];
}

export function getHistory(id) {
  return listHistory().find((item) => item.id === id) || null;
}

function removeAudioFile(fileName) {
  if (!fileName) return;
  try {
    fs.rmSync(path.join(AUDIO_DIR, path.basename(fileName)), { force: true });
  } catch {
    /* ignore */
  }
}

function persistHistory(items) {
  const kept = items.slice(0, MAX_HISTORY);
  // 被淘汰的记录要把音频一起删掉，否则磁盘只增不减
  for (const extra of items.slice(MAX_HISTORY)) removeAudioFile(extra.file);
  writeJson(HISTORY_FILE, kept, 0o600);
}

export function addHistory(entry) {
  const items = listHistory().filter((item) => item.id !== entry.id);
  items.unshift(entry);
  persistHistory(items);
  return entry;
}


export function deleteHistory(id) {
  const items = listHistory();
  const target = items.find((item) => item.id === id);
  if (!target) return false;
  persistHistory(items.filter((item) => item.id !== id));
  if (target.file) {
    try {
      fs.rmSync(path.join(AUDIO_DIR, path.basename(target.file)), { force: true });
    } catch {
      /* ignore */
    }
  }
  return true;
}

export function clearHistory() {
  for (const item of listHistory()) {
    if (item.file) {
      try {
        fs.rmSync(path.join(AUDIO_DIR, path.basename(item.file)), { force: true });
      } catch {
        /* ignore */
      }
    }
  }
  persistHistory([]);
}

/** 同一份请求内容命中历史记录时直接复用（省一次调用）。 */
export function findCached(hash) {
  if (!hash) return null;
  const item = listHistory().find((entry) => entry.hash === hash);
  if (!item?.file) return null;
  return fs.existsSync(path.join(AUDIO_DIR, item.file)) ? item : null;
}

export function audioFilePath(fileName) {
  const safe = path.basename(String(fileName || ''));
  if (!/^[a-z0-9-]+\.(wav|mp3)$/i.test(safe)) return null;
  return path.join(AUDIO_DIR, safe);
}

export function saveAudioFile(id, ext, buffer) {
  ensureDirs();
  const fileName = `${id}.${ext}`;
  fs.writeFileSync(path.join(AUDIO_DIR, fileName), buffer, { mode: 0o600 });
  return fileName;
}

/* --------------------------------- 参考音频 -------------------------------- */

export function listSamples() {
  const items = readJson(SAMPLES_FILE, []);
  return Array.isArray(items) ? items : [];
}

function persistSamples(items) {
  const kept = items.slice(0, MAX_SAMPLES);
  for (const extra of items.slice(MAX_SAMPLES)) {
    try {
      fs.rmSync(path.join(SAMPLE_DIR, `${extra.id}.wav`), { force: true });
    } catch {
      /* ignore */
    }
  }
  writeJson(SAMPLES_FILE, kept, 0o600);
}

export function getSample(id) {
  return listSamples().find((item) => item.id === id) || null;
}

export function addSample({ name, wav, duration, sourceExt }) {
  ensureDirs();
  const id = newId('s-');
  const fileName = `${id}.wav`;
  fs.writeFileSync(path.join(SAMPLE_DIR, fileName), wav, { mode: 0o600 });
  const entry = {
    id,
    name: String(name || '未命名参考音频').slice(0, 80),
    createdAt: new Date().toISOString(),
    duration: duration ? Math.round(duration * 100) / 100 : null,
    bytes: wav.length,
    sourceExt: String(sourceExt || 'wav'),
  };
  const items = listSamples();
  items.unshift(entry);
  persistSamples(items);
  return entry;
}

export function sampleDataUrl(id) {
  const entry = getSample(id);
  if (!entry) return '';
  const file = path.join(SAMPLE_DIR, `${entry.id}.wav`);
  if (!fs.existsSync(file)) return '';
  return `data:audio/wav;base64,${fs.readFileSync(file).toString('base64')}`;
}

export function deleteSample(id) {
  const items = listSamples();
  const target = items.find((item) => item.id === id);
  if (!target) return false;
  persistSamples(items.filter((item) => item.id !== id));
  try {
    fs.rmSync(path.join(SAMPLE_DIR, `${target.id}.wav`), { force: true });
  } catch {
    /* ignore */
  }
  return true;
}

