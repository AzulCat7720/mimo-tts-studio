import { credentialHostAllowed, getSettings } from './config.js';
import { LIMITS } from './catalog.js';

export class MiMoError extends Error {
  constructor(message, { status = 500, code = 'upstream_error', detail = '' } = {}) {
    super(message);
    this.name = 'MiMoError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

function upstreamMessage(text) {
  if (!text) return '';
  try {
    const json = JSON.parse(text);
    return (
      json?.error?.message ||
      json?.message ||
      json?.error?.code ||
      json?.msg ||
      ''
    );
  } catch {
    return text.slice(0, 500);
  }
}

function mapHttpError(status, body) {
  const msg = upstreamMessage(body);
  if (status === 401 || status === 403) {
    return new MiMoError(
      msg || 'API Key 无效或没有该模型的权限，请到设置里检查 Key',
      { status: 401, code: 'auth_error', detail: msg },
    );
  }
  if (status === 429) {
    return new MiMoError(msg || '请求过于频繁或额度已用尽，请稍后再试', { status: 429, code: 'rate_limited', detail: msg });
  }
  if (status === 404) {
    return new MiMoError(
      msg || '接口地址不存在，请确认 Base URL（应以 /v1 结尾）',
      { status: 502, code: 'bad_base_url', detail: msg },
    );
  }
  if (status === 400) {
    return new MiMoError(msg || '请求参数不被接受（检查模型与音色是否匹配）', { status: 400, code: 'bad_request', detail: msg });
  }
  if (status >= 500) {
    return new MiMoError(msg || `上游服务异常（HTTP ${status}）`, { status: 502, code: 'upstream_5xx', detail: msg });
  }
  return new MiMoError(msg || `请求失败（HTTP ${status}）`, { status, code: 'http_error', detail: msg });
}

/**
 * 按官方规则组装请求体：
 * - 待合成文本必须在 assistant 消息里
 * - user 消息是可选的风格/音色描述
 * - 音色设计的 user 消息必填
 * - 音色克隆的 voice 是 data URL 形式的参考音频
 */
export function buildPayload({
  model,
  text,
  instruction = '',
  voice = 'mimo_default',
  voiceDataUrl = '',
  format = 'wav',
  stream = false,
  optimizeTextPreview = false,
}) {
  const trimmedText = String(text ?? '').trim();
  const style = String(instruction ?? '').trim();
  const audio = {};

  if (model === 'mimo-v2.5-tts-voicedesign') {
    if (!style) throw new MiMoError('音色设计模型需要填写音色描述', { status: 400, code: 'missing_description' });
    audio.format = stream ? 'pcm16' : 'wav';
    audio.optimize_text_preview = Boolean(optimizeTextPreview);
  } else if (model === 'mimo-v2.5-tts-voiceclone') {
    if (!voiceDataUrl) throw new MiMoError('音色克隆需要先上传或录制一段参考音频', { status: 400, code: 'missing_sample' });
    audio.format = stream ? 'pcm16' : 'wav';
    audio.voice = voiceDataUrl;
  } else {
    audio.format = stream ? 'pcm16' : 'wav';
    audio.voice = voice || 'mimo_default';
  }

  if (!trimmedText && !(model === 'mimo-v2.5-tts-voicedesign' && optimizeTextPreview)) {
    throw new MiMoError('请填写要合成的文本', { status: 400, code: 'missing_text' });
  }
  if (trimmedText.length > LIMITS.maxTextChars) {
    throw new MiMoError(`文本过长（${trimmedText.length} 字），单次上限 ${LIMITS.maxTextChars} 字`, {
      status: 400,
      code: 'text_too_long',
    });
  }

  const messages = [];
  if (model === 'mimo-v2.5-tts-voiceclone') {
    messages.push({ role: 'user', content: style });
  } else if (model === 'mimo-v2.5-tts-voicedesign') {
    messages.push({ role: 'user', content: style });
  } else if (style) {
    messages.push({ role: 'user', content: style });
  }
  if (trimmedText) messages.push({ role: 'assistant', content: trimmedText });

  return {
    model,
    messages,
    audio,
    ...(stream ? { stream: true } : {}),
  };
}

/** 给前端/日志看的请求预览：隐藏 Key（本来也不在 body 里）并截断超长 data URL。 */
export function previewPayload(payload) {
  const copy = JSON.parse(JSON.stringify(payload));
  if (copy.audio?.voice && typeof copy.audio.voice === 'string' && copy.audio.voice.startsWith('data:')) {
    const head = copy.audio.voice.slice(0, 32);
    copy.audio.voice = `${head}…(${Math.round(copy.audio.voice.length / 1024)} KB base64)`;
  }
  return copy;
}

function isOfficialHost(baseUrl) {
  try {
    return new URL(baseUrl).hostname.endsWith('xiaomimimo.com');
  } catch {
    return false;
  }
}

function authHeaders(apiKey, baseUrl) {
  const headers = { 'Content-Type': 'application/json', 'api-key': apiKey };
  // 官方接口用 api-key；兼容网关通常也认 Bearer，官方域名下不额外发以免网关误判
  if (!isOfficialHost(baseUrl)) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

function endpoint(baseUrl) {
  // 用 URL 拼路径，保留 baseUrl 自带的 query（例如 ?tenant=xxx）
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/chat/completions`;
  return url.toString();
}

function extractAudioData(message) {
  const audio = message?.audio;
  if (!audio) return '';
  if (typeof audio === 'string') return audio;
  if (typeof audio.data === 'string') return audio.data;
  if (typeof audio.url === 'string' && audio.url.startsWith('data:')) {
    return audio.url.slice(audio.url.indexOf(',') + 1);
  }
  return '';
}

/** 自己组合「外部取消 + 超时」，兼容 Node 18（没有 AbortSignal.any）。 */
function createAbort(externalSignal, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => {
    try {
      controller.abort();
    } catch {
      /* ignore */
    }
  };
  if (externalSignal) {
    if (externalSignal.aborted) onAbort();
    else externalSignal.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup() {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onAbort);
    },
  };
}

function mapFetchError(err, abort, settings) {
  if (abort.timedOut() || err?.name === 'TimeoutError') {
    return new MiMoError(`请求超时（${Math.round(settings.timeoutMs / 1000)} 秒），文本太长或网络不稳定`, {
      status: 504,
      code: 'timeout',
    });
  }
  if (err?.name === 'AbortError' || err?.name === 'canceled') {
    return new MiMoError('请求已取消', { status: 499, code: 'aborted' });
  }
  return new MiMoError(`无法连接 MiMo 接口：${err?.cause?.message || err?.message || err}`, {
    status: 502,
    code: 'network_error',
  });
}

async function postUpstream(payload, { stream = false, signal, timeoutMs } = {}) {
  const settings = getSettings();
  if (!settings.apiKey) {
    throw new MiMoError('还没有配置 API Key，请点右上角「设置」填写', { status: 400, code: 'no_api_key' });
  }
  if (!credentialHostAllowed(settings.baseUrl)) {
    let host = settings.baseUrl;
    try {
      host = new URL(settings.baseUrl).hostname;
    } catch {
      /* ignore */
    }
    throw new MiMoError(
      `出于安全考虑，API Key 不会发送到 ${host}。如确需使用，请设置环境变量 MIMO_ALLOWED_HOSTS=${host} 后重启。`,
      { status: 400, code: 'blocked_host' },
    );
  }
  const timeout = timeoutMs || (stream ? Math.max(settings.timeoutMs, 300000) : settings.timeoutMs);
  const abort = createAbort(signal, timeout);
  try {
    const res = await fetch(endpoint(settings.baseUrl), {
      method: 'POST',
      headers: { ...authHeaders(settings.apiKey, settings.baseUrl), ...(stream ? { Accept: 'text/event-stream' } : {}) },
      body: JSON.stringify(payload),
      signal: abort.signal,
    });
    return { res, abort, settings };
  } catch (err) {
    abort.cleanup();
    throw mapFetchError(err, abort, settings);
  }
}

/** 非流式：一次拿回完整音频（WAV base64）。 */
export async function requestOnce(payload, options = {}) {
  const { res, abort } = await postUpstream(payload, options);
  let settings;
  try {
    settings = getSettings();
    const raw = await res.text();
    if (!res.ok) throw mapHttpError(res.status, raw);
    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new MiMoError('上游返回的不是 JSON，可能被网关拦截了', { status: 502, code: 'bad_json', detail: raw.slice(0, 300) });
    }
    const message = json?.choices?.[0]?.message;
    const b64 = extractAudioData(message);
    if (!b64) {
      const hint = message?.content || json?.error?.message || '';
      throw new MiMoError(
        hint ? `上游没有返回音频：${String(hint).slice(0, 300)}` : '上游没有返回音频数据（检查模型与 voice 参数是否匹配）',
        { status: 502, code: 'no_audio' },
      );
    }
    const buffer = Buffer.from(b64, 'base64');
    if (!buffer.length) throw new MiMoError('返回的音频为空', { status: 502, code: 'empty_audio' });
    return { buffer, mime: 'audio/wav' };
  } catch (err) {
    if (err instanceof MiMoError) throw err;
    throw mapFetchError(err, abort, settings || getSettings());
  } finally {
    abort.cleanup();
  }
}

/**
 * 流式：解析上游 SSE，把每块 pcm16 base64 通过 onChunk 回调交给调用方，
 * 同时累积成完整 PCM 以便落盘。options.signal 用于客户端断开时取消上游请求。
 */
export async function requestStream(payload, onChunk, options = {}) {
  const { res, abort, settings } = await postUpstream({ ...payload, stream: true }, { ...options, stream: true });
  const MAX_STREAM_BYTES = 200 * 1024 * 1024;
  try {
    if (!res.ok) {
      const raw = await res.text();
      throw mapHttpError(res.status, raw);
    }
    if (!res.body) throw new MiMoError('上游没有返回流式响应体', { status: 502, code: 'no_body' });

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const chunks = [];
    let pending = '';
    let bytes = 0;
    let events = 0;
    let errorEvent = null;

    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) return;
      const data = trimmed.slice(5).trim();
      if (!data || data === '[DONE]') return;
      let json;
      try {
        json = JSON.parse(data);
      } catch {
        return;
      }
      if (json?.error) {
        errorEvent = new MiMoError(json.error.message || '上游返回错误', { status: 502, code: 'stream_error' });
        return;
      }
      const delta = json?.choices?.[0]?.delta;
      const message = json?.choices?.[0]?.message;
      const b64 = extractAudioData(delta) || extractAudioData(message);
      if (!b64) return;
      const buf = Buffer.from(b64, 'base64');
      if (!buf.length) return;
      bytes += buf.length;
      if (bytes > MAX_STREAM_BYTES) {
        errorEvent = new MiMoError('流式音频超过 200MB，已中止', { status: 413, code: 'audio_too_large' });
        return;
      }
      chunks.push(buf);
      events += 1;
      try {
        onChunk?.(b64, events);
      } catch {
        /* 客户端断开不应影响落盘 */
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      pending = pending.replace(/\r\n/g, '\n');
      let idx;
      while ((idx = pending.indexOf('\n\n')) !== -1) {
        const block = pending.slice(0, idx);
        pending = pending.slice(idx + 2);
        for (const line of block.split('\n')) handleLine(line);
      }
    }
    if (pending.trim()) {
      for (const line of pending.split('\n')) handleLine(line);
    }

    if (errorEvent) throw errorEvent;
    if (!bytes) throw new MiMoError('流式响应里没有音频数据', { status: 502, code: 'no_audio' });
    return { pcm: Buffer.concat(chunks), bytes, events, sampleRate: 24000 };
  } catch (err) {
    if (err instanceof MiMoError) throw err;
    throw mapFetchError(err, abort, settings);
  } finally {
    abort.cleanup();
    try {
      const pendingCancel = res.body?.cancel?.();
      if (pendingCancel && typeof pendingCancel.catch === 'function') pendingCancel.catch(() => {});
    } catch {
      /* ignore */
    }
  }
}
