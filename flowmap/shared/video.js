// Videos made from a board: a script of scenes the player acts out on the board itself. Each scene has a
// voiceover line, a camera move, items to reveal, and hand actions (point, tap, circle, underline, arrows,
// handwriting, dragging things around, shaking while talking). Shared by the server (AI tools, saving) and the
// browser (the player), so both read and check scripts the same way.

export const VIDEO_FORMATS = ['16:9', '9:16', '1:1'];
// yapper: a TikTok talker pointing at a phone screen — no captions, a big finger, scrolling from screen to screen
export const VIDEO_STYLES = ['explainer', 'documentary', 'tutorial', 'reel', 'yapper'];
export const HAND_KINDS = ['hand', 'cursor', 'pen', 'custom', 'none'];
export const HAND_SKINS = ['light', 'medium', 'tan', 'brown', 'dark'];
export const CAPTIONS = ['off', 'line', 'words'];
export const CAMERA_MOVES = ['glide', 'cut', 'drift', 'scroll'];
// what the hand (or the video) can do inside a scene
export const STEP_KINDS = ['scroll', 'point', 'tap', 'circle', 'underline', 'box', 'arrow', 'check', 'cross', 'draw', 'write', 'drag', 'shake', 'wave',
  'highlight', 'zoom', 'reveal', 'hide', 'pause', 'hand-off', 'hand-on'];
export const VIDEO_LIMITS = { videos: 20, scenes: 80, steps: 30, say: 1500, size: 250_000 };

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v, d, lo, hi) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const pick = (v, list, d) => (list.includes(v) ? v : d);
const idOk = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(v);
const ids = (v, max = 40) => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []).filter(idOk).slice(0, max);
const color = (v) => (typeof v === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : '');
let seq = 0;
export const videoId = () => `v${Date.now().toString(36)}${(seq++ % 1296).toString(36).padStart(2, '0')}`;

function cleanPoint(p) {
  if (Array.isArray(p)) return { x: num(p[0], 0, -1e5, 1e5), y: num(p[1], 0, -1e5, 1e5) };
  const o = obj(p);
  if (Number.isFinite(o.x) && Number.isFinite(o.y)) return { x: num(o.x, 0, -1e5, 1e5), y: num(o.y, 0, -1e5, 1e5) };
  return null;
}
function cleanStep(raw) {
  const s = obj(raw);
  const kind = pick(s.do, STEP_KINDS, null);
  if (!kind) return null;
  const out = { do: kind };
  if (idOk(s.target)) out.target = s.target;
  if (idOk(s.to)) out.to = s.to; else { const p = cleanPoint(s.to); if (p) out.to = p; }
  if (Array.isArray(s.points)) { const pts = s.points.slice(0, 300).map(cleanPoint).filter(Boolean); if (pts.length >= 2) out.points = pts; }
  if (Number.isFinite(s.at)) out.at = num(s.at, 0, 0, 300);
  if (Number.isFinite(s.ms)) out.ms = num(s.ms, 800, 80, 30000);
  if (Number.isFinite(s.zoom)) out.zoom = num(s.zoom, 1, 0.2, 6);
  const c = color(s.color); if (c) out.color = c;
  const t = str(s.text, 200).trim(); if (t) out.text = t;
  return out;
}
function cleanScene(raw, i) {
  const s = obj(raw);
  const cam = obj(s.camera);
  const camera = {};
  const targets = ids(cam.target ?? cam.targets);
  if (targets.length) camera.target = targets;
  if (cam.target === 'all' || cam.target === 'board') camera.all = true;
  if (Number.isFinite(cam.zoom)) camera.zoom = num(cam.zoom, 1, 0.2, 6);
  camera.move = pick(cam.move, CAMERA_MOVES, '');
  return {
    id: idOk(s.id) ? s.id : `s${i + 1}`,
    say: str(s.say, VIDEO_LIMITS.say).trim(),
    title: str(s.title, 140).trim(),
    subtitle: str(s.subtitle, 200).trim(),
    camera,
    show: ids(s.show, 200),
    hide: ids(s.hide, 200),
    steps: (Array.isArray(s.steps) ? s.steps : []).slice(0, VIDEO_LIMITS.steps).map(cleanStep).filter(Boolean),
    hold: num(s.hold, 0.4, 0, 30),
    keepInk: !!s.keepInk,
  };
}
export function sanitizeVideo(raw) {
  const v = obj(raw);
  const voice = obj(v.voice), hand = obj(v.hand);
  const style = pick(v.style, VIDEO_STYLES, 'explainer');
  const tall = style === 'reel' || style === 'yapper';
  const format = pick(v.format, VIDEO_FORMATS, tall ? '9:16' : '16:9');
  return {
    id: idOk(v.id) ? v.id : videoId(),
    title: str(v.title, 120).trim() || 'Untitled video',
    style, format,
    voice: { on: voice.on !== false, lang: str(voice.lang, 16).trim() || 'en', rate: num(voice.rate, 1, 0.5, 2), pitch: num(voice.pitch, 1, 0.5, 2), name: str(voice.name, 80) },
    captions: pick(v.captions, CAPTIONS, style === 'reel' ? 'words' : style === 'yapper' ? 'off' : 'line'),
    hand: { kind: pick(hand.kind, HAND_KINDS, style === 'documentary' ? 'none' : 'hand'), skin: pick(hand.skin, HAND_SKINS, 'brown'), size: num(hand.size, style === 'yapper' ? 240 : 190, 60, 400), side: hand.side === 'left' ? 'left' : 'right' },
    // a camera move left open: yapper videos scroll the screen, documentaries drift, the rest glide
    scenes: (Array.isArray(v.scenes) ? v.scenes : []).slice(0, VIDEO_LIMITS.scenes).map(cleanScene)
      .map((sc) => (sc.camera.move ? sc : { ...sc, camera: { ...sc.camera, move: style === 'yapper' ? 'scroll' : style === 'documentary' ? 'drift' : 'glide' } })),
    updatedAt: str(v.updatedAt, 30) || new Date().toISOString(),
  };
}
export function sanitizeVideos(list) {
  const out = [];
  const seen = new Set();
  for (const raw of (Array.isArray(list) ? list : []).slice(0, VIDEO_LIMITS.videos)) {
    const v = sanitizeVideo(raw);
    if (seen.has(v.id)) v.id = videoId();
    seen.add(v.id);
    out.push(v);
  }
  if (JSON.stringify(out).length > VIDEO_LIMITS.size) throw new Error('The videos on this board are too long. Shorten or delete some.');
  return out;
}

// every item id a script points at, to warn about ones that are not on the board
export function videoTargets(v) {
  const t = new Set();
  for (const s of v.scenes || []) {
    (s.camera?.target || []).forEach((id) => t.add(id));
    s.show.forEach((id) => t.add(id)); s.hide.forEach((id) => t.add(id));
    for (const st of s.steps) { if (st.target) t.add(st.target); if (typeof st.to === 'string') t.add(st.to); }
  }
  return [...t];
}
// swap names an AI used (refs) for real item ids, and report what is still unknown
export function resolveTargets(v, refs, known) {
  const map = (id) => refs[id] || id;
  for (const s of v.scenes) {
    if (s.camera.target) s.camera.target = s.camera.target.map(map);
    s.show = s.show.map(map); s.hide = s.hide.map(map);
    for (const st of s.steps) { if (st.target) st.target = map(st.target); if (typeof st.to === 'string') st.to = map(st.to); }
  }
  return videoTargets(v).filter((id) => !known.has(id));
}

// roughly how long a line takes to say (the player waits for the real voice when there is one)
export const sayMs = (text, rate = 1) => (text ? Math.max(1200, (text.trim().split(/\s+/).length / 2.6) * 1000 / rate + 300) : 0);
export const videoMs = (v) => (v.scenes || []).reduce((t, s) => t + Math.max(sayMs(s.say, v.voice?.rate), 1800 + s.steps.length * 900) + s.hold * 1000, 0);

// A first cut made from the board alone: one scene per slide (frame) in order, the camera on the slide, the
// speaker notes (or the slide's words) as the voiceover, and the hand pointing at and circling what is on it.
export function autoVideo(board, { title = '', style = 'explainer', format } = {}) {
  const items = board.items || [];
  const byId = new Map(items.map((i) => [i.id, i]));
  let frames = (board.order || []).map((id) => byId.get(id)).filter((f) => f?.type === 'frame');
  if (!frames.length) frames = items.filter((i) => i.type === 'frame').sort((a, b) => (Math.abs(a.y - b.y) > 200 ? a.y - b.y : a.x - b.x));
  const inside = (a, f) => a.x >= f.x - 2 && a.y >= f.y - 2 && a.x + a.w <= f.x + f.w + 2 && a.y + a.h <= f.y + f.h + 2;
  const words = (i) => [i.title, i.text].filter(Boolean).join('. ').replace(/\s+/g, ' ').trim();
  const talky = (i) => !['frame', 'ink', 'arrow', 'clip', 'sticker', 'hide'].includes(i.type) && words(i).length > 1;
  const gestures = ['point', 'circle', 'underline', 'tap'];
  const scenes = [];
  const groups = frames.length ? frames.map((f) => ({ f, kids: items.filter((i) => i !== f && inside(i, f)) }))
    : items.filter(talky).sort((a, b) => a.y - b.y || a.x - b.x).slice(0, 12).map((i) => ({ f: i, kids: [] }));
  for (const { f, kids } of groups) {
    const parts = kids.filter(talky).sort((a, b) => a.y - b.y || a.x - b.x);
    const say = (f.data?.notes || [f.title, ...parts.slice(0, 4).map(words)].filter(Boolean).join('. ')).slice(0, 600);
    scenes.push({
      say, camera: { target: [f.id], move: style === 'documentary' ? 'drift' : 'glide' },
      steps: style === 'documentary' ? [] : parts.slice(0, 4).map((p, k) => ({ do: gestures[k % gestures.length], target: p.id })),
    });
  }
  return sanitizeVideo({ title: title || 'Video from this board', style, format, scenes });
}
