/**
 * 开发用：通过 Firefox WebDriver BiDi 实际点一遍界面并截图（不进入交付路径）。
 *   firefox --headless --remote-debugging-port 9222 about:blank
 *   node tools/ui-check.mjs http://127.0.0.1:7788/
 */
import fs from 'node:fs';
import path from 'node:path';

const url = process.argv[2] || 'http://127.0.0.1:7788/';
const outDir = process.argv[3] || '.shots';
fs.mkdirSync(outDir, { recursive: true });

const ws = new WebSocket('ws://127.0.0.1:9222/session');
let nextId = 0;
const pending = new Map();

const pageErrors = [];
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.method === 'log.entryAdded' && ['error', 'warn'].includes(msg.params?.level)) {
    pageErrors.push(`[${msg.params.level}] ${msg.params.text}`);
  }
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(`${msg.error}: ${msg.message}`));
    else resolve(msg.result);
  }
});

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let context;

async function evaluate(expression) {
  const res = await send('script.evaluate', {
    expression,
    target: { context },
    awaitPromise: true,
    resultOwnership: 'none',
  });
  if (res.type === 'exception') throw new Error(res.exceptionDetails?.text || '页面脚本异常');
  return res.result?.value;
}

async function waitFor(expression, timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await evaluate(expression)) return true;
    await sleep(150);
  }
  throw new Error(`等待条件超时: ${expression}`);
}

async function shot(name) {
  const res = await send('browsingContext.captureScreenshot', { context, origin: 'viewport' });
  const file = path.join(outDir, name);
  fs.writeFileSync(file, Buffer.from(res.data, 'base64'));
  console.log('  ✓', file);
}

ws.addEventListener('open', async () => {
  try {
    await send('session.new', { capabilities: { alwaysMatch: {} } });
    try { await send('session.subscribe', { events: ['log.entryAdded'] }); } catch { /* ignore */ }
    const tree = await send('browsingContext.getTree', {});
    context = tree.contexts[0].context;
    await send('browsingContext.setViewport', {
      context,
      viewport: { width: 1440, height: 1100 },
      devicePixelRatio: 1,
    });
    await send('browsingContext.navigate', { context, url, wait: 'complete' });
    await waitFor("document.querySelectorAll('.voice-card').length === 9");
    await waitFor("document.querySelectorAll('.chip.tag').length >= 10");
    console.log('  ✓ 音色卡与标签已渲染');

    await evaluate(`[...document.querySelectorAll('.voice-card')].find(b => b.dataset.voice === '冰糖').click()`);
    await evaluate(`(() => {
      const t = document.getElementById('text');
      t.value = '(温柔)晚上好，欢迎收听今晚的节目。[停顿]窗外的雨下了一整天，城市终于安静下来。';
      t.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('generateBtn').click();
    })()`);
    await waitFor("!document.getElementById('downloadBtn').classList.contains('disabled')", 15000);
    await sleep(1200);
    const info = await evaluate(`JSON.stringify({
      voice: document.getElementById('resultVoice').textContent,
      meta: document.getElementById('resultMeta').textContent,
      wave: document.getElementById('waveform').toDataURL().length,
      history: document.getElementById('historyCount').textContent,
      player: document.getElementById('player').getAttribute('src'),
      badge: document.getElementById('resultBadge').textContent,
      chars: document.getElementById('charCount').textContent,
      bars: document.querySelectorAll('.voice-card').length
    })`);
    console.log('  生成结果:', info);
    await shot('02-generated.png');

    await evaluate(`document.querySelector('.tab[data-model="mimo-v2.5-tts-voicedesign"]').click()`);
    await sleep(350);
    console.log('  设计页:', await evaluate(`JSON.stringify({pane: document.getElementById('paneDesign').className, preset: document.getElementById('panePreset').className, active: document.querySelector('.tab.active').dataset.model})`));
    await shot('03-design.png');

    await evaluate(`document.querySelector('.tab[data-model="mimo-v2.5-tts-voiceclone"]').click()`);
    await evaluate(`(() => { const chip = document.querySelector('.sample-chip'); if (chip && !chip.classList.contains('active')) chip.click(); })()`);
    await sleep(350);
    console.log('  克隆页:', await evaluate(`JSON.stringify({pane: document.getElementById('paneClone').className, active: document.querySelector('.tab.active').dataset.model, samples: document.querySelectorAll('.sample-chip').length})`));
    await shot('04-clone.png');

    await evaluate(`document.getElementById('settingsBtn').click()`);
    await sleep(350);
    await shot('05-settings.png');
    await evaluate(`document.querySelector('[data-close="settingsModal"]').click()`);

    // 流式播放：切回预置音色并开启流式
    await evaluate(`(() => {
      document.querySelector('[data-model="mimo-v2.5-tts"]').click();
      document.getElementById('streamToggle').click();
      const t = document.getElementById('text');
      t.value = '这是流式播放测试，声音应该边生成边播放。';
      t.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('generateBtn').click();
    })()`);
    await sleep(700);
    await shot('06-streaming.png');
    await waitFor("document.getElementById('resultBadge').textContent === '流式生成'", 20000);
    await sleep(400);
    const streamInfo = await evaluate(`JSON.stringify({
      voice: document.getElementById('resultVoice').textContent,
      meta: document.getElementById('resultMeta').textContent,
      live: !document.getElementById('waveLive').classList.contains('hidden'),
      history: document.getElementById('historyCount').textContent
    })`);
    console.log('  流式结果:', streamInfo);
    await shot('07-stream-done.png');

    if (pageErrors.length) console.log('  页面警告/错误:\n   - ' + pageErrors.join('\n   - '));
    else console.log('  页面无 JS 错误');
    try { await send('session.end', {}); } catch { /* ignore */ }
    ws.close();
    process.exit(0);
  } catch (err) {
    console.error('UI 检查失败:', err.message);
    try { await shot('99-error.png'); } catch { /* ignore */ }
    try { await send('session.end', {}); } catch { /* ignore */ }
    process.exit(1);
  }
});

ws.addEventListener('error', (err) => {
  console.error('WebSocket 连接失败:', err.message || err);
  process.exit(1);
});
