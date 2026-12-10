/* MiMo TTS Studio — 前端逻辑（原生 JS，无构建步骤） */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const MODEL_PRESET = 'mimo-v2.5-tts';
const MODEL_DESIGN = 'mimo-v2.5-tts-voicedesign';
const MODEL_CLONE = 'mimo-v2.5-tts-voiceclone';

const state = {
  model: MODEL_PRESET,
  voice: 'mimo_default',
  format: 'wav',
  stream: false,
  cache: true,
  boot: null,
  samples: [],
  sampleId: '',
  rawSample: null,
  current: null,
  history: [],
  generating: false,
  playingId: '',
  wavePeaks: [],
  streamAudio: { ctx: null, nextTime: 0, carry: new Uint8Array(0), nodes: [], samples: 0 },
  decodeCtx: null,
  record: { recorder: null, chunks: [], startedAt: 0, timer: 0, stopTimer: 0 },
  clearArmed: false,
};

const els = {};

/* -------------------------------- 小工具 -------------------------------- */

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function toast(message, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`.trim();
  el.innerHTML = `<span>${escapeHtml(message)}</span>`;
  els.toasts.appendChild(el);
  setTimeout(() => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 220);
  }, type === 'err' ? 5200 : 3200);
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) },
  });
  const type = res.headers.get('content-type') || '';
  let data;
  if (type.includes('application/json')) {
    data = await res.json().catch(() => ({}));
  } else {
    data = { ok: false, error: { message: (await res.text()).slice(0, 300) } };
  }
  if (!res.ok || data.ok === false) {
    const err = new Error(data?.error?.message || `请求失败（HTTP ${res.status}）`);
    err.payload = data;
    throw err;
  }
  return data;
}

function fmtDuration(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return '—';
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function fmtBytes(bytes) {
  if (!bytes) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function fmtTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} 天前`;
  return d.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function insertAtCursor(textarea, snippet) {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? textarea.value.length;
  const before = textarea.value.slice(0, start);
  const after = textarea.value.slice(end);
  textarea.value = `${before}${snippet}${after}`;
  const pos = start + snippet.length;
  textarea.setSelectionRange(pos, pos);
  textarea.focus();
  updateCharCount();
}

/* -------------------------------- 渲染 -------------------------------- */

function renderStatus() {
  const configured = Boolean(state.boot?.settings?.configured);
  const pill = els.apiStatus;
  pill.classList.toggle('ok', configured);
  pill.classList.toggle('warn', !configured);
  els.apiStatusText.textContent = configured
    ? `Key 已配置 · ${state.boot.settings.keyMasked}`
    : '未配置 API Key';
  els.keyBanner.classList.toggle('hidden', configured);
  els.keyState.textContent = configured ? `已配置 ${state.boot.settings.keyMasked}` : '未配置';
}

function renderVoices() {
  const voices = state.boot?.voices || [];
  els.voiceGrid.innerHTML = voices
    .map(
      (v) => `<button type="button" class="voice-card${v.id === state.voice ? ' active' : ''}" data-voice="${escapeHtml(v.id)}" title="${escapeHtml(v.desc)}">
        <span class="v-name">${escapeHtml(v.name)}</span>
        <span class="v-meta">${escapeHtml(v.lang)} · ${escapeHtml(v.gender)}</span>
      </button>`,
    )
    .join('');
  $$('.voice-card', els.voiceGrid).forEach((btn) => {
    btn.addEventListener('click', () => {
      state.voice = btn.dataset.voice;
      $$('.voice-card', els.voiceGrid).forEach((b) => b.classList.toggle('active', b === btn));
    });
  });
}

function renderChips() {
  els.instructionChips.innerHTML = (state.boot?.instructionPresets || [])
    .map((p) => `<button type="button" class="chip" data-text="${escapeHtml(p.text)}">${escapeHtml(p.label)}</button>`)
    .join('');
  els.designChips.innerHTML = (state.boot?.designPresets || [])
    .map((p) => `<button type="button" class="chip" data-text="${escapeHtml(p.text)}">${escapeHtml(p.label)}</button>`)
    .join('');
  els.cloneInstructionChips.innerHTML = (state.boot?.instructionPresets || [])
    .slice(0, 6)
    .map((p) => `<button type="button" class="chip" data-text="${escapeHtml(p.text)}">${escapeHtml(p.label)}</button>`)
    .join('');
  els.tagbar.innerHTML = (state.boot?.inlineTags || [])
    .map((t) => `<button type="button" class="chip tag" data-tag="${escapeHtml(t.tag)}" title="插入 ${escapeHtml(t.tag)}">${escapeHtml(t.tag)}</button>`)
    .join('');
}

function renderSamples() {
  const items = state.samples || [];
  if (!items.length) {
    els.sampleList.innerHTML = '<span class="muted small">还没有参考音频</span>';
    return;
  }
  els.sampleList.innerHTML = items
    .map(
      (s) => `<span class="sample-chip${s.id === state.sampleId ? ' active' : ''}" data-id="${escapeHtml(s.id)}" title="${escapeHtml(s.name)}">
        <span class="sname">${escapeHtml(s.name)}</span>
        <span class="muted">${s.duration ? fmtDuration(s.duration) : ''}</span>
        <button type="button" class="del" data-del="${escapeHtml(s.id)}" title="删除">×</button>
      </span>`,
    )
    .join('');
}

function renderCurrentSample() {
  const sample = (state.samples || []).find((s) => s.id === state.sampleId);
  if (!sample) {
    els.sampleCurrent.classList.add('hidden');
    els.sampleCurrent.innerHTML = '';
    return;
  }
  els.sampleCurrent.classList.remove('hidden');
  els.sampleCurrent.innerHTML = `
    <span class="name">${escapeHtml(sample.name)}</span>
    <span class="muted">${sample.duration ? fmtDuration(sample.duration) : '时长未知'} · ${fmtBytes(sample.bytes)}</span>
    <audio controls preload="none" src="/api/samples/${encodeURIComponent(sample.id)}/audio"></audio>`;
}

function renderHistory() {
  const items = state.history || [];
  els.historyCount.textContent = String(items.length);
  if (!items.length) {
    els.historyList.innerHTML = '<div class="empty-state">生成的音频会自动存在本机，点一下就能重播或载入参数。</div>';
    return;
  }
  els.historyList.innerHTML = items
    .map(
      (item) => `<div class="history-item${item.id === state.playingId ? ' playing' : ''}" data-id="${escapeHtml(item.id)}">
        <button type="button" class="play-btn" data-act="play" title="播放">
          <svg class="icon"><use href="#i-play"/></svg>
        </button>
        <div class="h-main">
          <div class="h-text" title="${escapeHtml(item.text)}">${escapeHtml((item.text || '').slice(0, 80) || '（无文本）')}</div>
          <div class="h-meta">
            <span class="vtag">${escapeHtml(item.voiceLabel || item.modelName || '')}</span>
            <i>·</i><span>${fmtDuration(item.duration)}</span>
            <i>·</i><span>${escapeHtml((item.format || 'wav').toUpperCase())}</span>
            ${item.segments > 1 ? `<i>·</i><span>${item.segments} 段</span>` : ''}
            <i>·</i><span>${fmtTime(item.createdAt)}</span>
          </div>
        </div>
        <div class="h-actions">
          <button type="button" class="icon-btn" data-act="load" title="载入参数"><svg class="icon"><use href="#i-refresh"/></svg></button>
          <a class="icon-btn" href="${escapeHtml(item.url)}" download="mimo-${escapeHtml(item.id)}.${escapeHtml(item.ext || 'wav')}" title="下载"><svg class="icon"><use href="#i-download"/></svg></a>
          <button type="button" class="icon-btn danger" data-act="delete" title="删除"><svg class="icon"><use href="#i-trash"/></svg></button>
        </div>
      </div>`,
    )
    .join('');
}

/* -------------------------------- 生成流程 -------------------------------- */

function setModel(model) {
  state.model = model;
  $$('.tab', els.modeTabs).forEach((t) => t.classList.toggle('active', t.dataset.model === model));
  els.panePreset.classList.toggle('hidden', model !== MODEL_PRESET);
  els.paneDesign.classList.toggle('hidden', model !== MODEL_DESIGN);
  els.paneClone.classList.toggle('hidden', model !== MODEL_CLONE);
  els.genLabel.textContent = state.generating ? els.genLabel.textContent : '生成语音';
}

function currentInstruction() {
  if (state.model === MODEL_DESIGN) return els.designText.value;
  if (state.model === MODEL_CLONE) return els.cloneInstruction.value;
  return els.instruction.value;
}

function updateCharCount() {
  const len = Array.from(els.text.value).length;
  els.charCount.textContent = `${len} 字`;
  const limit = state.boot?.limits?.maxTextChars || 8000;
  const segSize = state.boot?.limits?.segmentChars || 500;
  let hint = '';
  if (len > limit) hint = `超出单次上限 ${limit} 字`;
  else if (state.stream && len > 1200) hint = '流式不分段，建议 1200 字以内';
  else if (!state.stream && len > segSize) hint = `将自动分成 ${Math.ceil(len / segSize)} 段合成后拼接`;
  els.segHint.textContent = hint;
  els.segHint.style.color = len > limit ? 'var(--red)' : '';
}

function setGenerating(busy) {
  state.generating = busy;
  els.generateBtn.disabled = busy;
  els.genSpinner.classList.toggle('hidden', !busy);
  els.genIcon.classList.toggle('hidden', busy);
  els.genLabel.textContent = busy ? (state.stream ? '流式接收中…' : '合成中…') : '生成语音';
}

function stopStreamAudio() {
  const s = state.streamAudio;
  for (const node of s.nodes) {
    try { node.stop(); } catch { /* ignore */ }
  }
  s.nodes = [];
  if (s.ctx) {
    try { s.ctx.close(); } catch { /* ignore */ }
    s.ctx = null;
  }
  s.nextTime = 0;
  s.carry = new Uint8Array(0);
  s.samples = 0;
}

function pushPcm(b64) {
  const s = state.streamAudio;
  if (!s.ctx) return;
  let bytes = b64ToBytes(b64);
  if (s.carry.length) {
    const merged = new Uint8Array(s.carry.length + bytes.length);
    merged.set(s.carry, 0);
    merged.set(bytes, s.carry.length);
    bytes = merged;
  }
  const even = bytes.length - (bytes.length % 2);
  s.carry = bytes.slice(even);
  if (even === 0) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, even);
  const samples = new Float32Array(even / 2);
  for (let i = 0; i < samples.length; i += 1) samples[i] = view.getInt16(i * 2, true) / 32768;
  const buffer = s.ctx.createBuffer(1, samples.length, 24000);
  buffer.copyToChannel(samples, 0);
  const node = s.ctx.createBufferSource();
  node.buffer = buffer;
  node.connect(s.ctx.destination);
  const at = Math.max(s.ctx.currentTime + 0.08, s.nextTime);
  node.start(at);
  s.nextTime = at + buffer.duration;
  s.samples += samples.length;
  s.nodes.push(node);
  node.onended = () => {
    s.nodes = s.nodes.filter((n) => n !== node);
  };
}

async function generate() {
  if (state.generating) return;
  const rawText = els.text.value;
  const text = rawText.trim();
  const instruction = currentInstruction().trim();
  const designOptimize = state.model === MODEL_DESIGN && els.optimizeToggle.checked;

  if (!text && !designOptimize) {
    toast('请先输入要合成的文本', 'err');
    els.text.focus();
    return;
  }
  if (state.model === MODEL_CLONE && !state.sampleId) {
    toast('音色克隆需要先上传或录制一段参考音频', 'err');
    els.dropzone.focus();
    return;
  }
  if (!state.boot?.settings?.configured) {
    openModal('settingsModal');
    toast('请先填写 MiMo API Key', 'err');
    return;
  }
  const limit = state.boot?.limits?.maxTextChars || 8000;
  if (Array.from(text).length > limit) {
    toast(`文本超过 ${limit} 字上限，请拆分后再合成`, 'err');
    return;
  }

  const body = {
    model: state.model,
    text,
    instruction,
    voice: state.voice,
    sampleId: state.sampleId,
    format: state.format,
    useCache: state.cache,
    splitLongText: !state.stream,
    optimizeTextPreview: designOptimize,
  };

  stopStreamAudio();
  els.player.pause();
  setGenerating(true);
  els.resultMeta.textContent = state.stream ? '正在建立流式连接…' : '正在合成，请稍候…';
  els.resultVoice.textContent = '合成中';
  els.resultBadge.classList.add('hidden');
  els.saveHint.textContent = '';

  try {
    if (state.stream) {
      await streamGenerate(body);
    } else {
      const res = await api('/api/tts', { method: 'POST', body: JSON.stringify(body) });
      showResult(res, { autoplay: true });
    }
  } catch (err) {
    toast(err.message || '合成失败', 'err');
    els.resultVoice.textContent = '生成失败';
    els.resultMeta.textContent = err.message || '';
  } finally {
    setGenerating(false);
    els.waveLive.classList.add('hidden');
  }
}

async function streamGenerate(body) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) throw new Error('当前浏览器不支持 Web Audio，请关闭流式播放');
  const ctx = new AudioCtx();
  // 注意：无用户手势时 resume() 可能一直 pending，绝不能 await，否则请求都发不出去
  ctx.resume().catch(() => {});
  const s = state.streamAudio;
  s.ctx = ctx;
  s.nextTime = ctx.currentTime + 0.18;
  s.carry = new Uint8Array(0);
  s.samples = 0;
  els.waveLive.classList.remove('hidden');

  const res = await fetch('/api/tts/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.error?.message || `流式请求失败（HTTP ${res.status}）`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let donePayload = null;
  let streamError = null;
  let chunks = 0;

  const handleBlock = (block) => {
    let event = 'message';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (!data) return;
    let payload;
    try { payload = JSON.parse(data); } catch { return; }
    if (event === 'meta') {
      els.resultMeta.textContent = '流式接收中…';
    } else if (event === 'chunk') {
      chunks += 1;
      pushPcm(payload.b64);
      const secs = s.samples / 24000;
      els.resultMeta.textContent = `流式接收中 · 已收到 ${secs.toFixed(1)}s 音频`;
    } else if (event === 'done') {
      donePayload = payload;
    } else if (event === 'error') {
      streamError = new Error(payload.message || '流式合成失败');
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    buffer = buffer.replace(/\r\n/g, '\n');
    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      handleBlock(block);
    }
  }
  if (buffer.trim()) handleBlock(buffer);
  if (streamError) throw streamError;
  if (!donePayload) throw new Error('流式连接中断，没有收到完整音频');
  showResult(donePayload, { streamed: true, chunks, autoplay: false });
}

function showResult(result, { streamed = false, chunks = 0, autoplay = false } = {}) {
  state.current = result;
  const card = els.resultCard;
  card.classList.remove('idle');

  els.resultVoice.textContent = result.voiceLabel || result.model || '语音';
  const bits = [];
  if (result.duration != null) bits.push(fmtDuration(result.duration));
  bits.push(fmtBytes(result.bytes));
  bits.push(String(result.format || 'wav').toUpperCase());
  if (result.segments > 1) bits.push(`${result.segments} 段拼接`);
  if (streamed) bits.push(`${chunks} 个流式分片`);
  els.resultMeta.textContent = bits.join(' · ');

  els.resultBadge.classList.remove('hidden');
  if (result.cached) {
    els.resultBadge.textContent = '缓存命中';
    els.resultBadge.className = 'badge grey';
  } else if (streamed) {
    els.resultBadge.textContent = '流式生成';
    els.resultBadge.className = 'badge stream';
  } else {
    els.resultBadge.textContent = '已生成';
    els.resultBadge.className = 'badge';
  }

  els.player.classList.remove('hidden');
  els.player.src = result.url;
  els.player.load();
  els.downloadBtn.href = result.url;
  els.downloadBtn.download = `mimo-${result.id}.${result.format || 'wav'}`;
  els.downloadBtn.classList.remove('disabled');
  els.showJsonBtn.disabled = false;
  els.saveHint.textContent = result.file ? `已保存 · data/audio/${result.file}` : '';
  if (result.note) toast(result.note, 'ok');

  if (autoplay) {
    els.player.play().catch(() => { /* 浏览器可能拦截自动播放 */ });
  }

  drawWaveFromUrl(result.url);
  refreshHistory().catch(() => {});
}

/* -------------------------------- 波形绘制 -------------------------------- */

function computePeaks(audioBuffer, bins = 420) {
  const channel = audioBuffer.getChannelData(0);
  const step = Math.max(1, Math.floor(channel.length / bins));
  const peaks = new Array(bins).fill(0);
  for (let i = 0; i < bins; i += 1) {
    const start = i * step;
    const end = Math.min(channel.length, start + step);
    let max = 0;
    for (let j = start; j < end; j += 2) {
      const v = Math.abs(channel[j]);
      if (v > max) max = v;
    }
    peaks[i] = max;
  }
  const maxPeak = Math.max(...peaks, 0.0001);
  return peaks.map((p) => Math.min(1, Math.pow(p / maxPeak, 0.72)));
}

function drawWave(peaks) {
  const canvas = els.wave;
  const wrap = canvas.parentElement;
  const width = wrap.clientWidth;
  const height = wrap.clientHeight;
  if (!width || !height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, width, height);

  const mid = height / 2;
  if (!peaks || !peaks.length) {
    g.strokeStyle = 'rgba(255,255,255,0.10)';
    g.setLineDash([4, 6]);
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(12, mid);
    g.lineTo(width - 12, mid);
    g.stroke();
    g.setLineDash([]);
    return;
  }

  const barW = 2;
  const gap = 2.4;
  const count = Math.max(1, Math.floor((width - 20) / (barW + gap)));
  const offset = (width - count * (barW + gap) + gap) / 2;
  const gradient = g.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, 'rgba(255, 196, 107, 0.95)');
  gradient.addColorStop(0.5, 'rgba(255, 122, 69, 0.9)');
  gradient.addColorStop(1, 'rgba(242, 84, 45, 0.75)');
  g.fillStyle = gradient;

  for (let i = 0; i < count; i += 1) {
    const from = Math.floor((i / count) * peaks.length);
    const to = Math.max(from + 1, Math.floor(((i + 1) / count) * peaks.length));
    let peak = 0;
    for (let k = from; k < to && k < peaks.length; k += 1) peak = Math.max(peak, peaks[k]);
    const h = Math.max(2, peak * (height - 14));
    const x = offset + i * (barW + gap);
    const y = mid - h / 2;
    const r = Math.min(barW / 2, h / 2);
    g.beginPath();
    if (typeof g.roundRect === 'function') g.roundRect(x, y, barW, h, r);
    else g.rect(x, y, barW, h);
    g.fill();
  }
}

async function drawWaveFromUrl(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error('fetch failed');
    const data = await res.arrayBuffer();
    if (!state.decodeCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      state.decodeCtx = new AudioCtx();
    }
    const buffer = await state.decodeCtx.decodeAudioData(data);
    state.wavePeaks = computePeaks(buffer);
    drawWave(state.wavePeaks);
  } catch {
    state.wavePeaks = [];
    drawWave([]);
  }
}

/* -------------------------------- 历史记录 -------------------------------- */

async function refreshHistory() {
  const data = await api('/api/history');
  state.history = data.items || [];
  renderHistory();
}

function resetPlayer() {
  state.current = null;
  state.playingId = '';
  state.wavePeaks = [];
  els.player.pause();
  els.player.removeAttribute('src');
  els.player.load();
  els.player.classList.add('hidden');
  els.downloadBtn.classList.add('disabled');
  els.downloadBtn.removeAttribute('href');
  els.showJsonBtn.disabled = true;
  els.resultVoice.textContent = '等待生成';
  els.resultMeta.textContent = '参数就绪后点「生成语音」';
  els.resultBadge.classList.add('hidden');
  els.saveHint.textContent = '';
  drawWave([]);
}

function playHistoryItem(id) {
  const item = state.history.find((h) => h.id === id);
  if (!item) return;
  state.playingId = id;
  state.current = item;
  els.player.classList.remove('hidden');
  els.player.src = item.url;
  els.player.load();
  els.player.play().catch(() => toast('浏览器拦截了播放，请手动点播放键', 'err'));
  els.resultVoice.textContent = item.voiceLabel || item.modelName || '语音';
  els.resultMeta.textContent = [fmtDuration(item.duration), fmtBytes(item.bytes), String(item.format || 'wav').toUpperCase(), fmtTime(item.createdAt)]
    .filter(Boolean).join(' · ');
  els.resultBadge.classList.add('hidden');
  els.downloadBtn.href = item.url;
  els.downloadBtn.download = `mimo-${item.id}.${item.ext || 'wav'}`;
  els.downloadBtn.classList.remove('disabled');
  els.showJsonBtn.disabled = !item.request;
  els.saveHint.textContent = '';
  drawWaveFromUrl(item.url);
  renderHistory();
}

function loadHistoryParams(id) {
  const item = state.history.find((h) => h.id === id);
  if (!item) return;
  setModel(item.model || MODEL_PRESET);
  if (item.model === MODEL_PRESET) {
    state.voice = item.voice || 'mimo_default';
    renderVoices();
  }
  if (item.model === MODEL_CLONE) {
    state.sampleId = item.sampleId && state.samples.some((s) => s.id === item.sampleId) ? item.sampleId : '';
    renderSamples();
    renderCurrentSample();
    if (!state.sampleId) toast('原参考音频已删除，请重新上传', 'err');
  }
  if (item.model === MODEL_DESIGN) els.designText.value = item.instruction || '';
  else if (item.model === MODEL_CLONE) els.cloneInstruction.value = item.instruction || '';
  else els.instruction.value = item.instruction || '';
  els.text.value = item.text || '';
  if (item.format === 'mp3' || item.format === 'wav') {
    state.format = item.format;
    els.formatSelect.value = item.format;
  }
  updateCharCount();
  els.text.scrollIntoView({ behavior: 'smooth', block: 'center' });
  toast('已载入这次生成的参数', 'ok');
}

async function deleteHistoryItem(id) {
  try {
    await api(`/api/history/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.history = state.history.filter((h) => h.id !== id);
    if (state.current?.id === id) resetPlayer();
    renderHistory();
    toast('已删除', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function clearHistory() {
  const btn = els.clearHistoryBtn;
  if (!state.clearArmed) {
    state.clearArmed = true;
    btn.textContent = '再点一次确认清空';
    btn.style.color = 'var(--red)';
    setTimeout(() => {
      state.clearArmed = false;
      btn.textContent = '清空全部';
      btn.style.color = '';
    }, 3500);
    return;
  }
  state.clearArmed = false;
  btn.textContent = '清空全部';
  btn.style.color = '';
  try {
    await api('/api/history', { method: 'DELETE' });
    state.history = [];
    resetPlayer();
    renderHistory();
    toast('记录已清空', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
}

/* -------------------------------- 参考音频 -------------------------------- */

async function handleAudioFile(file) {
  if (!file) return;
  if (file.size > 24 * 1024 * 1024) {
    toast('音频超过 24MB，请先裁剪到更短的片段', 'err');
    return;
  }
  try {
    state.rawSample = { dataUrl: await fileToDataUrl(file), name: file.name || '录音' };
    els.trimRow.classList.remove('hidden');
    els.trimStart.value = '';
    els.trimEnd.value = '';
    await uploadSample();
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function uploadSample() {
  if (!state.rawSample) return;
  const start = els.trimStart.value === '' ? undefined : Number(els.trimStart.value);
  const end = els.trimEnd.value === '' ? undefined : Number(els.trimEnd.value);
  els.sampleCurrent.classList.remove('hidden');
  els.sampleCurrent.innerHTML = '<span class="muted">正在处理参考音频…</span>';
  try {
    const res = await api('/api/samples', {
      method: 'POST',
      body: JSON.stringify({ dataUrl: state.rawSample.dataUrl, name: state.rawSample.name, start, end }),
    });
    const sample = res.sample;
    state.samples = [sample, ...state.samples.filter((s) => s.id !== sample.id)];
    state.sampleId = sample.id;
    renderSamples();
    renderCurrentSample();
    els.recordHint.textContent = '使用麦克风现场录制';
    toast(`参考音频已就绪 · ${fmtDuration(sample.duration)}`, 'ok');
  } catch (err) {
    els.sampleCurrent.classList.add('hidden');
    toast(err.message, 'err');
  }
}

function selectSample(id) {
  state.sampleId = id;
  renderSamples();
  renderCurrentSample();
}

async function deleteSample(id) {
  try {
    await api(`/api/samples/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.samples = state.samples.filter((s) => s.id !== id);
    if (state.sampleId === id) state.sampleId = '';
    renderSamples();
    renderCurrentSample();
    toast('参考音频已删除', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function toggleRecord() {
  const rec = state.record;
  if (rec.recorder) {
    rec.recorder.stop();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    toast('当前浏览器不支持录音，请改用上传', 'err');
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (err) {
    toast(`无法访问麦克风：${err.message}`, 'err');
    return;
  }
  const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : MediaRecorder.isTypeSupported('audio/mp4')
      ? 'audio/mp4'
      : '';
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  rec.recorder = recorder;
  rec.chunks = [];
  rec.startedAt = Date.now();
  recorder.ondataavailable = (e) => {
    if (e.data?.size) rec.chunks.push(e.data);
  };
  recorder.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    clearInterval(rec.timer);
    clearTimeout(rec.stopTimer);
    rec.stopTimer = 0;
    rec.recorder = null;
    els.recordBtn.classList.remove('recording');
    els.recordRow.classList.remove('recording');
    els.recordTime.classList.add('hidden');
    els.recordBtn.querySelector('span').textContent = '开始录音';
    const type = recorder.mimeType || 'audio/webm';
    const blob = new Blob(rec.chunks, { type });
    const ext = type.includes('mp4') ? 'm4a' : 'webm';
    const file = new File([blob], `录音-${new Date().toLocaleTimeString('zh-CN').replace(/:/g, '')}.${ext}`, { type });
    if (blob.size < 1500) {
      toast('录音太短了，再试一次', 'err');
      return;
    }
    await handleAudioFile(file);
  };

  recorder.start();
  els.recordBtn.classList.add('recording');
  els.recordRow.classList.add('recording');
  els.recordTime.classList.remove('hidden');
  els.recordBtn.querySelector('span').textContent = '停止录音';
  els.recordHint.textContent = '正在录音，点击停止（最长 60 秒）';
  const tick = () => {
    const secs = (Date.now() - rec.startedAt) / 1000;
    els.recordTime.textContent = `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(Math.floor(secs % 60)).padStart(2, '0')}`;
  };
  tick();
  rec.timer = setInterval(tick, 250);
  rec.stopTimer = setTimeout(() => {
    if (rec.recorder) rec.recorder.stop();
  }, 60000);
}

/* -------------------------------- 设置弹窗 -------------------------------- */

function openModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('hidden');
  const focusable = el.querySelector('input, button, textarea, select');
  setTimeout(() => focusable?.focus(), 60);
}

function closeModal(id) {
  document.getElementById(id)?.classList.add('hidden');
}

function renderCapabilities() {
  const caps = state.boot?.capabilities || {};
  const items = [
    { label: `ffmpeg ${caps.ffmpeg ? '可用' : '不可用'}`, on: caps.ffmpeg },
    { label: `MP3 编码 ${caps.mp3 ? '可用' : '不可用'}`, on: caps.mp3 },
    { label: `ffprobe ${caps.ffprobe ? '可用' : '不可用'}`, on: caps.ffprobe },
  ];
  els.capabilities.innerHTML = items
    .map((i) => `<span class="cap ${i.on ? 'on' : 'off'}">${escapeHtml(i.label)}</span>`)
    .join('');
}

function openSettings() {
  els.baseUrlInput.value = state.boot?.settings?.baseUrl || '';
  els.apiKeyInput.value = '';
  els.apiKeyInput.placeholder = state.boot?.settings?.configured
    ? `已保存 ${state.boot.settings.keyMasked}，留空则不变`
    : '粘贴 MiMo API Key';
  els.verifyResult.textContent = '会真实调用一次很短的自检语音';
  els.verifyResult.className = 'muted small';
  renderCapabilities();
  openModal('settingsModal');
}

async function saveSettings(silent = false) {
  const payload = { baseUrl: els.baseUrlInput.value.trim() };
  const key = els.apiKeyInput.value.trim();
  if (key) payload.apiKey = key;
  const data = await api('/api/settings', { method: 'POST', body: JSON.stringify(payload) });
  await refreshBootstrap();
  if (!silent) {
    toast('设置已保存', 'ok');
    closeModal('settingsModal');
  }
  return data;
}

async function refreshBootstrap() {
  const data = await api('/api/bootstrap');
  state.boot = data;
  state.samples = data.samples || [];
  state.history = data.history || [];
  renderStatus();
  renderVoices();
  renderChips();
  renderCapabilities();
  renderSamples();
  renderCurrentSample();
  renderHistory();
}

async function verifyConnection() {
  els.verifyBtn.disabled = true;
  els.verifyResult.textContent = '正在验证…';
  els.verifyResult.className = 'muted small';
  try {
    await saveSettings(true);
    const res = await api('/api/verify', { method: 'POST', body: JSON.stringify({}) });
    els.verifyResult.textContent = `连接正常 · 自检音频 ${fmtBytes(res.bytes)} · ${res.elapsedMs}ms`;
    els.verifyResult.className = 'ok';
    toast('MiMo 接口连接正常', 'ok');
  } catch (err) {
    els.verifyResult.textContent = err.message;
    els.verifyResult.className = 'bad';
    toast(err.message, 'err');
  } finally {
    els.verifyBtn.disabled = false;
  }
}

/* -------------------------------- 初始化 -------------------------------- */

function cacheEls() {
  const ids = [
    'apiStatus', 'apiStatusText', 'keyBanner', 'bannerOpenSettings', 'bannerClose', 'settingsBtn',
    'modeTabs', 'panePreset', 'paneDesign', 'paneClone', 'voiceGrid', 'instruction', 'instructionChips',
    'designText', 'designChips', 'optimizeToggle', 'cloneInstruction', 'cloneInstructionChips',
    'dropzone', 'fileInput', 'recordBtn', 'recordRow',
    'recordTime', 'recordHint', 'trimRow', 'trimStart', 'trimEnd', 'retrimBtn', 'sampleCurrent',
    'sampleList', 'text', 'tagbar', 'charCount', 'segHint', 'sampleTextBtn', 'clearTextBtn',
    'streamToggle', 'cacheToggle', 'formatSelect', 'generateBtn', 'genSpinner', 'genIcon', 'genLabel',
    'resultCard', 'resultVoice', 'resultBadge', 'resultMeta', 'waveform', 'waveLive', 'player',
    'downloadBtn', 'showJsonBtn', 'copyTextBtn', 'saveHint', 'historyList', 'historyCount',
    'clearHistoryBtn', 'settingsModal', 'apiKeyInput', 'baseUrlInput', 'keyState', 'saveSettingsBtn',
    'clearKeyBtn', 'verifyBtn', 'verifyResult', 'capabilities', 'jsonModal', 'jsonBody', 'copyJsonBtn',
    'toasts',
  ];
  for (const id of ids) els[id] = document.getElementById(id);
  els.wave = els.waveform;
}

function bindEvents() {
  els.modeTabs.addEventListener('click', (e) => {
    const tab = e.target.closest('.tab');
    if (tab) setModel(tab.dataset.model);
  });

  els.instructionChips.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    els.instruction.value = chip.dataset.text;
    els.instruction.focus();
  });

  els.designChips.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    els.designText.value = chip.dataset.text;
    els.designText.focus();
  });

  els.tagbar.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    insertAtCursor(els.text, chip.dataset.tag);
  });

  els.cloneInstructionChips.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    els.cloneInstruction.value = chip.dataset.text;
    els.cloneInstruction.focus();
  });

  els.text.addEventListener('input', updateCharCount);
  els.streamToggle.addEventListener('change', () => {
    state.stream = els.streamToggle.checked;
    updateCharCount();
  });
  els.cacheToggle.addEventListener('change', () => { state.cache = els.cacheToggle.checked; });
  els.formatSelect.addEventListener('change', () => { state.format = els.formatSelect.value; });

  els.sampleTextBtn.addEventListener('click', () => {
    const sample = state.boot?.sampleText?.[state.model] || '';
    els.text.value = sample;
    updateCharCount();
    els.text.focus();
  });
  els.clearTextBtn.addEventListener('click', () => {
    els.text.value = '';
    updateCharCount();
    els.text.focus();
  });

  els.generateBtn.addEventListener('click', generate);

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      generate();
    }
    if (e.key === 'Escape') {
      $$('.modal-backdrop').forEach((m) => m.classList.add('hidden'));
    }
  });

  els.player.addEventListener('play', () => {
    if (state.current?.id) {
      state.playingId = state.current.id;
      renderHistory();
    }
  });
  els.player.addEventListener('pause', () => {
    state.playingId = '';
    renderHistory();
  });

  els.downloadBtn.addEventListener('click', (e) => {
    if (els.downloadBtn.classList.contains('disabled')) e.preventDefault();
  });

  els.showJsonBtn.addEventListener('click', () => {
    const reqs = state.current?.requests;
    let value = null;
    if (Array.isArray(reqs) && reqs.length > 1) {
      value = { 说明: `本次文本被分成 ${reqs.length} 段，共发送 ${reqs.length} 次请求`, requests: reqs };
    } else if (Array.isArray(reqs) && reqs.length === 1) {
      value = reqs[0];
    } else {
      value = state.current?.request || null;
    }
    els.jsonBody.textContent = value ? JSON.stringify(value, null, 2) : '（这次请求没有可展示的 JSON）';
    openModal('jsonModal');
  });

  els.copyJsonBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(els.jsonBody.textContent);
      toast('已复制请求 JSON', 'ok');
    } catch {
      toast('复制失败，请手动选择文本', 'err');
    }
  });

  els.copyTextBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(els.text.value);
      toast('已复制文本', 'ok');
    } catch {
      toast('复制失败', 'err');
    }
  });

  els.historyList.addEventListener('click', (e) => {
    if (e.target.closest('a')) return; // 下载链接走浏览器默认行为
    const item = e.target.closest('.history-item');
    if (!item) return;
    const id = item.dataset.id;
    const action = e.target.closest('[data-act]')?.dataset.act;
    if (action === 'delete') {
      e.preventDefault();
      deleteHistoryItem(id);
    } else if (action === 'load') {
      e.preventDefault();
      loadHistoryParams(id);
    } else if (action === 'play' || !action) {
      playHistoryItem(id);
    }
  });

  els.clearHistoryBtn.addEventListener('click', clearHistory);

  // 参考音频
  els.dropzone.addEventListener('click', () => els.fileInput.click());
  els.dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      els.fileInput.click();
    }
  });
  els.fileInput.addEventListener('change', () => {
    const file = els.fileInput.files?.[0];
    els.fileInput.value = '';
    if (file) handleAudioFile(file);
  });
  ['dragenter', 'dragover'].forEach((type) => {
    els.dropzone.addEventListener(type, (e) => {
      e.preventDefault();
      els.dropzone.classList.add('dragover');
    });
  });
  ['dragleave', 'drop'].forEach((type) => {
    els.dropzone.addEventListener(type, (e) => {
      e.preventDefault();
      els.dropzone.classList.remove('dragover');
    });
  });
  els.dropzone.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) handleAudioFile(file);
  });

  els.recordBtn.addEventListener('click', toggleRecord);
  els.retrimBtn.addEventListener('click', () => {
    if (!state.rawSample) {
      toast('原始音频已不在内存中，请重新上传', 'err');
      return;
    }
    uploadSample();
  });

  els.sampleList.addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) {
      e.stopPropagation();
      deleteSample(del.dataset.del);
      return;
    }
    const chip = e.target.closest('.sample-chip');
    if (chip) selectSample(chip.dataset.id);
  });

  // 设置
  els.settingsBtn.addEventListener('click', openSettings);
  els.bannerOpenSettings.addEventListener('click', openSettings);
  els.bannerClose.addEventListener('click', () => {
    els.keyBanner.classList.add('hidden');
    try { localStorage.setItem('mimo-banner-dismissed', '1'); } catch { /* ignore */ }
  });
  els.saveSettingsBtn.addEventListener('click', async () => {
    try {
      await saveSettings(false);
    } catch (err) {
      toast(err.message, 'err');
    }
  });
  els.clearKeyBtn.addEventListener('click', async () => {
    try {
      await api('/api/settings', { method: 'POST', body: JSON.stringify({ clearApiKey: true }) });
      els.apiKeyInput.value = '';
      await refreshBootstrap();
      openSettings();
      toast(
        state.boot?.settings?.apiKeySource === 'env'
          ? '本地 Key 已清除；环境变量 / .env 里的 Key 仍然生效'
          : '本地 Key 已清除',
        'ok',
      );
    } catch (err) {
      toast(err.message, 'err');
    }
  });
  els.verifyBtn.addEventListener('click', verifyConnection);

  $$('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.classList.add('hidden');
    });
  });
  $$('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => drawWave(state.wavePeaks), 150);
  });

  window.addEventListener('beforeunload', stopStreamAudio);
}

async function init() {
  cacheEls();
  bindEvents();
  drawWave([]);
  try {
    await refreshBootstrap();
  } catch (err) {
    toast(`无法加载配置：${err.message}`, 'err');
    return;
  }
  if (!state.boot.settings.configured) {
    let dismissed = false;
    try { dismissed = localStorage.getItem('mimo-banner-dismissed') === '1'; } catch { /* ignore */ }
    if (dismissed) els.keyBanner.classList.add('hidden');
  }
  updateCharCount();
  els.resultMeta.textContent = state.boot.settings.configured
    ? '参数就绪，点「生成语音」开始'
    : '先在设置里填入 API Key';
}

init();
