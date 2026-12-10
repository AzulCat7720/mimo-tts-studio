/**
 * 用 Firefox 的 WebDriver BiDi 接口给页面截图（仅开发时校验 UI 用）。
 *   node tools/shot.mjs <url> <out.png> [width] [height] [waitMs]
 * 需要先启动：firefox --headless --remote-debugging-port 9222 about:blank
 */
import fs from 'node:fs';

const [, , url, out, w = '1440', h = '1100', waitMs = '2200'] = process.argv;
if (!url || !out) {
  console.error('用法: node tools/shot.mjs <url> <out.png> [w] [h] [waitMs]');
  process.exit(1);
}

const ws = new WebSocket('ws://127.0.0.1:9222/session');
let nextId = 0;
const pending = new Map();

ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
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

ws.addEventListener('open', async () => {
  try {
    await send('session.new', { capabilities: { alwaysMatch: {} } });
    const tree = await send('browsingContext.getTree', {});
    const context = tree.contexts[0].context;
    await send('browsingContext.setViewport', {
      context,
      viewport: { width: Number(w), height: Number(h) },
      devicePixelRatio: 1,
    });
    await send('browsingContext.navigate', { context, url, wait: 'complete' });
    await sleep(Number(waitMs));
    const shot = await send('browsingContext.captureScreenshot', { context, origin: 'viewport' });
    fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
    console.log(`saved ${out}`);
    try { await send('session.end', {}); } catch { /* ignore */ }
    ws.close();
    process.exit(0);
  } catch (err) {
    console.error('截图失败:', err.message);
    process.exit(1);
  }
});

ws.addEventListener('error', (err) => {
  console.error('WebSocket 连接失败:', err.message || err);
  process.exit(1);
});
