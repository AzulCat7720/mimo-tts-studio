import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PUBLIC_DIR = path.join(ROOT, 'public');
export const DATA_DIR = process.env.MIMO_DATA_DIR
  ? path.resolve(process.env.MIMO_DATA_DIR)
  : path.join(ROOT, 'data');

export const AUDIO_DIR = path.join(DATA_DIR, 'audio');
export const SAMPLE_DIR = path.join(DATA_DIR, 'samples');
export const TMP_DIR = path.join(DATA_DIR, 'tmp');
export const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
export const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
export const SAMPLES_FILE = path.join(DATA_DIR, 'samples.json');

export const DEFAULT_BASE_URL = 'https://api.xiaomimimo.com/v1';

/** 读取项目根目录的 .env（不覆盖已存在的进程环境变量）。 */
function loadDotEnv() {
  const envFile = path.join(ROOT, '.env');
  if (!fs.existsSync(envFile)) return;
  let text = '';
  try {
    text = fs.readFileSync(envFile, 'utf8');
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const key = m[1];
    let value = m[2];
    const quoted = /^(['"]).*\1$/.test(value);
    if (quoted) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadDotEnv();

export function ensureDirs() {
  for (const dir of [DATA_DIR, AUDIO_DIR, SAMPLE_DIR, TMP_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/** 原子写 JSON，避免中断时留下半个文件。 */
export function writeJson(file, value, mode = 0o644) {
  ensureDirs();
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, mode);
  } catch {
    /* 某些文件系统不支持，忽略 */
  }
}

function normalizeBaseUrl(input) {
  const raw = String(input || '').trim();
  if (!raw) return DEFAULT_BASE_URL;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('接口地址不是合法的 URL');
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error('接口地址必须以 http:// 或 https:// 开头');
  // 用 URL 对象拼装，保留 query，避免 ?token=abc 被接上 /v1 拼坏
  url.hash = '';
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  if (!/\/v\d+$/.test(url.pathname)) url.pathname = `${url.pathname}/v1`.replace(/\/{2,}/g, '/');
  return url.toString().replace(/\/$/, '');
}

export function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

/**
 * 只把 Key 发给小米官方域名或本机地址；其他网关必须显式加入 MIMO_ALLOWED_HOSTS。
 * 这是防止「baseUrl 被改到攻击者服务器」时静默泄露 Key 的最后一道闸。
 */
export function credentialHostAllowed(baseUrl) {
  let hostname;
  try {
    hostname = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (isLoopbackHost(hostname)) return true;
  if (hostname === 'xiaomimimo.com' || hostname.endsWith('.xiaomimimo.com')) return true;
  const extra = (process.env.MIMO_ALLOWED_HOSTS || '')
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  return extra.some((entry) => hostname === entry || hostname.endsWith(`.${entry}`));
}

export function getSettings() {
  const saved = readJson(CONFIG_FILE, {}) || {};
  const envKey = (process.env.MIMO_API_KEY || '').trim();
  const savedKey = typeof saved.apiKey === 'string' ? saved.apiKey.trim() : '';
  const apiKey = savedKey || envKey;
  let baseUrl = DEFAULT_BASE_URL;
  try {
    baseUrl = normalizeBaseUrl(saved.baseUrl || process.env.MIMO_API_BASE_URL || DEFAULT_BASE_URL);
  } catch {
    console.warn('[config] baseUrl 不合法，已回退到默认地址');
  }
  return {
    apiKey,
    apiKeySource: savedKey ? 'config' : envKey ? 'env' : 'none',
    baseUrl,
    timeoutMs: Number(process.env.MIMO_TIMEOUT_MS || 180000),
    host: process.env.HOST || '127.0.0.1',
    port: Number(process.env.PORT || 7788),
  };
}

export function saveSettings({ apiKey, baseUrl, clearApiKey }) {
  const prev = readJson(CONFIG_FILE, {}) || {};
  const normalized = normalizeBaseUrl(baseUrl || prev.baseUrl || process.env.MIMO_API_BASE_URL || DEFAULT_BASE_URL);
  if (!credentialHostAllowed(normalized)) {
    const host = new URL(normalized).hostname;
    throw new Error(
      `出于安全考虑，API Key 只会发送给小米官方域名或本机地址。如确实需要访问 ${host}，请设置环境变量 MIMO_ALLOWED_HOSTS=${host} 后重启。`,
    );
  }
  const next = { baseUrl: normalized };
  if (clearApiKey) {
    delete next.apiKey;
  } else if (typeof apiKey === 'string' && apiKey.trim()) {
    next.apiKey = apiKey.trim();
  } else if (prev.apiKey) {
    next.apiKey = prev.apiKey;
  }
  writeJson(CONFIG_FILE, next, 0o600);
  return getSettings();
}

/** 给前端看的脱敏信息，永不回传完整 Key。 */
export function publicSettings() {
  const s = getSettings();
  const key = s.apiKey;
  return {
    configured: Boolean(key),
    baseUrl: s.baseUrl,
    apiKeySource: s.apiKeySource,
    keyMasked: key ? `${key.slice(0, 3)}…${key.slice(-4)}` : '',
    host: s.host,
    port: s.port,
  };
}
