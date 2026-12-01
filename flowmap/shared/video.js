// Videos made from a board: a script of scenes the player acts out on the board itself. Each scene has a
// voiceover line, a camera move, items to reveal, and hand actions (point, tap, circle, underline, arrows,
// handwriting, dragging things around, shaking while talking). Shared by the server (AI tools, saving) and the
// browser (the player), so both read and check scripts the same way.

export const VIDEO_FORMATS = ['16:9', '9:16', '1:1'];
// yapper: a TikTok talker pointing at a phone screen — no captions, a big finger, scrolling from screen to screen
// board: the board's own tactile look shown as it is (no animations; items placed freely;
// what the hand is on floats up)
export const VIDEO_STYLES = ['explainer', 'documentary', 'tutorial', 'reel', 'yapper', 'board'];
// hand: a real-looking 3D hand. stick: a white cartoon glove on a chrome telescopic pointer stick, held from off screen
export const HAND_KINDS = ['hand', 'stick', 'cursor', 'pen', 'custom', 'none'];
// how the pointer shows "this one!" once it arrives: wiggle (quick left-right, like shaking a mouse cursor at
// something), bob (pops up and down), press (pushes in like a tap), nudge (pokes toward it twice), pulse (grows
// and shrinks at the tip), knock (tap-tap-tap on the board), still,
// ripple (a ring on the screen)
export const GESTURES = ['wiggle', 'bob', 'press', 'nudge', 'pulse', 'knock', 'still', 'ripple'];
// where on the target the pointer lands; or [fx, fy] fractions of the target box (0.5, 0.5 = the middle)
export const ANCHORS = ['center', 'top', 'bottom', 'left', 'right', 'above', 'below', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
export const HAND_SKINS = ['light', 'medium', 'tan', 'brown', 'dark'];
export const CAPTIONS = ['off', 'line', 'words'];
// the video's background: the board floor pattern, light or dark, and an optional warm colour
export const VIDEO_FLOORS = ['dots', 'grid', 'plain'];
export const VIDEO_THEMES = ['light', 'dark'];
export const BACKGROUND_COLORS = { paper: '#f3eee6', sand: '#eadfcd', clay: '#ead2bf', blush: '#f2dcd2', sage: '#dfe3d3', cream: '#faf6ee', charcoal: '#1d1c1a', espresso: '#2a211b', olive: '#2c2c22' };
export const CAMERA_MOVES = ['glide', 'cut', 'drift', 'scroll'];
// what the hand (or the video) can do inside a scene
export const STEP_KINDS = ['scroll', 'clear', 'point', 'tap', 'circle', 'underline', 'box', 'arrow', 'check', 'cross', 'draw', 'write', 'drag', 'shake', 'wave',
  'highlight', 'zoom', 'reveal', 'hide', 'pause', 'hand-off', 'hand-on', 'pointer'];
// a timeline video: events at exact seconds (for an agent's own audio or the owner's voice recording)
export const EVENT_KINDS = [...STEP_KINDS, 'camera', 'show'];
export const VIDEO_LIMITS = { videos: 20, scenes: 80, steps: 30, say: 1500, events: 500, size: 250_000 };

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
  const g = pick(s.gesture, GESTURES, null); if (g) out.gesture = g;
  if (Array.isArray(s.anchor) && s.anchor.length === 2 && s.anchor.every(Number.isFinite)) out.anchor = [num(s.anchor[0], 0.5, -0.5, 1.5), num(s.anchor[1], 0.5, -0.5, 1.5)];
  else { const a = pick(s.anchor, ANCHORS, null); if (a) out.anchor = a; }
  const af = pick(s.after, ['stay', 'back', 'off'], null); if (af) out.after = af;
  if (kind === 'pointer') { const k = pick(s.kind, HAND_KINDS, null); if (k) out.kind = k; }
  return out;
}
function cleanEvent(raw) {
  const e = obj(raw);
  const kind = pick(e.do, EVENT_KINDS, null);
  if (!kind || !Number.isFinite(e.t)) return null;
  const out = cleanStep({ ...e, do: STEP_KINDS.includes(kind) ? kind : 'point' }) || { do: kind };
  out.do = kind;
  out.t = num(e.t, 0, 0, 900);
  delete out.at;
  if (kind === 'camera' || kind === 'show' || kind === 'hide' || kind === 'reveal') {
    const list = ids(e.targets ?? e.target, 200);
    if (list.length) out.targets = list;
    if (e.target === 'all' || e.target === 'board') out.all = true;
    delete out.target;
    if (kind === 'camera') out.move = pick(e.move, CAMERA_MOVES, 'glide');
  }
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
function cleanBackground(raw) {
  const b = obj(raw), out = {};
  const f = pick(b.floor, VIDEO_FLOORS, null); if (f) out.floor = f;
  const t = pick(b.theme, VIDEO_THEMES, null); if (t) out.theme = t;
  const c = BACKGROUND_COLORS[b.color] || color(b.color); if (c) out.color = c;
  return Object.keys(out).length ? out : null;
}
export function sanitizeVideo(raw) {
  const v = obj(raw);
  const voice = obj(v.voice), hand = obj(v.hand);
  const style = pick(v.style, VIDEO_STYLES, 'explainer');
  const tall = style === 'reel' || style === 'yapper';
  const timeline = (Array.isArray(v.timeline) ? v.timeline : []).slice(0, VIDEO_LIMITS.events).map(cleanEvent).filter(Boolean).sort((a, b) => a.t - b.t);
  const timed = timeline.length > 0;
  const au = obj(v.audio);
  const audio = Number.isInteger(au.fileId) && au.fileId > 0 ? { fileId: au.fileId, name: str(au.name, 100), ...(Number.isFinite(au.seconds) ? { seconds: num(au.seconds, 0, 0, 900) } : {}), offset: num(au.offset, 0, -60, 60) } : null;
  const format = pick(v.format, VIDEO_FORMATS, tall ? '9:16' : '16:9');
  return {
    id: idOk(v.id) ? v.id : videoId(),
    title: str(v.title, 120).trim() || 'Untitled video',
    style, format,
    voice: { on: timed || audio ? voice.on === true : voice.on !== false, lang: str(voice.lang, 16).trim() || 'en', rate: num(voice.rate, 1, 0.5, 2), pitch: num(voice.pitch, 1, 0.5, 2), name: str(voice.name, 80) },
    captions: pick(v.captions, CAPTIONS, timed || audio || style === 'yapper' ? 'off' : style === 'reel' ? 'words' : 'line'),
    hand: { kind: pick(hand.kind, HAND_KINDS, style === 'documentary' ? 'none' : 'hand'), skin: pick(hand.skin, HAND_SKINS, 'brown'), size: num(hand.size, style === 'yapper' ? 240 : 190, 60, 400), side: hand.side === 'left' ? 'left' : 'right' },
    // a camera move left open: yapper videos scroll the screen, documentaries drift, the rest glide
    scenes: (Array.isArray(v.scenes) ? v.scenes : []).slice(0, VIDEO_LIMITS.scenes).map(cleanScene)
      .map((sc) => (sc.camera.move ? sc : { ...sc, camera: { ...sc.camera, move: style === 'yapper' ? 'scroll' : style === 'documentary' ? 'drift' : 'glide' } })),
    ...(timed ? { timeline } : {}),
    ...(cleanBackground(v.background) ? { background: cleanBackground(v.background) } : {}),
    ...(Number.isFinite(v.duration) ? { duration: num(v.duration, 0, 1, 900) } : {}),
    ...(audio ? { audio } : {}),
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
  for (const e of v.timeline || []) { (e.targets || []).forEach((id) => t.add(id)); if (e.target) t.add(e.target); if (typeof e.to === 'string') t.add(e.to); }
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
  for (const e of v.timeline || []) { if (e.targets) e.targets = e.targets.map(map); if (e.target) e.target = map(e.target); if (typeof e.to === 'string') e.to = map(e.to); }
  for (const s of v.scenes) {
    if (s.camera.target) s.camera.target = s.camera.target.map(map);
    s.show = s.show.map(map); s.hide = s.hide.map(map);
    for (const st of s.steps) { if (st.target) st.target = map(st.target); if (typeof st.to === 'string') st.to = map(st.to); }
  }
  return videoTargets(v).filter((id) => !known.has(id));
}

// roughly how long a line takes to say (the player waits for the real voice when there is one)
export const sayMs = (text, rate = 1) => (text ? Math.max(1200, (text.trim().split(/\s+/).length / 2.6) * 1000 / rate + 300) : 0);
export const videoMs = (v) => (v.timeline?.length ? (v.duration || v.audio?.seconds || (v.timeline[v.timeline.length - 1].t + 2)) * 1000 : sceneMs(v));
const sceneMs = (v) => (v.scenes || []).reduce((t, s) => t + Math.max(sayMs(s.say, v.voice?.rate), 1800 + s.steps.length * 900) + s.hold * 1000, 0);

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
