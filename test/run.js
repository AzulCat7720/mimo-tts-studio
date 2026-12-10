/**
 * 端到端自测：启动 mock 上游 + 真实服务，覆盖合成、缓存、MP3、克隆、流式、错误映射与安全边界。
 *   node test/run.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { pcm16ToWav } from '../server/wav.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MOCK_PORT = Number(process.env.TEST_MOCK_PORT || 8911);
const APP_PORT = Number(process.env.TEST_APP_PORT || 8912);
const BASE = `http://127.0.0.1:${APP_PORT}`;
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mimo-tts-test-'));

let passed = 0;
let failed = 0;
const children = [];

function ok(name, extra = '') {
  passed += 1;
  console.log(`  ✓ ${name}${extra ? `  ${extra}` : ''}`);
}

async function check(name, fn) {
  try {
    await fn();
    ok(name);
  } catch (err) {
    failed += 1;
    console.log(`  ✗ ${name}\n      ${err.message.split('\n').join('\n      ')}`);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      /* retry */
    }
    await sleep(120);
  }
  throw new Error(`等待服务超时：${url}`);
}

function startProcess(name, args, env) {
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d.toString(); });
  child.stderr.on('data', (d) => { output += d.toString(); });
  child.on('exit', (code) => {
    if (code !== 0 && code !== null) console.log(`  [${name}] 退出码 ${code}\n${output.slice(-1500)}`);
  });
  children.push(child);
  return { child, log: () => output };
}

async function req(pathname, opts = {}) {
  const res = await fetch(`${BASE}${pathname}`, {
    ...opts,
    headers: { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) },
  });
  const type = res.headers.get('content-type') || '';
  const body = type.includes('json') ? await res.json() : await res.text();
  return { status: res.status, body, headers: res.headers };
}

function makeSampleWav(seconds = 2) {
  const rate = 24000;
  const total = rate * seconds;
  const pcm = Buffer.alloc(total * 2);
  for (let i = 0; i < total; i += 1) {
    const v = Math.sin((2 * Math.PI * 220 * i) / rate) * 0.4;
    pcm.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  return pcm16ToWav(pcm, rate, 1);
}

function parseSse(text) {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n\n')
    .filter(Boolean)
    .map((block) => {
      let event = 'message';
      let data = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      return { event, data };
    });
}

async function main() {
  console.log('\nMiMo TTS Studio · 端到端测试\n');
  const mock = startProcess('mock', ['mock/mock-upstream.js'], { MOCK_PORT: String(MOCK_PORT) });
  const app = startProcess('app', ['server/index.js'], {
    PORT: String(APP_PORT),
    HOST: '127.0.0.1',
    MIMO_API_KEY: 'test-key',
    MIMO_API_BASE_URL: `${MOCK}/v1`,
    MIMO_DATA_DIR: DATA_DIR,
    MIMO_TIMEOUT_MS: '30000',
  });

  try {
    await waitFor(`${MOCK}/health`);
    await waitFor(`${BASE}/api/health`);

    await check('首页返回 GUI HTML', async () => {
      const res = await fetch(`${BASE}/`);
      const html = await res.text();
      assert.equal(res.status, 200);
      assert.match(html, /MiMo TTS Studio/);
      assert.match(html, /\/static\/app\.js/);
    });

    await check('静态资源可访问', async () => {
      const css = await fetch(`${BASE}/static/styles.css`);
      assert.equal(css.status, 200);
      assert.match(css.headers.get('content-type'), /text\/css/);
      const js = await fetch(`${BASE}/static/app.js`);
      assert.equal(js.status, 200);
      assert.match(js.headers.get('content-type'), /javascript/);
    });

    await check('bootstrap 返回模型/音色/配置', async () => {
      const { body } = await req('/api/bootstrap');
      assert.equal(body.ok, true);
      assert.equal(body.models.length, 3);
      assert.equal(body.voices.length, 9);
      assert.equal(body.settings.configured, true);
      assert.match(body.settings.baseUrl, new RegExp(`:${MOCK_PORT}/v1$`));
      assert.ok(!('apiKey' in body.settings), '不应下发明文 Key');
    });

    let basic;
    await check('预置音色合成返回 WAV', async () => {
      const { status, body } = await req('/api/tts', {
        method: 'POST',
        body: JSON.stringify({
          model: 'mimo-v2.5-tts',
          text: '你好，这是一次端到端测试。',
          instruction: '温柔、平静',
          voice: '冰糖',
          format: 'wav',
        }),
      });
      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(body.ok, true);
      assert.equal(body.format, 'wav');
      assert.ok(body.duration > 0.5, `duration=${body.duration}`);
      assert.match(body.url, /^\/api\/audio\/.+\.wav$/);
      basic = body;
    });

    await check('生成文件可播放（支持 Range）', async () => {
      const res = await fetch(`${BASE}${basic.url}`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /audio\/wav/);
      const buf = Buffer.from(await res.arrayBuffer());
      assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
      assert.ok(buf.length > 1000);

      const ranged = await fetch(`${BASE}${basic.url}`, { headers: { Range: 'bytes=0-99' } });
      assert.equal(ranged.status, 206);
      assert.equal((await ranged.arrayBuffer()).byteLength, 100);
    });

    await check('Range 后缀与非法区间按 HTTP 语义处理', async () => {
      const whole = Buffer.from(await (await fetch(`${BASE}${basic.url}`)).arrayBuffer());
      const size = whole.length;
      const suffix = await fetch(`${BASE}${basic.url}`, { headers: { Range: 'bytes=-500' } });
      assert.equal(suffix.status, 206);
      assert.equal(suffix.headers.get('content-range'), `bytes ${size - 500}-${size - 1}/${size}`);
      assert.equal((await suffix.arrayBuffer()).byteLength, 500);

      const inverted = await fetch(`${BASE}${basic.url}`, { headers: { Range: 'bytes=100-50' } });
      assert.equal(inverted.status, 416);
      assert.equal(inverted.headers.get('content-range'), `bytes */${size}`);

      const outOfBounds = await fetch(`${BASE}${basic.url}`, { headers: { Range: 'bytes=999999-' } });
      assert.equal(outOfBounds.status, 416);
    });

    await check('相同请求命中缓存', async () => {
      const { body } = await req('/api/tts', {
        method: 'POST',
        body: JSON.stringify({
          model: 'mimo-v2.5-tts',
          text: '你好，这是一次端到端测试。',
          instruction: '温柔、平静',
          voice: '冰糖',
          format: 'wav',
        }),
      });
      assert.equal(body.cached, true);
      assert.equal(body.id, basic.id);
    });

    await check('MP3 导出', async () => {
      const { body } = await req('/api/tts', {
        method: 'POST',
        body: JSON.stringify({
          model: 'mimo-v2.5-tts',
          text: 'MP3 导出测试。',
          voice: '苏打',
          format: 'mp3',
          useCache: false,
        }),
      });
      assert.equal(body.format, 'mp3');
      const res = await fetch(`${BASE}${body.url}`);
      assert.match(res.headers.get('content-type'), /audio\/mpeg/);
      const buf = Buffer.from(await res.arrayBuffer());
      assert.ok(buf.length > 1000);
      const isMp3 = buf.toString('ascii', 0, 3) === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0);
      assert.ok(isMp3, '文件头不是 MP3');
    });

    await check('音色设计模型（自然语言描述）', async () => {
      const { status, body } = await req('/api/tts', {
        method: 'POST',
        body: JSON.stringify({
          model: 'mimo-v2.5-tts-voicedesign',
          text: '你好，我是被设计出来的声音。',
          instruction: '年轻女性，音色清亮甜美，语速偏快。',
          format: 'wav',
          useCache: false,
        }),
      });
      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(body.voiceLabel, '文本设计音色');
    });

    await check('智能润色模式可以留空正文', async () => {
      const { status, body } = await req('/api/tts', {
        method: 'POST',
        body: JSON.stringify({
          model: 'mimo-v2.5-tts-voicedesign',
          text: '',
          instruction: '二十岁出头的年轻男声，清亮随意。',
          optimizeTextPreview: true,
          format: 'wav',
          useCache: false,
        }),
      });
      assert.equal(status, 200, JSON.stringify(body));
      assert.ok(body.bytes > 1000);
    });

    await check('音色设计缺少描述时被拒绝', async () => {
      const { status, body } = await req('/api/tts', {
        method: 'POST',
        body: JSON.stringify({ model: 'mimo-v2.5-tts-voicedesign', text: '你好', instruction: '' }),
      });
      assert.equal(status, 400);
      assert.match(body.error.message, /音色描述/);
    });

    let sample;
    await check('上传参考音频（WAV → 24k 单声道）', async () => {
      const wav = makeSampleWav(2);
      const dataUrl = `data:audio/wav;base64,${wav.toString('base64')}`;
      const { status, body } = await req('/api/samples', {
        method: 'POST',
        body: JSON.stringify({ name: '测试样本.wav', dataUrl }),
      });
      assert.equal(status, 200, JSON.stringify(body));
      sample = body.sample;
      assert.ok(sample.id);
      assert.ok(sample.duration >= 1.8 && sample.duration <= 2.2, `duration=${sample.duration}`);
    });

    await check('裁剪区间非法时返回 400', async () => {
      const wav = makeSampleWav(3);
      const { status, body } = await req('/api/samples', {
        method: 'POST',
        body: JSON.stringify({
          name: 'bad-trim.wav',
          dataUrl: `data:audio/wav;base64,${wav.toString('base64')}`,
          start: 2,
          end: 1,
        }),
      });
      assert.equal(status, 400);
      assert.match(body.error.message, /终点/);
    });

    await check('损坏的参考音频返回 400 且不泄露路径', async () => {
      const bad = Buffer.alloc(2048, 7);
      bad.write('RIFF', 0, 'ascii');
      bad.write('WAVE', 8, 'ascii');
      const { status, body } = await req('/api/samples', {
        method: 'POST',
        body: JSON.stringify({ name: 'broken.wav', dataUrl: `data:audio/wav;base64,${bad.toString('base64')}` }),
      });
      assert.equal(status, 400);
      assert.equal(body.error.code, 'sample_decode_failed');
      assert.ok(!/\/(tmp|home|job-)/.test(body.error.message), '错误信息里不应出现本地路径');
    });

    await check('参考音频可试听', async () => {
      const res = await fetch(`${BASE}/api/samples/${sample.id}/audio`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /audio\/wav/);
    });

    await check('音色克隆合成', async () => {
      const { status, body } = await req('/api/tts', {
        method: 'POST',
        body: JSON.stringify({
          model: 'mimo-v2.5-tts-voiceclone',
          text: '这是用参考音频克隆出来的声音。',
          sampleId: sample.id,
          format: 'wav',
          useCache: false,
        }),
      });
      assert.equal(status, 200, JSON.stringify(body));
      assert.match(body.voiceLabel, /测试样本/);
    });

    await check('克隆缺少参考音频时报错', async () => {
      const { status, body } = await req('/api/tts', {
        method: 'POST',
        body: JSON.stringify({ model: 'mimo-v2.5-tts-voiceclone', text: '你好', sampleId: '' }),
      });
      assert.equal(status, 400);
      assert.match(body.error.message, /参考音频/);
    });

    await check('流式合成返回分片与落盘文件', async () => {
      const res = await fetch(`${BASE}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'mimo-v2.5-tts',
          text: '流式播放测试，一二三四五六七八九十。',
          voice: '茉莉',
          format: 'wav',
        }),
      });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /text\/event-stream/);
      const events = parseSse(await res.text());
      const chunks = events.filter((e) => e.event === 'chunk');
      const done = events.find((e) => e.event === 'done');
      assert.ok(chunks.length >= 2, `chunks=${chunks.length}`);
      assert.ok(done, '没有 done 事件');
      const payload = JSON.parse(done.data);
      assert.match(payload.url, /\.wav$/);
      const file = await fetch(`${BASE}${payload.url}`);
      assert.equal(file.status, 200);
    });

    await check('流式请求也能命中缓存', async () => {
      const text = '流式缓存测试：同一段文字第二次应该直接复用。';
      const first = parseSse(await (await fetch(`${BASE}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'mimo-v2.5-tts', text, voice: '茉莉', format: 'wav' }),
      })).text());
      const firstDone = JSON.parse(first.find((e) => e.event === 'done').data);
      assert.ok(firstDone.chunks >= 1);

      const second = parseSse(await (await fetch(`${BASE}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'mimo-v2.5-tts', text, voice: '茉莉', format: 'wav' }),
      })).text());
      const secondDone = JSON.parse(second.find((e) => e.event === 'done').data);
      assert.equal(secondDone.cached, true);
      assert.equal(secondDone.id, firstDone.id);
      assert.equal(second.filter((e) => e.event === 'chunk').length, 0);
    });

    await check('流式中途断开：服务存活且不落盘', async () => {
      const before = (await req('/api/history')).body.items.length;
      const controller = new AbortController();
      const res = await fetch(`${BASE}/api/tts/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'mimo-v2.5-tts', text: '客户端断开测试，'.repeat(7), voice: '冰糖' }),
        signal: controller.signal,
      });
      const reader = res.body.getReader();
      await reader.read();
      controller.abort();
      await sleep(900);
      const health = await fetch(`${BASE}/api/health`);
      assert.equal(health.status, 200);
      const after = (await req('/api/history')).body.items;
      assert.equal(after.length, before, '断开后不应新增历史');
    });

    await check('长文本自动分段拼接', async () => {
      const sentence = '这是一句用于测试长文本自动分段与拼接的普通句子。';
      const text = sentence.repeat(30); // ~750 字
      const { status, body } = await req('/api/tts', {
        method: 'POST',
        body: JSON.stringify({ model: 'mimo-v2.5-tts', text, voice: '白桦', format: 'wav', useCache: false }),
      });
      assert.equal(status, 200, JSON.stringify(body));
      assert.ok(body.segments >= 2, `segments=${body.segments}`);
      assert.ok(body.duration > 1, `duration=${body.duration}`);
    });

    await check('长文本分段保留开头的整体风格标签', async () => {
      const text = `(唱歌)${'这是一句用于测试的歌词。'.repeat(60)}`;
      const { status, body } = await req('/api/tts', {
        method: 'POST',
        body: JSON.stringify({ model: 'mimo-v2.5-tts', text, voice: '冰糖', format: 'wav', useCache: false }),
      });
      assert.equal(status, 200, JSON.stringify(body));
      assert.ok(body.segments >= 2, `segments=${body.segments}`);
      assert.equal(body.requests.length, body.segments);
      for (const request of body.requests) {
        const assistant = request.messages.find((m) => m.role === 'assistant');
        assert.ok(assistant.content.startsWith('(唱歌)'), `段首丢了标签: ${assistant.content.slice(0, 20)}`);
      }
    });

    await check('splitText：不切断 emoji、保留换行与整体标签', async () => {
      const { splitText } = await import('../server/index.js');
      const segments = splitText(`${'a'.repeat(499)}😀${'。'.repeat(5)}`, 500);
      const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
      for (const segment of segments) assert.ok(!lone.test(segment), '出现孤立代理对');

      const newlines = splitText('第一段。\n\n第二段。', 500);
      assert.equal(newlines.join(''), '第一段。\n\n第二段。');

      const tagged = splitText(`(温柔)${'这是一句。'.repeat(100)}`, 100);
      assert.ok(tagged.length > 1);
      assert.ok(tagged.every((segment) => segment.startsWith('(温柔)')));
    });

    await check('正好 8000 字不被误拒', async () => {
      const text = '字'.repeat(8000);
      const { status, body } = await req('/api/tts', {
        method: 'POST',
        body: JSON.stringify({ model: 'mimo-v2.5-tts', text, voice: '冰糖', format: 'wav', useCache: false }),
      });
      assert.equal(status, 200, JSON.stringify(body));
      assert.ok(body.segments >= 2);
    });

    await check('text 传对象被拒绝', async () => {
      const { status, body } = await req('/api/tts', {
        method: 'POST',
        body: JSON.stringify({ model: 'mimo-v2.5-tts', text: { a: 1 }, voice: '冰糖' }),
      });
      assert.equal(status, 400);
      assert.match(body.error.message, /字符串/);
    });

    await check('未知模型被拒绝', async () => {
      const { status, body } = await req('/api/tts', {
        method: 'POST',
        body: JSON.stringify({ model: 'gpt-4o-tts', text: '你好' }),
      });
      assert.equal(status, 400);
      assert.match(body.error.message, /未知模型/);
    });

    await check('错误 Key 映射为可读的 auth 错误', async () => {
      await req('/api/settings', { method: 'POST', body: JSON.stringify({ apiKey: 'bad-key' }) });
      const { status, body } = await req('/api/tts', {
        method: 'POST',
        body: JSON.stringify({ model: 'mimo-v2.5-tts', text: '鉴权测试', voice: '冰糖' }),
      });
      assert.equal(status, 401);
      assert.equal(body.error.code, 'auth_error');
      assert.ok(body.error.message.length > 4);
      await req('/api/settings', { method: 'POST', body: JSON.stringify({ apiKey: 'test-key' }) });
    });

    await check('粘贴完整 endpoint 也能规范化 Base URL', async () => {
      await req('/api/settings', {
        method: 'POST',
        body: JSON.stringify({ baseUrl: `${MOCK}/v1/chat/completions` }),
      });
      const boot = await req('/api/bootstrap');
      assert.equal(boot.body.settings.baseUrl, `${MOCK}/v1`);
      await req('/api/settings', { method: 'POST', body: JSON.stringify({ baseUrl: `${MOCK}/v1` }) });
    });

    await check('Base URL 自带 query 不会被拼坏', async () => {
      await req('/api/settings', {
        method: 'POST',
        body: JSON.stringify({ baseUrl: `${MOCK}/v1?tenant=demo` }),
      });
      const boot = await req('/api/bootstrap');
      assert.equal(boot.body.settings.baseUrl, `${MOCK}/v1?tenant=demo`);
      await req('/api/settings', { method: 'POST', body: JSON.stringify({ baseUrl: `${MOCK}/v1` }) });
    });

    await check('非法 Base URL 返回 400 且不破坏现有配置', async () => {
      const { status, body } = await req('/api/settings', {
        method: 'POST',
        body: JSON.stringify({ baseUrl: 'not a url' }),
      });
      assert.equal(status, 400);
      assert.match(body.error.message, /URL/);
      const boot = await req('/api/bootstrap');
      assert.equal(boot.body.settings.baseUrl, `${MOCK}/v1`);
    });

    await check('验证连接接口', async () => {
      const { status, body } = await req('/api/verify', { method: 'POST', body: '{}' });
      assert.equal(status, 200, JSON.stringify(body));
      assert.ok(body.bytes > 1000);
      assert.ok(body.elapsedMs >= 0);
    });

    await check('历史记录可列出与删除', async () => {
      const list = await req('/api/history');
      assert.ok(list.body.items.length >= 4, `items=${list.body.items.length}`);
      const target = list.body.items[0];
      const del = await req(`/api/history/${target.id}`, { method: 'DELETE' });
      assert.equal(del.body.ok, true);
      const after = await req('/api/history');
      assert.ok(!after.body.items.find((i) => i.id === target.id));
    });

    await check('路径穿越被拦截', async () => {
      const res = await fetch(`${BASE}/api/audio/${encodeURIComponent('../config.json')}`);
      assert.ok([400, 404].includes(res.status), `status=${res.status}`);
      const res2 = await fetch(`${BASE}/static/..%2f..%2fserver%2findex.js`);
      assert.ok([400, 404].includes(res2.status), `status=${res2.status}`);
    });

    await check('跨站 Origin 改配置被拒绝（Key 不能被 CSRF 套走）', async () => {
      const before = (await req('/api/bootstrap')).body.settings.baseUrl;
      const res = await fetch(`${BASE}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
        body: JSON.stringify({ baseUrl: 'https://evil.example/v1' }),
      });
      assert.equal(res.status, 403);
      assert.equal((await req('/api/bootstrap')).body.settings.baseUrl, before);
    });

    await check('text/plain 的简单请求被 415 拒绝', async () => {
      const res = await fetch(`${BASE}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ baseUrl: 'https://evil.example/v1' }),
      });
      assert.equal(res.status, 415);
    });

    await check('health 不泄露 Key 掩码', async () => {
      const res = await req('/api/health');
      assert.equal(res.body.ok, true);
      assert.equal(res.body.configured, true);
      assert.ok(!('keyMasked' in res.body));
    });

    await check('超大请求体返回 413 而不是断开连接', async () => {
      const huge = JSON.stringify({ model: 'mimo-v2.5-tts', text: 'a'.repeat(33 * 1024 * 1024) });
      const res = await fetch(`${BASE}/api/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: huge,
      });
      assert.equal(res.status, 413);
      const body = await res.json();
      assert.match(body.error.message, /过大/);
    });

    await check('非法百分号编码返回 400', async () => {
      const res = await fetch(`${BASE}/static/%E0%A4%A`);
      assert.equal(res.status, 400);
    });

    await check('清空历史', async () => {
      const { body } = await req('/api/history', { method: 'DELETE' });
      assert.equal(body.ok, true);
      const list = await req('/api/history');
      assert.equal(list.body.items.length, 0);
    });

    await check('页面脚本无语法错误（node --check）', async () => {
      const { execFileSync } = await import('node:child_process');
      execFileSync(process.execPath, ['--check', path.join(ROOT, 'public/app.js')]);
    });
  } finally {
    for (const child of children) {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
    }
    await sleep(300);
    try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  for (const child of children) {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  }
  process.exit(1);
});
