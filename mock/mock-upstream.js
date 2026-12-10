/**
 * 本地假上游：模拟 MiMo /chat/completions 的返回格式，用于离线自测和 UI 预览。
 *
 *   node mock/mock-upstream.js            # 监听 8899
 *   MIMO_API_BASE_URL=http://127.0.0.1:8899/v1 node server/index.js
 *
 * 它只生成一段合成的“说话感”音调，不调用任何真实模型。
 */
import http from 'node:http';
import { pcm16ToWav } from '../server/wav.js';

const PORT = Number(process.env.MOCK_PORT || 8899);
const SAMPLE_RATE = 24000;

function synthesize({ seconds = 1.8, seed = 1 } = {}) {
  const total = Math.floor(SAMPLE_RATE * seconds);
  const pcm = Buffer.alloc(total * 2);
  for (let i = 0; i < total; i += 1) {
    const t = i / SAMPLE_RATE;
    // 每 0.28 秒一个“音节”包络，叠加两个共振峰，听感更接近人声
    const syllable = Math.floor(t / 0.28);
    const local = t % 0.28;
    const env = Math.min(1, local / 0.04) * Math.exp(-local * 6.5);
    const base = 150 + ((syllable + seed) % 4) * 22;
    const v =
      Math.sin(2 * Math.PI * base * t) * 0.55 +
      Math.sin(2 * Math.PI * base * 2.4 * t) * 0.22 +
      Math.sin(2 * Math.PI * base * 3.7 * t) * 0.1;
    const sample = Math.max(-1, Math.min(1, v * env * 0.6));
    pcm.writeInt16LE(Math.round(sample * 32767), i * 2);
  }
  return pcm;
}

function reply(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(data);
}

function errorBody(message, code = 'Param Incorrect') {
  return { error: { message, type: 'invalid_request_error', code } };
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function validate(payload) {
  const model = payload.model;
  const allowed = ['mimo-v2.5-tts', 'mimo-v2.5-tts-voicedesign', 'mimo-v2.5-tts-voiceclone'];
  if (!allowed.includes(model)) return 'model not found';
  const messages = payload.messages;
  if (!Array.isArray(messages)) return 'messages is required';
  const assistant = messages.find((m) => m.role === 'assistant');
  if (model === 'mimo-v2.5-tts-voicedesign') {
    const user = messages.find((m) => m.role === 'user');
    if (!user || !user.content) return 'voicedesign requires user message with description';
    if (payload.audio?.voice) return 'voice is not allowed for voicedesign';
    if (!assistant && !payload.audio?.optimize_text_preview) {
      return 'assistant message with text is required';
    }
  } else if (!assistant || typeof assistant.content !== 'string') {
    return 'assistant message with text is required';
  }
  if (model === 'mimo-v2.5-tts-voiceclone') {
    const voice = payload.audio?.voice;
    if (typeof voice !== 'string' || !voice.startsWith('data:')) return 'voice data url is required for voiceclone';
  }
  if (model === 'mimo-v2.5-tts' && !payload.audio?.voice) return 'voice is required';
  if (!payload.audio?.format) return 'audio.format is required';
  return '';
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    return reply(res, 200, { ok: true, mock: true });
  }
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
    return reply(res, 404, errorBody('not found', 'NotFound'));
  }

  const apiKey = req.headers['api-key'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!apiKey) return reply(res, 401, errorBody('missing api key', 'Unauthorized'));
  if (apiKey === 'bad-key') return reply(res, 401, errorBody('invalid api key', 'Unauthorized'));
  if (apiKey === 'rate-key') return reply(res, 429, errorBody('rate limit exceeded', 'RateLimitExceeded'));

  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch {
    return reply(res, 400, errorBody('invalid json'));
  }
  const problem = validate(payload);
  if (problem) return reply(res, 400, errorBody(problem));

  const text = payload.messages.find((m) => m.role === 'assistant')?.content || '这是一段由模型补全的示例台词。';
  const seed = Array.from(text).reduce((acc, ch) => acc + ch.codePointAt(0), 0) % 5;
  const seconds = Math.min(4, Math.max(0.9, Array.from(text).length * 0.09));
  const pcm = synthesize({ seconds, seed });

  if (payload.stream) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    const chunkSize = 2400 * 2; // 0.1s
    const chunks = [];
    for (let i = 0; i < pcm.length; i += chunkSize) chunks.push(pcm.subarray(i, i + chunkSize));
    let index = 0;
    const timer = setInterval(() => {
      if (index >= chunks.length) {
        clearInterval(timer);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      const delta = {
        id: 'chatcmpl-mock',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { audio: { data: chunks[index].toString('base64') } } }],
      };
      res.write(`data: ${JSON.stringify(delta)}\n\n`);
      index += 1;
    }, 35);
    req.on('close', () => clearInterval(timer));
    return;
  }

  const wav = pcm16ToWav(pcm, SAMPLE_RATE, 1);
  reply(res, 200, {
    id: 'chatcmpl-mock',
    object: 'chat.completion',
    model: payload.model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: '',
          audio: { data: wav.toString('base64'), format: 'wav' },
        },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`mock MiMo upstream → http://127.0.0.1:${PORT}/v1`);
});
