// The studio: a clean stage for recording one video (no login, no controls). An agent's recorder opens
// /studio.html?k=<signed key>, waits for window.flowmapStudio.ready, then plays it and captures every frame.
import { openVideoPlayer } from './board/video.js';

const key = new URLSearchParams(location.search).get('k') || '';
const msg = document.getElementById('studio-msg');
const fail = (text) => { msg.textContent = text; window.flowmapStudio = { error: text, ready: Promise.reject(new Error(text)) }; window.flowmapStudio.ready.catch(() => {}); };

async function start() {
  if (!key) return fail('This studio link is not complete.');
  let out;
  try {
    const r = await fetch(`/api/studio/${encodeURIComponent(key)}`);
    out = await r.json();
    if (!r.ok) return fail(out.error || 'This studio link does not work.');
  } catch { return fail('Could not reach FlowMap.'); }
  msg.remove();
  const board = { ...out.board, version: out.board.version || 0 };
  // a recorder may try another background without changing the video: &floor=grid&theme=dark&color=charcoal
  const q = new URLSearchParams(location.search), look = {};
  for (const k of ['floor', 'theme', 'color']) if (q.get(k)) look[k] = q.get(k);
  const video = Object.keys(look).length ? { ...out.video, background: { ...(out.video.background || {}), ...look } } : out.video;
  const player = openVideoPlayer({ board, video, share: { studio: key }, studio: true, onClose: () => {} });
  window.flowmapStudio = player.studio;
  player.studio.ready.then(() => document.documentElement.classList.add('studio-ready'));
}
start();
