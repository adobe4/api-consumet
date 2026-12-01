#!/usr/bin/env node
// FlowMap recorder: turns a FlowMap studio link into an MP4, frame by frame.
//
//   node record.mjs "<record_url>" video.mp4 [--fps 30] [--scale 2] [--png frames/] [--no-audio]
//
// FlowMap is the stage: it acts the video out (camera, hand, marker, pictures). This script opens the studio
// link in a headless browser, freezes the page clock and steps it one frame at a time, so every move is smooth
// and every action lands on its exact second, whatever the speed of the machine. Then ffmpeg encodes the frames
// (and the video's audio track, if it has one) into an MP4. Next to the video it writes <name>.cues.json with
// the second of every action, to sync an edit in Remotion, HyperFrames or any editor.
//
// Needs: Node 18+, Playwright (npm i playwright && npx playwright install chromium) and ffmpeg on the PATH
// (or FFMPEG=/path/to/ffmpeg; Remotion users can point it at Remotion's own ffmpeg).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (name, def) => { const i = args.indexOf(`--${name}`); if (i < 0) return def; const v = args[i + 1]; args.splice(i, 2); return v; };
const bool = (name) => { const i = args.indexOf(`--${name}`); if (i < 0) return false; args.splice(i, 1); return true; };
const fps = Math.max(10, Math.min(60, Number(flag('fps', 30)) || 30));
const scale = Math.max(1, Math.min(4, Number(flag('scale', 2)) || 2));
const pngDir = flag('png', '');
const noAudio = bool('no-audio');
const browserPath = flag('chromium', process.env.CHROMIUM_PATH || '');
const [url, outArg] = args;
if (!url || !/^https?:\/\/.+studio\.html\?k=/.test(url)) {
  console.error('Usage: node record.mjs "<record_url from FlowMap>" video.mp4 [--fps 30] [--scale 2] [--png frames/] [--no-audio]');
  process.exit(1);
}
const out = path.resolve(outArg || 'video.mp4');
const FFMPEG = process.env.FFMPEG || 'ffmpeg';

let chromium;
try { ({ chromium } = await import('playwright')); } catch {
  console.error('Playwright is missing. Install it with:  npm i playwright && npx playwright install chromium');
  process.exit(1);
}

// the frame size in CSS pixels; --scale multiplies it (2 → 1080×1920 for 9:16)
const SIZES = { '9:16': [540, 960], '16:9': [960, 540], '1:1': [720, 720] };
const browser = await chromium.launch({ ...(browserPath ? { executablePath: browserPath } : {}), args: ['--autoplay-policy=no-user-gesture-required'] });
const log = (s) => process.stderr.write(`${s}\n`);
try {
  // first look: which shape is this video?
  const probe = await browser.newPage();
  await probe.goto(url, { waitUntil: 'domcontentloaded' });
  await probe.waitForFunction(() => window.flowmapStudio, null, { timeout: 30000 });
  const info = await probe.evaluate(() => (window.flowmapStudio.error ? { error: window.flowmapStudio.error } : { format: window.flowmapStudio.format, title: window.flowmapStudio.title }));
  await probe.close();
  if (info.error) throw new Error(info.error);
  const [w, h] = SIZES[info.format] || SIZES['16:9'];
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: scale, ignoreHTTPSErrors: process.env.RECORD_IGNORE_HTTPS_ERRORS === '1' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => log(`page error: ${e.message}`));
  await page.clock.install();
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.flowmapStudio, null, { timeout: 30000 });
  await page.evaluate(() => window.flowmapStudio.ready);
  const meta = await page.evaluate(() => ({ ms: window.flowmapStudio.durationMs(), cues: window.flowmapStudio.cues(), audio: window.flowmapStudio.audio, title: window.flowmapStudio.title, style: window.flowmapStudio.style }));
  log(`Recording "${meta.title}" · ${info.format} · ${(meta.ms / 1000).toFixed(1)} s · ${fps} fps · ${w * scale}×${h * scale}`);

  // freeze the clock, start the video, then step it frame by frame
  const t0 = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(t0 + 50);
  await page.evaluate(() => { window.__fmDone = false; window.flowmapStudio.play().then(() => { window.__fmDone = true; }); });
  const step = 1000 / fps;
  // CSS animations (pop-ins, ripples) do not follow the page clock: hold them and move them by hand each frame
  const stepCss = (dt) => page.evaluate((d) => { for (const a of document.getAnimations()) { if (!a.__fm) { a.__fm = 1; a.pause(); a.currentTime = 0; } a.currentTime = (Number(a.currentTime) || 0) + d; } }, dt);

  let enc = null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmap-rec-'));
  let audioFile = '';
  let audioOffset = 0;
  if (meta.audio && !noAudio && !pngDir) {
    const a = await page.evaluate(() => window.flowmapStudio.audioData());
    if (a?.base64) { audioFile = path.join(tmp, `audio.${/wav/.test(a.mime) ? 'wav' : /ogg/.test(a.mime) ? 'ogg' : /mp4|m4a|aac/.test(a.mime) ? 'm4a' : 'mp3'}`); fs.writeFileSync(audioFile, Buffer.from(a.base64, 'base64')); audioOffset = a.offset || 0; }
  }
  if (pngDir) fs.mkdirSync(pngDir, { recursive: true });
  else {
    enc = spawn(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-',
      ...(audioFile ? ['-ss', String(Math.max(0, audioOffset)), '-i', audioFile] : []),
      '-map', '0:v', ...(audioFile ? ['-map', '1:a', '-c:a', 'aac', '-b:a', '192k'] : []),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '17', '-preset', 'medium', '-movflags', '+faststart', '-t', String(meta.ms / 1000 + 0.6), out], { stdio: ['pipe', 'inherit', 'inherit'] });
    enc.on('error', (e) => { log(`ffmpeg failed to start (${e.message}). Install ffmpeg or set FFMPEG=/path/to/ffmpeg.`); process.exit(1); });
  }
  const frameEl = page.locator('.vp-frame');
  const total = Math.ceil((meta.ms + 600) / step);
  for (let i = 0; i < total; i++) {
    const img = await frameEl.screenshot(pngDir ? { type: 'png' } : { type: 'jpeg', quality: 94 });
    if (pngDir) fs.writeFileSync(path.join(pngDir, `${String(i).padStart(5, '0')}.png`), img);
    else if (!enc.stdin.write(img)) await new Promise((res) => enc.stdin.once('drain', res));
    await page.clock.runFor(step);
    await stepCss(step);
    if (i % fps === 0) process.stderr.write(`\r${Math.round((i / total) * 100)}%  `);
    if (await page.evaluate(() => window.__fmDone) && i * step > meta.ms + 500) break;
  }
  process.stderr.write('\r100%  \n');
  if (enc) { enc.stdin.end(); await new Promise((res) => enc.on('close', res)); }
  const base = pngDir ? path.join(pngDir, 'cues.json') : out.replace(/\.[^.]+$/, '') + '.cues.json';
  fs.writeFileSync(base, JSON.stringify({ title: meta.title, style: meta.style, format: info.format, fps, seconds: meta.ms / 1000, width: w * scale, height: h * scale, cues: meta.cues }, null, 2));
  fs.rmSync(tmp, { recursive: true, force: true });
  log(pngDir ? `Frames in ${pngDir} (${fps} fps), cues in ${base}` : `Saved ${out}${audioFile ? ' (with its audio)' : ''} and ${base}`);
} finally {
  await browser.close();
}
