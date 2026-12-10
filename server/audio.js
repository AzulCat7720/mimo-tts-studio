import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { TMP_DIR, ensureDirs } from './config.js';
import { wavDuration } from './wav.js';

export function run(cmd, args, { timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err?.message || err) });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      resolve({ code: -1, stdout, stderr: `${stderr}\n[timeout]` });
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(err?.message || err) });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

async function tempDir() {
  ensureDirs();
  const dir = path.join(TMP_DIR, `job-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

async function cleanup(dir) {
  try {
    await fs.rm(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

let capabilityPromise = null;

/** 启动时探测一次 ffmpeg / ffprobe / libmp3lame 是否可用。 */
export function probeCapabilities(force = false) {
  if (!capabilityPromise || force) {
    capabilityPromise = (async () => {
      const ff = await run('ffmpeg', ['-hide_banner', '-version'], { timeoutMs: 10000 });
      const fp = await run('ffprobe', ['-hide_banner', '-version'], { timeoutMs: 10000 });
      let lame = false;
      if (ff.code === 0) {
        const enc = await run('ffmpeg', ['-hide_banner', '-encoders'], { timeoutMs: 10000 });
        lame = /\blibmp3lame\b/.test(enc.stdout);
      }
      return {
        ffmpeg: ff.code === 0,
        ffprobe: fp.code === 0,
        mp3: ff.code === 0 && lame,
        version: (ff.stdout.split('\n')[0] || '').trim(),
      };
    })();
  }
  return capabilityPromise;
}

/** 把任意音频 buffer 转成 mp3。ffmpeg 不可用时抛错。 */
export async function toMp3(inputBuffer) {
  const caps = await probeCapabilities();
  if (!caps.mp3) throw new Error('当前环境没有可用的 ffmpeg/libmp3lame，无法导出 MP3，请改用 WAV');
  const dir = await tempDir();
  try {
    const input = path.join(dir, 'in.audio');
    const output = path.join(dir, 'out.mp3');
    await fs.writeFile(input, inputBuffer);
    const { code, stderr } = await run('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', input,
      '-vn', '-codec:a', 'libmp3lame', '-q:a', '2',
      output,
    ]);
    if (code !== 0) throw new Error(`ffmpeg 转 MP3 失败：${stderr.trim().slice(-400) || code}`);
    return await fs.readFile(output);
  } finally {
    await cleanup(dir);
  }
}

/**
 * 规范化音色克隆的参考音频：转单声道 24kHz 16bit WAV，
 * 可按秒截取片段（长音频只取最有用的一小段，避免超过 API 的 10MB base64 限制）。
 */
export async function normalizeSample(inputBuffer, extInput, { start, end } = {}) {
  const caps = await probeCapabilities();
  if (!caps.ffmpeg) throw new Error('音色克隆需要本机安装 ffmpeg 来处理参考音频');
  const ext = String(extInput || 'wav').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'wav';
  const dir = await tempDir();
  try {
    const input = path.join(dir, `in.${ext}`);
    const output = path.join(dir, 'out.wav');
    await fs.writeFile(input, inputBuffer);
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', input];
    const s = Number(start);
    const e = Number(end);
    if (Number.isFinite(s) && s > 0) args.push('-ss', String(s));
    if (Number.isFinite(e) && e > s && s >= 0) args.push('-t', String(e - s));
    args.push('-vn', '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', output);
    const { code, stderr } = await run('ffmpeg', args, { timeoutMs: 180000 });
    if (code !== 0) throw new Error(`参考音频转换失败（文件可能损坏或格式不支持）：${stderr.trim().slice(-400)}`);
    const wav = await fs.readFile(output);
    return { wav, duration: wavDuration(wav) };
  } finally {
    await cleanup(dir);
  }
}

/** 长文本分段合成后拼接（重编码为 24k 单声道，保证头尾干净）。 */
export async function concatWavs(buffers) {
  if (buffers.length === 1) return buffers[0];
  const caps = await probeCapabilities();
  if (!caps.ffmpeg) throw new Error('长文本分段合成后拼接需要 ffmpeg');
  const dir = await tempDir();
  try {
    const listLines = [];
    for (let i = 0; i < buffers.length; i += 1) {
      const file = path.join(dir, `part-${i}.wav`);
      await fs.writeFile(file, buffers[i]);
      listLines.push(`file '${file.replace(/'/g, "'\\''")}'`);
    }
    const list = path.join(dir, 'list.txt');
    await fs.writeFile(list, `${listLines.join('\n')}\n`);
    const output = path.join(dir, 'out.wav');
    const { code, stderr } = await run('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'concat', '-safe', '0', '-i', list,
      '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', output,
    ], { timeoutMs: 300000 });
    if (code !== 0) throw new Error(`分段音频拼接失败：${stderr.trim().slice(-400)}`);
    return await fs.readFile(output);
  } finally {
    await cleanup(dir);
  }
}

/** MP3 时长用 ffprobe 读；失败返回 null。 */
export async function audioDuration(buffer, ext) {
  if (ext === 'wav') {
    const d = wavDuration(buffer);
    if (d != null) return d;
  }
  const caps = await probeCapabilities();
  if (!caps.ffprobe) return null;
  const dir = await tempDir();
  try {
    const input = path.join(dir, `in.${ext}`);
    await fs.writeFile(input, buffer);
    const { code, stdout } = await run('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1', input,
    ], { timeoutMs: 20000 });
    if (code !== 0) return null;
    const value = Number.parseFloat(stdout.trim());
    return Number.isFinite(value) ? value : null;
  } finally {
    await cleanup(dir);
  }
}
