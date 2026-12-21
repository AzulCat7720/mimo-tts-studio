import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AUDIO_DIR,
  PUBLIC_DIR,
  SAMPLE_DIR,
  ensureDirs,
  getSettings,
  publicSettings,
  saveSettings,
} from './config.js';
import { INLINE_TAGS, INSTRUCTION_PRESETS, LIMITS, MODELS, SAMPLE_TEXT, VOICES, VOICE_DESIGN_PRESETS } from './catalog.js';
import { MiMoError, buildPayload, previewPayload, requestOnce, requestStream } from './mimo.js';
import { audioDuration, concatWavs, normalizeSample, probeCapabilities, toMp3 } from './audio.js';
import { pcm16ToWav } from './wav.js';
import {
  addHistory,
  addSample,
  audioFilePath,
  clearHistory,
  deleteHistory,
  deleteSample,
  findCached,
  getHistory,
  getSample,
  listHistory,
  listSamples,
  newId,
  sampleDataUrl,
  saveAudioFile,
  sha256,
} from './store.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
};

const MODEL_NAME = new Map(MODELS.map((m) => [m.id, m.name]));
const VOICE_NAME = new Map(VOICES.map((v) => [v.id, v.name]));

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, err) {
  const isKnown = err instanceof MiMoError;
  const status = isKnown ? err.status : 500;
  if (!isKnown) console.error('[error]', err);
  sendJson(res, status, {
    ok: false,
    error: {
      message: isKnown ? err.message : '服务器内部错误，请查看终端日志',
      code: isKnown ? err.code : 'internal_error',
      detail: isKnown ? err.detail : '',
    },
  });
}

function readBody(req, limit = LIMITS.maxBodyBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      req.removeListener('data', onData);
      // 不再 destroy：继续把剩余字节读掉，客户端才能收到 413
      req.resume();
      reject(err);
    };
    const onData = (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        fail(new MiMoError('请求体过大（上限 32MB）', { status: 413, code: 'payload_too_large' }));
        return;
      }
      chunks.push(chunk);
    };
    req.on('data', onData);
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => fail(err));
  });
}

async function readJsonBody(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw new MiMoError('请求体不是合法 JSON', { status: 400, code: 'bad_json' });
  }
}

/* --------------------------------- 静态文件 -------------------------------- */

function serveStatic(res, pathname, req) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  if (rel.startsWith('/static/')) rel = rel.slice('/static'.length);
  let decoded;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    return sendJson(res, 400, { ok: false, error: { message: 'Bad request' } });
  }
  const target = path.join(PUBLIC_DIR, path.normalize(decoded));
  if (!target.startsWith(PUBLIC_DIR)) return sendJson(res, 403, { ok: false, error: { message: 'Forbidden' } });
  let stat;
  try {
    stat = fs.statSync(target);
  } catch {
    return sendJson(res, 404, { ok: false, error: { message: 'Not found' } });
  }
  if (stat.isDirectory()) return sendJson(res, 404, { ok: false, error: { message: 'Not found' } });
  const ext = path.extname(target).toLowerCase();
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
  if (ext === '.html') {
    headers['X-Frame-Options'] = 'DENY';
    headers['Content-Security-Policy'] =
      "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'";
  }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(target);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

/* --------------------------------- 音频文件 -------------------------------- */

function serveMediaFile(req, res, file, mimeOverride = '') {
  if (!file || !fs.existsSync(file)) {
    return sendJson(res, 404, { ok: false, error: { message: '音频不存在' } });
  }
  const stat = fs.statSync(file);
  const ext = path.extname(file).toLowerCase();
  const baseHeaders = {
    'Content-Type': mimeOverride || MIME[ext] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
  };
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    const invalid = () => {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${stat.size}`, 'Content-Length': 0 });
      res.end();
    };
    if (!m || (m[1] === '' && m[2] === '')) return invalid();
    let start;
    let end;
    if (m[1] === '') {
      const suffix = Number(m[2]);
      if (!Number.isFinite(suffix) || suffix <= 0) return invalid();
      start = Math.max(0, stat.size - suffix);
      end = stat.size - 1;
    } else {
      start = Number(m[1]);
      end = m[2] === '' ? stat.size - 1 : Math.min(Number(m[2]), stat.size - 1);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) return invalid();
    }
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Content-Length': end - start + 1,
    });
    const part = fs.createReadStream(file, { start, end });
    part.on('error', () => res.destroy());
    part.pipe(res);
    return;
  }
  res.writeHead(200, { ...baseHeaders, 'Content-Length': stat.size });
  const whole = fs.createReadStream(file);
  whole.on('error', () => res.destroy());
  whole.pipe(res);
}

function serveAudio(req, res, fileName) {
  serveMediaFile(req, res, audioFilePath(fileName));
}

/* --------------------------------- 合成流程 -------------------------------- */

/**
 * 按句号/问号/换行切成不超过 max 字的段。
 * - 开头的整体风格标签（如 (唱歌)、(东北话)）会在每一段重建，否则分段后风格只作用在第一段
 * - 按 Unicode 码点切，避免切开 emoji 的代理对
 * - 保留段内换行
 */
export function splitText(text, max = LIMITS.segmentChars) {
  const source = String(text ?? '');
  const leadMatch = source.match(/^\s*((?:[（(\[][^）)\]\n]{1,16}[）)\]])+)/);
  const leading = leadMatch ? leadMatch[1] : '';
  const body = leading ? source.slice(leadMatch[0].length) : source;

  const chars = Array.from(body);
  const pieces = [];
  let buf = '';
  for (const ch of chars) {
    buf += ch;
    if (/[。！？!?；;…\n]/.test(ch)) {
      pieces.push(buf);
      buf = '';
    }
  }
  if (buf) pieces.push(buf);

  const out = [];
  let cur = '';
  const len = (value) => Array.from(value).length;
  for (const piece of pieces) {
    if (len(piece) > max) {
      if (cur.trim()) out.push(cur);
      cur = '';
      const arr = Array.from(piece);
      for (let i = 0; i < arr.length; i += max) out.push(arr.slice(i, i + max).join(''));
      continue;
    }
    if (len(cur + piece) > max) {
      if (cur.trim()) out.push(cur);
      cur = piece;
    } else {
      cur += piece;
    }
  }
  if (cur.trim()) out.push(cur);
  return out
    .map((segment) => segment.trim())
    .filter(Boolean)
    .map((segment) => (leading ? `${leading}${segment}` : segment));
}

function parseDataUrl(dataUrl) {
  // 浏览器录音生成的数据 URL 可能带参数，例如 data:audio/webm;codecs=opus;base64,...
  const m = /^data:([^,]+?);base64,(.*)$/s.exec(String(dataUrl || ''));
  if (!m) throw new MiMoError('参考音频格式不正确（需要 data URL）', { status: 400, code: 'bad_sample' });
  const mime = m[1].split(';')[0].trim().toLowerCase();
  if (!mime) throw new MiMoError('参考音频格式不正确（需要 data URL）', { status: 400, code: 'bad_sample' });
  return { mime, buffer: Buffer.from(m[2], 'base64') };
}

function extFromMime(mime) {
  const map = {
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/wave': 'wav',
    'audio/webm': 'webm',
    'audio/ogg': 'ogg',
    'audio/mp4': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/aac': 'aac',
    'audio/flac': 'flac',
  };
  return map[mime.split(';')[0].trim()] || 'bin';
}

function resolveVoiceContext(body) {
  if (body.text != null && typeof body.text !== 'string') {
    throw new MiMoError('text 必须是字符串', { status: 400, code: 'bad_text' });
  }
  if (body.instruction != null && typeof body.instruction !== 'string') {
    throw new MiMoError('instruction 必须是字符串', { status: 400, code: 'bad_instruction' });
  }
  const instruction = String(body.instruction || '').trim();
  if (Array.from(instruction).length > LIMITS.maxInstructionChars) {
    throw new MiMoError(`风格/音色描述过长（上限 ${LIMITS.maxInstructionChars} 字）`, {
      status: 400,
      code: 'instruction_too_long',
    });
  }
  const model = String(body.model || 'mimo-v2.5-tts');
  if (!MODEL_NAME.has(model)) {
    throw new MiMoError(`未知模型：${model}`, { status: 400, code: 'bad_model' });
  }
  const voice = body.voice == null || body.voice === '' ? 'mimo_default' : body.voice;
  if (typeof voice !== 'string' || Array.from(voice).length > 40 || /[\u0000-\u001f]/.test(voice)) {
    throw new MiMoError('voice 参数不合法', { status: 400, code: 'bad_voice' });
  }
  const sampleId = body.sampleId ? String(body.sampleId) : '';
  let voiceDataUrl = '';
  let sample = null;
  if (model === 'mimo-v2.5-tts-voiceclone') {
    if (!sampleId) throw new MiMoError('音色克隆需要先选择或上传一段参考音频', { status: 400, code: 'missing_sample' });
    sample = getSample(sampleId);
    if (!sample) throw new MiMoError('参考音频已不存在，请重新上传', { status: 400, code: 'sample_not_found' });
    voiceDataUrl = sampleDataUrl(sampleId);
    if (!voiceDataUrl) throw new MiMoError('参考音频文件丢失，请重新上传', { status: 400, code: 'sample_missing_file' });
  }
  return {
    model,
    voice: model === 'mimo-v2.5-tts' ? voice : '',
    sample,
    voiceDataUrl,
    instruction,
    optimizeTextPreview: Boolean(body.optimizeTextPreview),
  };
}

function basePayload(ctx, text, stream = false) {
  return buildPayload({
    model: ctx.model,
    text,
    instruction: ctx.instruction,
    voice: ctx.voice,
    voiceDataUrl: ctx.voiceDataUrl,
    stream,
    optimizeTextPreview: ctx.optimizeTextPreview,
  });
}

function voiceLabelFor(ctx) {
  if (ctx.model === 'mimo-v2.5-tts') return VOICE_NAME.get(ctx.voice) || ctx.voice || '默认音色';
  if (ctx.model === 'mimo-v2.5-tts-voiceclone') return ctx.sample?.name ? `克隆 · ${ctx.sample.name}` : '音色克隆';
  return '文本设计音色';
}

async function persistResult({ ctx, body, buffer, ext, segments, hash, requests }) {
  const caps = await probeCapabilities();
  const format = ext;
  const duration = await audioDuration(buffer, ext);
  const id = newId();
  const file = saveAudioFile(id, ext, buffer);
  const text = String(body.text || '');
  const requestList = Array.isArray(requests) ? requests : [];
  const entry = {
    id,
    createdAt: new Date().toISOString(),
    model: ctx.model,
    modelName: MODEL_NAME.get(ctx.model) || ctx.model,
    voice: ctx.voice,
    voiceLabel: voiceLabelFor(ctx),
    sampleId: ctx.sample?.id || '',
    sampleName: ctx.sample?.name || '',
    text,
    instruction: ctx.instruction,
    format,
    ext,
    duration: duration ? Math.round(duration * 100) / 100 : null,
    bytes: buffer.length,
    file,
    segments: segments || 1,
    hash,
    request: requestList.length === 1 ? requestList[0] : requestList[requestList.length - 1],
    requests: requestList,
  };
  addHistory(entry);
  return {
    ok: true,
    cached: false,
    id: entry.id,
    url: `/api/audio/${file}`,
    file,
    duration: entry.duration,
    bytes: entry.bytes,
    format,
    segments: entry.segments,
    voiceLabel: entry.voiceLabel,
    model: entry.model,
    request: entry.request,
    requests: requestList,
    ffmpeg: caps.ffmpeg,
  };
}

function normalizeRequestFormat(value) {
  if (value == null || value === '') return 'wav';
  if (value !== 'wav' && value !== 'mp3') {
    throw new MiMoError('输出格式只支持 wav 或 mp3', { status: 400, code: 'bad_format' });
  }
  return value;
}

async function handleTts(req, res) {
  const body = await readJsonBody(req);
  const ctx = resolveVoiceContext(body);
  const text = body.text == null ? '' : body.text;
  const totalChars = Array.from(String(text).trim()).length;
  if (totalChars > LIMITS.maxTextChars) {
    throw new MiMoError(`文本过长（${totalChars} 字），单次上限 ${LIMITS.maxTextChars} 字`, {
      status: 400,
      code: 'text_too_long',
    });
  }
  const requestedFormat = normalizeRequestFormat(body.format);
  const caps = await probeCapabilities();
  if (requestedFormat === 'mp3' && !caps.mp3) {
    throw new MiMoError('当前环境不支持 MP3 导出，请选择 WAV', { status: 400, code: 'no_mp3' });
  }
  const useCache = body.useCache !== false;
  const wantSplit = body.splitLongText !== false && Array.from(text).length > LIMITS.segmentChars && caps.ffmpeg;
  const segments = wantSplit ? splitText(text, LIMITS.segmentChars) : [String(text).trim()];
  if (!segments.length) throw new MiMoError('请填写要合成的文本', { status: 400, code: 'missing_text' });

  // 每段的请求体只构造一次：既用于发请求，也用于缓存 hash 和「请求 JSON」展示
  const payloads = segments.map((segment) => basePayload(ctx, segment, false));
  const hash = useCache ? sha256(JSON.stringify({ payloads, format: requestedFormat })) : '';
  if (useCache) {
    const hit = findCached(hash);
    if (hit) {
      return sendJson(res, 200, {
        ok: true,
        cached: true,
        id: hit.id,
        url: `/api/audio/${hit.file}`,
        file: hit.file,
        duration: hit.duration,
        bytes: hit.bytes,
        format: hit.ext,
        segments: hit.segments,
        voiceLabel: hit.voiceLabel,
        model: hit.model,
        createdAt: hit.createdAt,
        request: hit.request,
        requests: hit.requests || (hit.request ? [hit.request] : []),
      });
    }
  }

  const ac = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) ac.abort();
  };
  res.on('close', onClose);
  try {
    const buffers = [];
    for (const payload of payloads) {
      if (ac.signal.aborted) throw new MiMoError('客户端已断开，已取消合成', { status: 499, code: 'aborted' });
      const { buffer } = await requestOnce(payload, { signal: ac.signal });
      buffers.push(buffer);
    }
    if (ac.signal.aborted) return;
    const wavBuffer = buffers.length === 1 ? buffers[0] : await concatWavs(buffers);
    let ext = 'wav';
    let finalBuffer = wavBuffer;
    if (requestedFormat === 'mp3') {
      finalBuffer = await toMp3(wavBuffer);
      ext = 'mp3';
    }
    const result = await persistResult({
      ctx,
      body,
      buffer: finalBuffer,
      ext,
      segments: segments.length,
      hash,
      requests: payloads.map(previewPayload),
    });
    sendJson(res, 200, result);
  } finally {
    res.removeListener('close', onClose);
  }
}

async function handleTtsStream(req, res) {
  const body = await readJsonBody(req);
  const ctx = resolveVoiceContext(body);
  const text = String(body.text ?? '').trim();
  const totalChars = Array.from(text).length;
  if (totalChars > LIMITS.maxTextChars) {
    throw new MiMoError(`文本过长（${totalChars} 字），流式单次上限 ${LIMITS.maxTextChars} 字`, {
      status: 400,
      code: 'text_too_long',
    });
  }
  const requestedFormat = normalizeRequestFormat(body.format);
  const caps = await probeCapabilities();
  const payload = basePayload(ctx, text, true);
  const useCache = body.useCache !== false;
  const hashPayload = basePayload(ctx, text, false);
  const hash = useCache ? sha256(JSON.stringify({ payloads: [hashPayload], format: requestedFormat })) : '';

  res.on('error', () => { /* 客户端断开 */ });
  req.on('error', () => { /* 客户端断开 */ });
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const send = (event, data) => {
    if (res.writableEnded || res.destroyed) return;
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      /* 客户端已断开 */
    }
  };

  const started = Date.now();
  const ac = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) ac.abort();
  });

  // 命中缓存时不需要再走流式，直接把已有文件交给前端
  if (useCache) {
    const hit = findCached(hash);
    if (hit) {
      send('meta', { model: ctx.model, request: previewPayload(payload), sampleRate: 24000, cached: true });
      send('done', {
        ok: true,
        cached: true,
        id: hit.id,
        url: `/api/audio/${hit.file}`,
        file: hit.file,
        duration: hit.duration,
        bytes: hit.bytes,
        format: hit.ext,
        segments: hit.segments,
        voiceLabel: hit.voiceLabel,
        model: hit.model,
        request: hit.request,
        requests: hit.requests || (hit.request ? [hit.request] : []),
        chunks: 0,
        streamedBytes: 0,
        elapsedMs: 0,
        note: '命中缓存，直接使用已经生成过的音频',
      });
      res.end();
      return;
    }
  }

  send('meta', { model: ctx.model, request: previewPayload(payload), sampleRate: 24000 });

  try {
    const { pcm, bytes, events } = await requestStream(
      payload,
      (b64, index) => send('chunk', { b64, index }),
      { signal: ac.signal },
    );
    if (ac.signal.aborted) return;
    const wav = pcm16ToWav(pcm, 24000, 1);
    let ext = 'wav';
    let buffer = wav;
    if (requestedFormat === 'mp3' && caps.mp3) {
      buffer = await toMp3(wav);
      ext = 'mp3';
    }
    const result = await persistResult({
      ctx,
      body,
      buffer,
      ext,
      segments: 1,
      hash,
      requests: [previewPayload(payload)],
    });
    send('done', {
      ...result,
      streamedBytes: bytes,
      chunks: events,
      elapsedMs: Date.now() - started,
      note: requestedFormat === 'mp3' && !caps.mp3 ? '本机缺少 MP3 编码器，已保存为 WAV' : '',
    });
  } catch (err) {
    if (ac.signal.aborted || err?.code === 'aborted') return;
    const status = err instanceof MiMoError ? err.status : 500;
    if (!(err instanceof MiMoError)) console.error('[stream error]', err);
    send('error', {
      message: err instanceof MiMoError ? err.message : '流式合成失败',
      code: err?.code || 'stream_error',
      status,
    });
  } finally {
    if (!res.writableEnded) res.end();
  }
}

/* --------------------------------- 参考音频 -------------------------------- */

async function handleSampleUpload(req, res) {
  const body = await readJsonBody(req);
  if (!body.dataUrl) throw new MiMoError('缺少音频数据', { status: 400, code: 'missing_audio' });
  const { mime, buffer } = parseDataUrl(body.dataUrl);
  if (!buffer.length) throw new MiMoError('音频内容为空', { status: 400, code: 'empty_audio' });
  if (buffer.length > LIMITS.maxUploadBytes) {
    throw new MiMoError('音频文件过大（上限 32MB）', { status: 413, code: 'too_large' });
  }
  const sourceExt = extFromMime(mime);
  if (!['mp3', 'wav', 'webm', 'ogg', 'm4a', 'aac', 'flac'].includes(sourceExt)) {
    throw new MiMoError(`不支持的音频格式：${mime}`, { status: 400, code: 'bad_format' });
  }
  const start = body.start === '' || body.start == null ? 0 : Number(body.start);
  const end = body.end === '' || body.end == null ? undefined : Number(body.end);
  if (!Number.isFinite(start) || start < 0) throw new MiMoError('截取起点必须是不小于 0 的秒数', { status: 400, code: 'bad_trim' });
  if (end != null && (!Number.isFinite(end) || end <= start)) {
    throw new MiMoError('截取终点必须大于起点', { status: 400, code: 'bad_trim' });
  }
  let normalized;
  try {
    normalized = await normalizeSample(buffer, sourceExt, { start, end });
  } catch (err) {
    console.error('[sample]', err?.message || err);
    throw new MiMoError('参考音频处理失败：请确认文件是完整的 mp3/wav 录音，或换一段更短的片段', {
      status: 400,
      code: 'sample_decode_failed',
    });
  }
  const { wav, duration } = normalized;
  if (duration != null && duration < 1) {
    throw new MiMoError('截取后的音频不足 1 秒，请调整截取范围', { status: 400, code: 'too_short' });
  }
  const base64Size = Math.ceil(wav.length / 3) * 4;
  if (base64Size > LIMITS.maxSampleBase64) {
    const maxSec = Math.floor((LIMITS.maxSampleBase64 * 3) / 4 / (24000 * 2));
    throw new MiMoError(
      `参考音频转换后仍有 ${(base64Size / 1024 / 1024).toFixed(1)}MB（base64），超过接口 10MB 上限。请截取更短的片段（约 ${maxSec} 秒以内）。`,
      { status: 400, code: 'sample_too_large' },
    );
  }
  const sample = addSample({
    name: body.name || `参考音频 ${new Date().toLocaleTimeString('zh-CN')}`,
    wav,
    duration,
    sourceExt,
  });
  sendJson(res, 200, { ok: true, sample });
}

/* ------------------------------ 本机访问保护 ------------------------------ */

function clientHostName(req) {
  const host = String(req.headers.host || '');
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end > 0 ? host.slice(1, end).toLowerCase() : '';
  }
  return host.split(':')[0].toLowerCase();
}

/**
 * 本地服务只接受「同源」请求：
 * - Host 必须是本机地址（防 DNS rebinding）
 * - Origin 必须与 Host 同源（防恶意网页 CSRF 改 baseUrl / 调接口）
 * - Sec-Fetch-Site 必须是 same-origin（浏览器的跨站请求直接拒）
 * 命令行工具（curl）不带 Origin，仍然可用。
 */
function isTrustedRequest(req) {
  const settings = getSettings();
  const hostname = clientHostName(req);
  if (!hostname) return false;
  const bind = String(settings.host || '127.0.0.1').toLowerCase();
  const loopback = hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
  const hostOk = loopback || bind === '0.0.0.0' || hostname === bind;
  if (!hostOk) return false;

  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (site && site !== 'same-origin' && site !== 'none') return false;

  const origin = req.headers.origin;
  if (origin) {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      return false;
    }
    const sameOrigin = parsed.host.toLowerCase() === String(req.headers.host || '').toLowerCase();
    const originIsLocal = ['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname.toLowerCase());
    if (!sameOrigin && !originIsLocal) return false;
  }
  return true;
}

/* ---------------------------------- 路由 ---------------------------------- */

async function route(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { pathname } = url;
  const method = req.method || 'GET';

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');

  if (pathname.startsWith('/api/')) {
    if (!isTrustedRequest(req)) {
      return sendJson(res, 403, {
        ok: false,
        error: { message: '只允许本机同源访问。如果你通过局域网访问，请用 HOST=0.0.0.0 启动。' },
      });
    }
    if (method === 'POST') {
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      if (!contentType.includes('application/json')) {
        return sendJson(res, 415, {
          ok: false,
          error: { message: '请求必须使用 Content-Type: application/json', code: 'bad_content_type' },
        });
      }
    }
  }

  if (pathname === '/api/health') {
    if (method !== 'GET' && method !== 'HEAD') {
      return sendJson(res, 405, { ok: false, error: { message: 'Method not allowed' } });
    }
    const settings = getSettings();
    return sendJson(res, 200, {
      ok: true,
      uptime: Math.round(process.uptime() * 100) / 100,
      configured: Boolean(settings.apiKey),
      baseUrl: settings.baseUrl,
    });
  }

  if (pathname === '/api/bootstrap' && method === 'GET') {
    const caps = await probeCapabilities();
    return sendJson(res, 200, {
      ok: true,
      settings: publicSettings(),
      models: MODELS,
      voices: VOICES,
      instructionPresets: INSTRUCTION_PRESETS,
      inlineTags: INLINE_TAGS,
      designPresets: VOICE_DESIGN_PRESETS,
      sampleText: SAMPLE_TEXT,
      limits: LIMITS,
      capabilities: caps,
      history: listHistory().map((item) => ({ ...item, url: item.file ? `/api/audio/${item.file}` : '' })),
      samples: listSamples(),
    });
  }

  if (pathname === '/api/settings' && method === 'POST') {
    const body = await readJsonBody(req);
    let settings;
    try {
      settings = saveSettings(body);
    } catch (err) {
      if (err instanceof MiMoError) throw err;
      throw new MiMoError(err.message || '设置不合法', { status: 400, code: 'bad_settings' });
    }
    return sendJson(res, 200, { ok: true, settings: publicSettings(), configured: Boolean(settings.apiKey) });
  }

  if (pathname === '/api/tts' && method === 'POST') {
    return handleTts(req, res);
  }

  if (pathname === '/api/tts/stream' && method === 'POST') {
    return handleTtsStream(req, res);
  }

  if (pathname === '/api/samples' && method === 'POST') {
    return handleSampleUpload(req, res);
  }

  if (pathname.startsWith('/api/samples/') && method === 'DELETE') {
    const id = decodeURIComponent(pathname.slice('/api/samples/'.length));
    return sendJson(res, 200, { ok: deleteSample(id) });
  }

  if (pathname.startsWith('/api/samples/') && pathname.endsWith('/audio') && (method === 'GET' || method === 'HEAD')) {
    const id = decodeURIComponent(pathname.slice('/api/samples/'.length, -'/audio'.length));
    const sample = getSample(id);
    if (!sample) return sendJson(res, 404, { ok: false, error: { message: '参考音频不存在' } });
    return serveMediaFile(req, res, path.join(SAMPLE_DIR, path.basename(`${sample.id}.wav`)), 'audio/wav');
  }

  if (pathname === '/api/verify' && method === 'POST') {
    const started = Date.now();
    const payload = buildPayload({ model: 'mimo-v2.5-tts', text: '你好，我是 MiMo。', voice: 'mimo_default', format: 'wav' });
    const { buffer } = await requestOnce(payload);
    return sendJson(res, 200, {
      ok: true,
      bytes: buffer.length,
      elapsedMs: Date.now() - started,
      baseUrl: getSettings().baseUrl,
    });
  }

  if (pathname === '/api/history' && method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      items: listHistory().map((item) => ({ ...item, url: item.file ? `/api/audio/${item.file}` : '' })),
    });
  }

  if (pathname === '/api/history' && method === 'DELETE') {
    clearHistory();
    return sendJson(res, 200, { ok: true });
  }

  if (pathname.startsWith('/api/history/') && method === 'DELETE') {
    const id = decodeURIComponent(pathname.slice('/api/history/'.length));
    return sendJson(res, 200, { ok: deleteHistory(id) });
  }

  if (pathname.startsWith('/api/history/') && method === 'GET') {
    const id = decodeURIComponent(pathname.slice('/api/history/'.length));
    const item = getHistory(id);
    if (!item) return sendJson(res, 404, { ok: false, error: { message: '记录不存在' } });
    return sendJson(res, 200, { ok: true, item: { ...item, url: `/api/audio/${item.file}` } });
  }

  if (pathname.startsWith('/api/audio/')) {
    if (method !== 'GET' && method !== 'HEAD') {
      return sendJson(res, 405, { ok: false, error: { message: 'Method not allowed' } });
    }
    return serveAudio(req, res, pathname.slice('/api/audio/'.length));
  }

  if (method === 'GET' || method === 'HEAD') {
    return serveStatic(res, pathname, req);
  }

  return sendJson(res, 404, { ok: false, error: { message: 'Not found' } });
}

const server = http.createServer((req, res) => {
  route(req, res).catch((err) => {
    if (res.headersSent) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
      return;
    }
    sendError(res, err);
  });
});

server.on('clientError', (err, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

async function main() {
  ensureDirs();
  const caps = await probeCapabilities();
  const settings = getSettings();
  const host = settings.host;
  const port = settings.port;
  server.listen(port, host, () => {
    const url = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`;
    console.log('');
    console.log('  MiMo TTS Studio 已启动');
    console.log(`  → ${url}`);
    console.log(`  API: ${settings.baseUrl}`);
    console.log(`  Key: ${settings.apiKey ? `已配置（${settings.apiKeySource === 'env' ? '环境变量' : '本地配置'}）` : '未配置，打开页面点右上角「设置」填写'}`);
    console.log(`  ffmpeg: ${caps.ffmpeg ? '可用' : '不可用（MP3/音频处理受限）'}${caps.mp3 ? ' · MP3 编码可用' : ''}`);
    console.log('');
  });
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`端口 ${port} 已被占用，请换一个端口：PORT=7789 npm start`);
      process.exit(1);
    }
    throw err;
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}

export { server, AUDIO_DIR };
