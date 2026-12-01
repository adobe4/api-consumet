// The video player: acts out a board's video script on the board itself, inside a 16:9, 9:16 or 1:1 frame.
// The camera glides, items pop in, a voice reads each scene (the device's own text-to-speech) with captions,
// and a hand moves like someone explaining on a screen recording: it points, taps, circles and underlines
// with a marker, draws arrows, writes words, drags things and shakes a little while it talks.
// Nothing here is saved: the board in the player is a copy.
import { h } from '../util.js';
import { handArt, HAND_TIPS, HAND_WRISTS, HAND_BOX, preloadHands, STICK_SRC, STICK_TIP, STICK_PALM } from './hand.js';
import { sayMs, sanitizeVideo } from '/shared/video.js';
import { saveFile, onBack, inApp } from '../native.js';
import { svgEl } from '../surface.js';
import { createEditor } from './editor.js';
import { fileUrl } from './files.js';

const RATIO = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1 };
const easeIO = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t) => 1 - Math.pow(1 - t, 3);
const INK = '#ff4f2e';

// studio: the clean stage a recorder captures (no controls, no start or end card, no device voice, the
// audio is left to the recorder); it exposes window-level controls through the returned `studio` object.
export function openVideoPlayer({ board, video: rawVideo, share = null, onClose, studio = false }) {
  const video = sanitizeVideo(rawVideo);
  let format = video.format, captions = video.captions, voiceOn = studio ? false : video.voice.on;
  // ---------- layout ----------
  const host = h('div', { class: 'vp-board' });
  const fx = h('div', { class: 'vp-fx' });
  const frame = h('div', { class: `vp-frame vs-${video.style}` }, host, fx);
  const stage = h('div', { class: 'vp-stage' }, frame);
  const playBtn = h('button', { type: 'button', class: 'vb vb-play', title: 'Play / pause (Space)', onclick: () => toggle() }, '▶');
  const prog = h('div', { class: 'vp-prog' });
  const sceneLab = h('span', { class: 'vp-lab' });
  const capBtn = h('button', { type: 'button', class: 'vb', title: 'Captions', onclick: () => { captions = captions === 'off' ? 'line' : captions === 'line' ? 'words' : 'off'; capBtn.textContent = capIcon(); paintCaption(); } });
  const capIcon = () => ({ off: 'CC ✕', line: 'CC', words: 'CC+' })[captions];
  capBtn.textContent = capIcon();
  const voiceBtn = h('button', { type: 'button', class: 'vb', title: 'Voice on or off (off: narrate it yourself)', onclick: () => { voiceOn = !voiceOn; voiceBtn.textContent = voiceOn ? '🔊' : '🔇'; if (!voiceOn) speechSynthesis?.cancel(); } }, voiceOn ? '🔊' : '🔇');
  const fmtBtn = h('button', { type: 'button', class: 'vb', title: 'Shape: 16:9, 9:16 or 1:1', onclick: () => { format = format === '16:9' ? '9:16' : format === '9:16' ? '1:1' : '16:9'; fmtBtn.textContent = format; fit(); } }, format);
  const recBtn = h('button', { type: 'button', class: 'vb vb-rec', title: 'Record it as a video file', onclick: () => record() }, '⏺', h('span', { class: 'lbl' }, 'Record'));
  const bar = h('div', { class: 'vp-bar' },
    h('button', { type: 'button', class: 'vb', title: 'From the start', onclick: () => seek(0, true) }, '⏮'), playBtn, prog, sceneLab,
    capBtn, voiceBtn, fmtBtn, recBtn,
    h('button', { type: 'button', class: 'vb', title: 'Close (Esc)', onclick: () => close() }, '✕'));
  const head = h('div', { class: 'vp-head' }, h('b', null, `🎬 ${video.title}`), h('small', null, `${video.style} · ${video.timeline?.length ? 'timeline' : `${video.scenes.length} scene${video.scenes.length === 1 ? '' : 's'}`}`));
  const root = h('div', { class: `vp${studio ? ' studio' : ''}`, role: 'dialog', 'aria-label': video.title }, head, stage, bar);
  document.body.append(root);
  document.documentElement.classList.add('vp-open');

  function fit() {
    const r = RATIO[format];
    const W = stage.clientWidth - (studio ? 0 : 16), H = stage.clientHeight - (studio ? 0 : 16);
    let w = Math.min(W, H * r), hh = w / r;
    if (hh > H) { hh = H; w = hh * r; }
    frame.style.width = `${Math.floor(w)}px`; frame.style.height = `${Math.floor(hh)}px`;
    frame.dataset.format = format;
    requestAnimationFrame(() => { editor?.resize(); if (current >= 0) camera(video.scenes[current]?.camera, 0, true); });
  }
  const onResize = () => fit();
  window.addEventListener('resize', onResize);

  // the board, as a copy that is never saved
  const copy = structuredClone(board);
  const bg = video.background || {};
  if (bg.floor) copy.data = { ...copy.data, settings: { ...(copy.data?.settings || {}), ground: bg.floor } };
  const themeBefore = document.documentElement.dataset.theme;
  if (bg.theme) document.documentElement.dataset.theme = bg.theme;
  if (bg.color) { frame.style.setProperty('--bg', bg.color); host.style.setProperty('--bg', bg.color); }
  const editor = createEditor(host, { board: copy, share, player: true });
  const E = editor.internals;
  const { sf } = E;
  fit();

  // ---------- a clock that pauses ----------
  let paused = true, pauseAt = performance.now(), offset = 0, run = 0, current = -1, playing = false;
  const now = () => (paused ? pauseAt : performance.now()) - offset;
  function setPaused(p) {
    if (p === paused) return;
    if (p) pauseAt = performance.now(); else offset += performance.now() - pauseAt;
    paused = p;
    playBtn.textContent = p ? '▶' : '⏸';
    root.classList.toggle('is-paused', p);
    try { if (p) speechSynthesis.pause(); else speechSynthesis.resume(); } catch { /* no voice */ }
    if (audioEl?.src && playing && !studio) { if (p) audioEl.pause(); else audioEl.play().catch(() => {}); }
  }
  const alive = (r) => r === run;
  const sleep = (ms, r) => new Promise((res) => { const end = now() + ms; const tick = () => { if (!alive(r) || now() >= end) res(); else requestAnimationFrame(tick); }; tick(); });
  const tween = (ms, fn, r, ease = easeIO) => new Promise((res) => {
    const t0 = now();
    const tick = () => { if (!alive(r)) return res(); const t = ms <= 0 ? 1 : Math.min(1, (now() - t0) / ms); fn(ease(t), t); if (t < 1) requestAnimationFrame(tick); else res(); };
    tick();
  });

  // ---------- items ----------
  const orig = new Map(E.data.items.map((i) => [i.id, { x: i.x, y: i.y }]));
  const boxOf = (id) => { const it = E.byId(id); return it ? { x: it.x, y: it.y, w: it.w, h: it.h } : null; };
  const everShown = new Set(video.scenes.flatMap((s) => s.show));
  const hidden = new Set();
  function setHidden(id, on, anim = null) {
    const el = E.els.get(id);
    if (on) hidden.add(id); else hidden.delete(id);
    // a data attribute, not a class: the board redraws class names now and then
    if (el) {
      if (on) el.dataset.vh = '1'; else delete el.dataset.vh;
      if (!on && anim) { el.classList.add(`in-${anim}`); setTimeout(() => el.classList.remove(`in-${anim}`), 1000); }
    }
    for (const l of E.data.links) {
      const g = E.linkEls.get(l.id);
      if (!g) continue;
      if (hidden.has(l.from?.item) || hidden.has(l.to?.item)) g.dataset.vh = '1'; else delete g.dataset.vh;
    }
  }
  function moveItem(id, x, y) { E.moveItem(id, x, y); }

  // ---------- board style: the board's own tactile look (cards, notes, finishes, shadows), shown as it is ----------
  // Nothing animates in, loops stay still and nothing lifts when pointed at: only the hand and camera move.
  // (Automatic entrances and lifting below are kept but switched off.)
  const boardStyle = video.style === 'board';
  const autoEnter = false; // the board style shows the board as it is: nothing animates in (kept off on purpose)
  const scripted = new Set([...video.scenes.flatMap((s) => [...s.show, ...s.hide]),
    ...(video.timeline || []).filter((e) => ['show', 'reveal', 'hide'].includes(e.do)).flatMap((e) => e.targets || [e.target]).filter(Boolean),
    ...video.scenes.flatMap((s) => s.steps).concat(video.timeline || []).filter((e) => e.do === 'reveal' || e.do === 'hide').map((e) => e.target).filter(Boolean)]);
  const autoPending = new Set();
  let lastView = null;
  function autoHideAll() {
    lastView = null; settleLift();
    if (!boardStyle || !autoEnter) return;
    autoPending.clear();
    for (const it of E.data.items) if (it.type !== 'ink' && !scripted.has(it.id)) { autoPending.add(it.id); setHidden(it.id, true); }
  }
  const viewOf = (f) => { const { W, H } = sf.size; return { x0: -f.tx / f.k, y0: -f.ty / f.k, x1: (W - f.tx) / f.k, y1: (H - f.ty) / f.k }; };
  const overlap = (it, v) => { const ix = Math.max(0, Math.min(it.x + it.w, v.x1) - Math.max(it.x, v.x0)), iy = Math.max(0, Math.min(it.y + it.h, v.y1) - Math.max(it.y, v.y0)); return (ix * iy) / Math.max(1, it.w * it.h); };
  function entranceFor(it, dir) {
    if (it.anim?.in && it.anim.in !== 'none') return it.anim.in;
    if (it.type === 'frame') return 'fade';
    if (['image', 'sticker', 'media', 'link', 'video', 'clip'].includes(it.type)) return 'zoom';
    if (['shape', 'progress', 'stat', 'arrow'].includes(it.type)) return 'pop';
    const { dx, dy } = dir; // words, cards and notes arrive from the side the camera is heading to
    if (Math.abs(dx) > Math.abs(dy) * 1.2) return dx > 0 ? 'slide-r' : 'slide';
    return dy < 0 ? 'drop' : 'rise';
  }
  function revealIn(f, r, { animate = true, at = 0 } = {}) {
    if (!boardStyle || !autoEnter || !f) return;
    const v = viewOf(f), c = { x: (v.x0 + v.x1) / 2, y: (v.y0 + v.y1) / 2 };
    const dir = lastView ? { dx: c.x - lastView.x, dy: c.y - lastView.y } : { dx: 0, dy: 1 };
    lastView = c;
    if (!autoPending.size) return;
    const rowH = Math.max(40, (v.y1 - v.y0) / 8);
    const due = E.data.items.filter((it) => autoPending.has(it.id) && overlap(it, v) >= 0.35)
      .sort((a, b) => (a.type === 'frame' ? 0 : 1) - (b.type === 'frame' ? 0 : 1) || Math.round(a.y / rowH) - Math.round(b.y / rowH) || a.x - b.x);
    due.forEach((it, k) => {
      autoPending.delete(it.id);
      if (!animate) { setHidden(it.id, false); return; }
      const go = () => { if (alive(r)) setHidden(it.id, false, entranceFor(it, dir)); };
      const delay = at + Math.min(k, 10) * 120;
      if (delay <= 0) go(); else sleep(delay, r).then(go);
    });
  }
  let lifted = null;
  const autoLift = false; // nothing pops when pointed at (kept off on purpose)
  function liftOn(id) {
    if (!boardStyle || !autoLift || !id || lifted === id) return;
    settleLift();
    const it = E.byId(id), el = E.els.get(id);
    if (!it || !el || it.type === 'frame' || it.type === 'ink') return;
    el.dataset.vlift = '1'; lifted = id; // a data attribute: the board redraws class names now and then
  }
  function settleLift() { if (!lifted) return; const el = E.els.get(lifted); if (el) delete el.dataset.vlift; lifted = null; }

  // ---------- camera ----------
  function frameOf(cam) {
    let box = null;
    if (cam?.all || !cam?.target?.length) {
      const its = E.data.items.filter((i) => i.type !== 'ink' && (!hidden.has(i.id) || autoPending.has(i.id)));
      if (!its.length) return null;
      box = its.reduce((b, i) => ({ x0: Math.min(b.x0, i.x), y0: Math.min(b.y0, i.y), x1: Math.max(b.x1, i.x + i.w), y1: Math.max(b.y1, i.y + i.h) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
    } else {
      const bs = cam.target.map(boxOf).filter(Boolean);
      if (!bs.length) return null;
      box = bs.reduce((b, i) => ({ x0: Math.min(b.x0, i.x), y0: Math.min(b.y0, i.y), x1: Math.max(b.x1, i.x + i.w), y1: Math.max(b.y1, i.y + i.h) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
    }
    const { W, H } = sf.size;
    const pad = Math.max(24, Math.min(W, H) * 0.07);
    const f = sf.frameFor({ x: box.x0, y: box.y0, w: box.x1 - box.x0, h: box.y1 - box.y0 }, { pad, maxZoom: 2.6 });
    const z = cam?.zoom || 1;
    if (z !== 1) { const cx = (W / 2 - f.tx) / f.k, cy = (H / 2 - f.ty) / f.k; f.k *= z; f.tx = W / 2 - cx * f.k; f.ty = H / 2 - cy * f.k; }
    return f;
  }
  function camTween(to, ms, r) {
    const from = { ...sf.cam };
    return tween(ms, (e) => sf.flyTo({ k: from.k + (to.k - from.k) * e, tx: from.tx + (to.tx - from.tx) * e, ty: from.ty + (to.ty - from.ty) * e }, 0), r);
  }
  async function camera(cam, r, instant = false, sceneMs = 4000, reveal = !instant) {
    const f = frameOf(cam);
    if (!f) return;
    if (reveal) revealIn(f, r, { at: Math.round((cam?.move === 'cut' ? 0 : cam?.ms ?? (cam?.move === 'scroll' ? 900 : 1000)) * 0.55) });
    if (!instant) settleLift();
    if (instant || cam?.move === 'cut') { sf.flyTo(f, 0); }
    else if (cam?.move === 'scroll') await scrollTo(f, r, cam.ms);
    else await camTween(f, cam?.ms ?? 1000, r);
    if (!instant && cam?.move === 'drift') {
      const { W, H } = sf.size, k = f.k * 1.1, cx = (W / 2 - f.tx) / f.k, cy = (H / 2 - f.ty) / f.k;
      camTween({ k, tx: W / 2 - (cx + 20 / f.k) * k, ty: H / 2 - cy * k }, Math.max(2000, sceneMs), r); // slow push-in, not awaited
    }
  }

  // the finger presses the screen and drags it to the next thing, like scrolling a phone; a long way is a flick
  async function scrollTo(f, r, ms) {
    const from = { ...sf.cam };
    const dx = f.tx - from.tx, dy = f.ty - from.ty, L = Math.hypot(dx, dy);
    if (L < 6 && Math.abs(f.k - from.k) < 0.01) return;
    if (hk === 'none' || L < 6) { await camTween(f, 900, r); return; }
    const { W, H } = sf.size;
    const drag = Math.min(L, H * 0.5), ux = dx / L, uy = dy / L;
    const s0 = { x: W * 0.6 - ux * drag / 2, y: H * 0.55 - uy * drag / 2 };
    const w0 = sf.toWorld(s0.x, s0.y);
    // the whole scroll keeps to its time (ms): a quick reach for the screen, then the drag
    const total = ms ?? Math.max(650, Math.min(1300, L * 0.8));
    const reach = Math.min(320, total * 0.3);
    await handTo(w0.x, w0.y, r, reach);
    const tok = handTok;
    const mine = () => tok === handTok;
    await tween(90, (e) => { if (mine()) { hand.scale = 1 - 0.07 * e; hand.lift = -3 * e; } }, r);
    await tween(Math.max(380, total - reach - 90), (e, raw) => {
      sf.flyTo({ k: from.k + (f.k - from.k) * e, tx: from.tx + dx * e, ty: from.ty + dy * e }, 0);
      if (!mine()) return;
      const t = Math.min(1, raw * 1.35), fe = 1 - Math.pow(1 - t, 2); // the finger leads, then lets the screen glide
      const w = sf.toWorld(s0.x + ux * drag * fe, s0.y + uy * drag * fe);
      hand.x = w.x; hand.y = w.y;
    }, r);
    if (mine()) await tween(120, (e) => { hand.scale = 0.93 + 0.07 * e; hand.lift = -3 * (1 - e); }, r);
    else hand.scale = 1;
  }

  // ---------- the hand ----------
  let hk = video.hand.kind; // the agent can switch it mid-video with a "pointer" action
  const handEl = h('div', { class: 'vp-hand', hidden: true });
  const shadowEl = h('div', { class: 'vp-hand-shadow', hidden: true });
  // the stick pointer: a white cartoon glove on a chrome telescopic rod, held from outside the frame
  // (drawn in screen space). Three rod sections, thinner toward the glove, with rings where they slide.
  const stickSvg = svgEl('svg', { class: 'vp-stick' });
  const sdefs = svgEl('defs', {}, stickSvg);
  const chrome = [0, 1, 2].map((i) => {
    const g = svgEl('linearGradient', { id: `vpchrome${i}${Math.random().toString(36).slice(2, 6)}`, gradientUnits: 'userSpaceOnUse' }, sdefs);
    for (const [o, c] of [[0, '#5b6168'], [0.22, '#aab0b7'], [0.42, '#f6f8fa'], [0.6, '#c3c8ce'], [0.85, '#7b8188'], [1, '#4d5258']]) svgEl('stop', { offset: o, 'stop-color': c }, g);
    return g;
  });
  const jointG = svgEl('radialGradient', { id: `vpjoint${Math.random().toString(36).slice(2, 6)}`, cx: '38%', cy: '34%', r: '70%' }, sdefs);
  for (const [o, c] of [[0, '#ffffff'], [0.35, '#d3d7dc'], [0.8, '#7d838a'], [1, '#4a4f55']]) svgEl('stop', { offset: o, 'stop-color': c }, jointG);
  const stickShadow = svgEl('g', { class: 'vp-stick-sh' }, stickSvg);
  const shLine = svgEl('line', { 'stroke-linecap': 'round', stroke: '#000' }, stickShadow);
  const shImg = svgEl('image', { width: HAND_BOX, height: HAND_BOX, href: STICK_SRC }, stickShadow);
  // the glove first, then the rod over the back of it, ending in a ball joint in the middle of the hand
  const stickImg = svgEl('image', { width: HAND_BOX, height: HAND_BOX, href: STICK_SRC }, stickSvg);
  const rod = [0, 1, 2].map((i) => ({ edge: svgEl('line', { stroke: '#41464c', 'stroke-linecap': 'butt' }, stickSvg), body: svgEl('line', { stroke: `url(#${chrome[i].id})`, 'stroke-linecap': 'butt' }, stickSvg) }));
  const rings = [0, 1].map(() => svgEl('line', { stroke: '#33373c', 'stroke-linecap': 'round' }, stickSvg));
  const jointRing = svgEl('circle', { fill: '#3a3e43' }, stickSvg);
  const jointBall = svgEl('circle', { fill: `url(#${jointG.id})` }, stickSvg);
  stickSvg.style.display = 'none';
  fx.append(shadowEl, handEl, stickSvg);
  const poseFor = (k) => (k === 'pen' ? 'pen' : k === 'cursor' ? 'cursor' : k === 'custom' ? 'custom' : k === 'stick' ? 'stick' : 'point');
  const hand = { x: 0, y: 0, pose: poseFor(hk), shown: false, rot: 0, scale: 1, shake: 0, wave: 0, talk: 0, lift: 0, ox: 0, oy: 0 };
  const custom = board.data?.settings?.pointer || null;
  let drawnPose = '';
  function paintHand() {
    if (drawnPose === hand.pose) return;
    drawnPose = hand.pose;
    if (hand.pose === 'stick') { handEl.innerHTML = shadowEl.innerHTML = ''; return; }
    shadowEl.innerHTML = handEl.innerHTML = `<svg viewBox="0 0 ${HAND_BOX} ${HAND_BOX}" width="100%" height="100%">${handArt(hand.pose, video.hand.skin, custom)}</svg>`;
  }
  // the hand's size follows the frame (a phone-sized frame gets a phone-sized finger)
  const handPx = () => { const m = Math.min(frame.clientWidth, frame.clientHeight); return Math.max(60, Math.min(m * 0.62, video.hand.size * (m / 560))); };
  const offscreen = () => { const { W, H } = sf.size; const s = handPx(); return sf.toWorld(video.hand.side === 'left' ? -s : W + s * 0.6, H + s * 0.6); };
  let talking = false;
  function handLoop() {
    if (!root.isConnected) return;
    requestAnimationFrame(handLoop);
    if (hk === 'none' || !hand.shown) { handEl.hidden = true; shadowEl.hidden = true; stickSvg.style.display = 'none'; return; }
    paintHand();
    const onStick = hand.pose === 'stick';
    handEl.hidden = onStick; shadowEl.hidden = onStick; stickSvg.style.display = onStick ? '' : 'none';
    const t = now();
    // a hand is never perfectly still: it breathes, and while the voice talks it nods and shakes a little
    hand.talk += ((talking && !paused ? 1 : 0) - hand.talk) * 0.06;
    let rot = hand.rot + Math.sin(t / 1300) * 0.8 + hand.talk * (Math.sin(t * 0.0093) * 2.4 + Math.sin(t * 0.021) * 1.1);
    let dx = Math.sin(t / 1700) * 2, dy = Math.sin(t / 1100) * 3 + hand.talk * Math.sin(t * 0.012) * 5;
    if (hand.shake) { rot += Math.sin(t * 0.04) * 11 * hand.shake; dx += Math.sin(t * 0.05) * 6 * hand.shake; }
    if (hand.wave) rot += Math.sin(t * 0.011) * 20 * hand.wave;
    const p = sf.toScreen(hand.x, hand.y);
    dx += hand.ox; dy += hand.oy;
    if (onStick) { paintStick(p.x + dx, p.y + dy - hand.lift, rot); return; }
    const s = handPx(), k = s / HAND_BOX, w = s;
    const [tx0, ty] = HAND_TIPS[hand.pose] || HAND_TIPS.point;
    const [wx0, wy] = HAND_WRISTS[hand.pose] || HAND_WRISTS.point;
    const left = video.hand.side === 'left';
    const tx = left ? HAND_BOX - tx0 : tx0, wx = left ? HAND_BOX - wx0 : wx0;
    const r = ((left ? -rot : rot) * Math.PI) / 180;
    // it turns from the wrist: the arm stays put and the finger tip moves (size changes still grow from the tip)
    const vx = (wx - tx) * k * hand.scale, vy = (wy - ty) * k * hand.scale;
    const mx = -(vx * Math.cos(r) - vy * Math.sin(r) - vx), my = -(vx * Math.sin(r) + vy * Math.cos(r) - vy);
    handEl.style.width = `${w}px`; handEl.style.height = `${s}px`;
    handEl.style.transformOrigin = `${tx * k}px ${ty * k}px`;
    handEl.style.transform = `translate(${p.x - tx * k + dx + mx}px, ${p.y - ty * k + dy + my - hand.lift}px) rotate(${left ? -rot : rot}deg) scale(${hand.scale}) ${left ? 'scaleX(-1)' : ''}`;
    shadowEl.style.width = `${w}px`; shadowEl.style.height = `${s}px`;
    shadowEl.style.transformOrigin = handEl.style.transformOrigin;
    shadowEl.style.transform = `translate(${p.x - tx * k + dx + mx + 10 + hand.lift * 0.6}px, ${p.y - ty * k + dy + my + 16 + hand.lift * 0.4}px) rotate(${left ? -rot : rot}deg) scale(${hand.scale}) ${left ? 'scaleX(-1)' : ''}`;
  }
  // the rod comes in from a holder below the frame's corner and runs into the middle of the glove, where a
  // metal joint holds it; the glove points along the rod, thumb up. The holder end never moves: when the tip
  // moves (a tap, a wiggle), the rod pivots there.
  const NAT = Math.atan2(STICK_TIP[1] - STICK_PALM[1], STICK_TIP[0] - STICK_PALM[0]);
  let stickAng = -Math.PI * 0.75;
  const setLine = (el, x1, y1, x2, y2, w) => { el.setAttribute('x1', x1); el.setAttribute('y1', y1); el.setAttribute('x2', x2); el.setAttribute('y2', y2); el.setAttribute('stroke-width', w); };
  function paintStick(tx, ty, sway) {
    const W = frame.clientWidth, H = frame.clientHeight;
    stickSvg.setAttribute('viewBox', `0 0 ${W} ${H}`); stickSvg.setAttribute('width', W); stickSvg.setAttribute('height', H);
    const left = video.hand.side === 'left';
    const hx = left ? -H * 0.2 : W + H * 0.2, hy = H * 1.35;
    const ang = Math.atan2(ty - hy, tx - hx) + (sway * Math.PI) / 540; // the way the glove points
    stickAng = ang;
    const flip = Math.cos(ang) < 0 ? -1 : 1; // pointing left: mirror the glove so the thumb stays on top
    const rot = ang - flip * NAT;
    const s = handPx() * 0.62 * hand.scale, k = s / HAND_BOX;
    const c = Math.cos(rot), sn = Math.sin(rot);
    const vx = (STICK_PALM[0] - STICK_TIP[0]) * k, vy = (STICK_PALM[1] - STICK_TIP[1]) * k * flip;
    const jx = tx + vx * c - vy * sn, jy = ty + vx * sn + vy * c; // the joint, in the middle of the glove
    const ux = -Math.cos(ang), uy = -Math.sin(ang); // from the glove back toward the holder
    const w0 = Math.max(5, s * 0.075), sec = H * 0.32, far = Math.hypot(W, H) * 2;
    const pts = [[jx, jy], [jx + ux * sec, jy + uy * sec], [jx + ux * sec * 2, jy + uy * sec * 2], [jx + ux * far, jy + uy * far]];
    const nx = -uy, ny = ux;
    rod.forEach((seg, i) => {
      const w = w0 * (1 + i * 0.3), [a, b] = [pts[i], pts[i + 1]];
      setLine(seg.edge, a[0], a[1], b[0], b[1], w + 2.5);
      setLine(seg.body, a[0], a[1], b[0], b[1], w);
      // the chrome shading runs across the rod
      const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, g = chrome[i];
      g.setAttribute('x1', mx - nx * w / 2); g.setAttribute('y1', my - ny * w / 2); g.setAttribute('x2', mx + nx * w / 2); g.setAttribute('y2', my + ny * w / 2);
    });
    rings.forEach((el, i) => { const [px0, py0] = pts[i + 1], w = w0 * (1 + (i + 1) * 0.3) * 1.5, L = w0 * 0.8; setLine(el, px0 - ux * L * 0.5, py0 - uy * L * 0.5, px0 + ux * L * 0.5, py0 + uy * L * 0.5, w); });
    setLine(shLine, jx, jy, pts[3][0], pts[3][1], w0 * 1.4);
    const tf = `translate(${tx} ${ty}) rotate(${(rot * 180) / Math.PI}) scale(1 ${flip}) translate(${-STICK_TIP[0] * k} ${-STICK_TIP[1] * k}) scale(${k})`;
    stickImg.setAttribute('transform', tf);
    jointRing.setAttribute('cx', jx); jointRing.setAttribute('cy', jy); jointRing.setAttribute('r', w0 * 1.08);
    jointBall.setAttribute('cx', jx); jointBall.setAttribute('cy', jy); jointBall.setAttribute('r', w0 * 0.9);
    shImg.setAttribute('transform', tf); stickShadow.setAttribute('transform', `translate(${8 + hand.lift * 0.5} ${12 + hand.lift * 0.4})`);
  }
  requestAnimationFrame(handLoop);
  // only the newest hand action moves the hand: when actions overlap, the new one takes over cleanly
  let handTok = 0;
  async function handTo(wx, wy, r, ms) {
    const tok = ++handTok;
    hand.pose = poseFor(hk); hand.ox = 0; hand.oy = 0;
    if (hk === 'none') { hand.x = wx; hand.y = wy; return; }
    if (!hand.shown) { const o = offscreen(); hand.x = o.x; hand.y = o.y; hand.shown = true; }
    const a = sf.toScreen(hand.x, hand.y), b = sf.toScreen(wx, wy);
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    if (dist < 2) return;
    // quick and direct, like moving a mouse
    const dur = ms ?? Math.max(280, Math.min(820, dist * 0.7 + 170));
    const sx = hand.x, sy = hand.y;
    // people move a hand in a slight arc, fast in the middle, and settle with a tiny overshoot
    const nx = -(wy - sy), ny = wx - sx, bend = 0.07;
    const cx = (sx + wx) / 2 + nx * bend, cy = (sy + wy) / 2 + ny * bend;
    await tween(dur, (e) => {
      if (tok !== handTok) return;
      const u = e, v = 1 - e;
      hand.x = v * v * sx + 2 * v * u * cx + u * u * wx;
      hand.y = v * v * sy + 2 * v * u * cy + u * u * wy;
      hand.lift = Math.sin(Math.PI * e) * 10;
    }, r, (t) => { const o = easeIO(t); return t < 1 ? o + Math.sin(Math.PI * t) * 0.04 * t : 1; });
    if (tok === handTok) hand.lift = 0;
  }
  async function handOff(r) { if (!hand.shown) return; const o = offscreen(); await handTo(o.x, o.y, r, 700); hand.shown = false; }
  function ripple() {
    const p = sf.toScreen(hand.x, hand.y);
    const el = h('i', { class: 'vp-ripple' });
    el.style.left = `${p.x}px`; el.style.top = `${p.y}px`;
    fx.append(el); setTimeout(() => el.remove(), 700);
  }
  async function press(r, ring) { await tween(120, (e) => { hand.scale = 1 - 0.1 * e; hand.lift = -4 * e; }, r); if (ring) ripple(); await tween(160, (e) => { hand.scale = 0.9 + 0.1 * e; hand.lift = -4 * (1 - e); }, r, easeOut); }
  // "this one!": what the pointer does once it is there (the agent picks; point wiggles, tap presses by default)
  async function gesture(kind, r, ms) {
    const A = Math.max(6, handPx() * 0.06), tok = handTok, mine = () => tok === handTok;
    const stick = hand.pose === 'stick';
    if (kind === 'wiggle') {
      // the finger tip flicks left and right, the wrist stays (the stick pivots at its holder)
      const deg = (A / (handPx() * 0.85)) * (180 / Math.PI);
      await tween(ms ?? 480, (e) => { if (!mine()) return; const q = Math.sin(e * Math.PI * 6) * (1 - e * 0.7); if (stick) hand.ox = q * A; else hand.rot = q * deg; }, r, (t) => t);
      if (mine()) hand.rot = 0;
    } else if (kind === 'pulse') await tween(ms ?? 640, (e) => { if (mine()) hand.scale = 1 + Math.max(0, Math.sin(e * Math.PI * 4)) * 0.16; }, r, (t) => t);
    else if (kind === 'knock') {
      // tap-tap-tap on the board: the tip touches the surface three times (the stick's holder end stays put)
      const ux = stick ? Math.cos(stickAng) : 0, uy = stick ? Math.sin(stickAng) : 0;
      await tween(ms ?? 620, (e) => { if (!mine()) return; const q = Math.max(0, Math.sin(e * Math.PI * 6)); hand.scale = 1 - 0.08 * q; hand.lift = -3 * q; hand.ox = ux * A * 0.45 * q; hand.oy = uy * A * 0.45 * q; }, r, (t) => t);
      if (mine()) hand.lift = 0;
    }
    else if (kind === 'bob') await tween(ms ?? 560, (e) => { if (mine()) hand.oy = -Math.abs(Math.sin(e * Math.PI * 2)) * A * 1.3; }, r, (t) => t);
    else if (kind === 'nudge') {
      // poke along the way the finger points (up and a little left for the hand; along the stick for the stick)
      const ux = hand.pose === 'stick' ? Math.cos(stickAng) : -0.24, uy = hand.pose === 'stick' ? Math.sin(stickAng) : -1;
      await tween(ms ?? 520, (e) => { if (!mine()) return; const q = Math.max(0, Math.sin(e * Math.PI * 4)) * A; hand.ox = ux * q; hand.oy = uy * q; }, r, (t) => t);
    } else if ((kind === 'press' || kind === 'ripple') && mine()) await press(r, kind === 'ripple');
    if (mine()) { hand.ox = 0; hand.oy = 0; hand.scale = 1; }
  }
  // after pointing, a real hand drops back a little so people can see what it pointed at
  async function settle(r) {
    if (hk === 'none' || !hand.shown) return;
    const p = sf.toScreen(hand.x, hand.y), s = handPx();
    const w = sf.toWorld(p.x + s * 0.18, p.y + s * 0.42);
    await handTo(w.x, w.y, r, 420);
  }
  // where the finger lands on a thing: the middle of a picture; just under anything with words (text, a
  // button, a card), so no letter is covered, or the anchor the agent asked for; follows the item's own rotation
  const ANCH = { center: [0.5, 0.5], top: [0.5, 0.12], bottom: [0.5, 0.88], left: [0.1, 0.5], right: [0.9, 0.5], above: [0.5, -0.06], below: [0.5, 1.04], 'top-left': [0.12, 0.12], 'top-right': [0.88, 0.12], 'bottom-left': [0.12, 0.88], 'bottom-right': [0.88, 0.88] };
  // where the letters of a text item really are (a text box is often much wider than its words)
  function inkBox(it) {
    if (it.rot) return null;
    const el = E.els.get(it.id), t = el?.querySelector('.ed, .txt');
    if (!t || !t.textContent.trim()) return null;
    const rg = document.createRange(); rg.selectNodeContents(t);
    const rc = rg.getBoundingClientRect(), o = sf.root.getBoundingClientRect();
    if (!(rc.width > 0 && rc.height > 0)) return null;
    const a = sf.toWorld(rc.left - o.left, rc.top - o.top), z = sf.toWorld(rc.right - o.left, rc.bottom - o.top);
    // keep it inside the item (padding and line height can stick out a little)
    const x0 = Math.max(it.x, a.x), y0 = Math.max(it.y, a.y), x1 = Math.min(it.x + it.w, z.x), y1 = Math.min(it.y + it.h, z.y);
    return x1 > x0 && y1 > y0 ? { ...it, x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
  }
  // never aim outside what the camera shows (a tip off the edge looks like a mistake)
  function inFrame(p) {
    const { W, H } = sf.size, q = sf.toScreen(p.x, p.y);
    if (q.x < -W * 0.3 || q.x > W * 1.3 || q.y < -H * 0.3 || q.y > H * 1.3) return p; // the camera is not there yet
    const c = sf.toWorld(Math.min(W * 0.93, Math.max(W * 0.07, q.x)), Math.min(H * 0.93, Math.max(H * 0.07, q.y)));
    return c;
  }
  function aim(id, anchor) {
    const it0 = E.byId(id); if (!it0) return null;
    const it = it0.type === 'text' ? inkBox(it0) || it0 : it0;
    // a wide picture is usually a wordmark logo: point at it from underneath, like words
    const wordmark = it.type === 'image' && it.w / Math.max(1, it.h) > 2.2;
    // numbers count as words: a progress ring, a stat tile or a table is pointed at from just below
    const words = it.type === 'text' || wordmark || ['progress', 'stat', 'table', 'checklist'].includes(it.type) || ((it.text || it.title) && it.type !== 'image');
    // the stick points at words from the side, like a presenter; the hand from just underneath
    const side = video.hand.side === 'left' ? -0.03 : 1.03;
    const def = hk === 'stick' && words ? [side, 0.55] : it.type === 'text' || wordmark ? [0.5, 1.02] : words ? [0.5, 0.93] : ANCH.center;
    let [fx0, fy0] = Array.isArray(anchor) ? anchor : ANCH[anchor] || def;
    // the side of something very wide would put the glove off the screen: point from below instead
    if (!anchor && hk === 'stick' && words) {
      const edge = sf.toScreen(it.x + it.w * fx0, it.y), W = sf.size.W;
      if (edge.x > W * 0.86 || edge.x < W * 0.14) [fx0, fy0] = it.type === 'text' ? [0.5, 1.02] : [0.5, 0.93];
    }
    const lx = (fx0 - 0.5) * it.w, ly = (fy0 - 0.5) * it.h, a = ((it.rot || 0) * Math.PI) / 180;
    return inFrame({ x: it.x + it.w / 2 + lx * Math.cos(a) - ly * Math.sin(a), y: it.y + it.h / 2 + lx * Math.sin(a) + ly * Math.cos(a) });
  }
  // after marking something, the pen lifts and the finger comes back to point at it (unless the next action has already taken the hand)
  async function backTo(st, r) { const tok = handTok; await sleep(120, r); if (tok !== handTok || hk === 'none') return; const p = aim(st.target, st.anchor); if (p) await handTo(p.x, p.y, r, 320); }
  async function after(st, r) { if (st.after === 'back') await settle(r); else if (st.after === 'off') await handOff(r); }

  // ---------- marker ink (in board space, so it stays on the thing it marks when the camera moves) ----------
  // its own layer above every item (items stack from 10000 up)
  const inkSvg = svgEl('svg', { class: 'sf-svg vp-ink-svg', width: 1, height: 1 });
  inkSvg.style.zIndex = '900000';
  sf.world.append(inkSvg);
  const inkG = svgEl('g', { class: 'vp-ink' }, inkSvg);
  const clearInk = () => { inkG.innerHTML = ''; };
  const px = (n) => n / (sf.cam.k || 1); // screen pixels to board units at the current zoom
  async function stroke(points, r, { color = INK, ms, width } = {}) {
    if (points.length < 2) return;
    const d = points.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const path = svgEl('path', { d, fill: 'none', stroke: color, 'stroke-width': width ?? px(7), 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'vp-stroke' }, inkG);
    const len = path.getTotalLength();
    path.style.strokeDasharray = `${len}`; path.style.strokeDashoffset = `${len}`;
    const cum = [0];
    for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
    const total = cum[cum.length - 1] || 1;
    await handTo(points[0].x, points[0].y, r);
    const tok = handTok;
    if (hk === 'hand') hand.pose = 'pen';
    const dur = ms ?? Math.max(450, Math.min(1800, total * (sf.cam.k || 1) * 1.6));
    let seg = 1;
    await tween(dur, (e) => {
      const at = e * total;
      while (seg < cum.length - 1 && cum[seg] < at) seg++;
      const a = points[seg - 1], b = points[seg], f = (at - cum[seg - 1]) / ((cum[seg] - cum[seg - 1]) || 1);
      if (tok === handTok) { hand.x = a.x + (b.x - a.x) * f; hand.y = a.y + (b.y - a.y) * f; }
      path.style.strokeDashoffset = `${len * (1 - e)}`;
    }, r, (t) => t);
    if (tok === handTok) hand.pose = poseFor(hk);
  }
  const jitter = (v, amt) => v + (Math.random() - 0.5) * amt;
  function circlePts(b) {
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2, rx = b.w / 2 * 1.14 + px(16), ry = b.h / 2 * 1.22 + px(16);
    const ph = Math.random() * 6, out = [];
    for (let i = 0; i <= 56; i++) { const t = -2.3 + (i / 56) * Math.PI * 2.12; const wob = 1 + 0.035 * Math.sin(3 * t + ph); out.push({ x: cx + Math.cos(t) * rx * wob, y: cy + Math.sin(t) * ry * wob }); }
    return out;
  }
  const underlinePts = (b) => Array.from({ length: 22 }, (_, i) => ({ x: b.x - px(4) + (b.w + px(8)) * (i / 21), y: b.y + b.h + px(3) + Math.sin(i / 3.2) * px(2) + i * px(0.15) }));
  function boxPts(b) {
    const p = px(12), x0 = b.x - p, y0 = b.y - p, x1 = b.x + b.w + p, y1 = b.y + b.h + p, j = px(4);
    const c = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0 + px(6)]];
    const out = [];
    for (let i = 0; i < c.length - 1; i++) for (let k = 0; k < 10; k++) out.push({ x: jitter(c[i][0] + (c[i + 1][0] - c[i][0]) * (k / 10), j), y: jitter(c[i][1] + (c[i + 1][1] - c[i][1]) * (k / 10), j) });
    return out;
  }
  const checkPts = (b) => { const s = Math.min(b.w, b.h) * 0.45, cx = b.x + b.w - s * 0.6, cy = b.y + s * 0.8; return [{ x: cx - s * 0.45, y: cy }, { x: cx - s * 0.12, y: cy + s * 0.38 }, { x: cx + s * 0.5, y: cy - s * 0.5 }]; };
  function edgeToward(b, tx, ty) {
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2, dx = tx - cx, dy = ty - cy;
    const s = Math.min(Math.abs((b.w / 2) / (dx || 1e-6)), Math.abs((b.h / 2) / (dy || 1e-6)));
    return { x: cx + dx * s, y: cy + dy * s };
  }
  async function arrow(a, bTo, r, color) {
    const ac = { x: a.x + a.w / 2, y: a.y + a.h / 2 }, bc = 'w' in bTo ? { x: bTo.x + bTo.w / 2, y: bTo.y + bTo.h / 2 } : bTo;
    const s = edgeToward(a, bc.x, bc.y), e = 'w' in bTo ? edgeToward(bTo, ac.x, ac.y) : bc;
    const L = Math.hypot(e.x - s.x, e.y - s.y) || 1, ux = (e.x - s.x) / L, uy = (e.y - s.y) / L;
    const s2 = { x: s.x + ux * px(14), y: s.y + uy * px(14) }, e2 = { x: e.x - ux * px(14), y: e.y - uy * px(14) };
    const c = { x: (s2.x + e2.x) / 2 - uy * L * 0.18, y: (s2.y + e2.y) / 2 + ux * L * 0.18 };
    const pts = Array.from({ length: 30 }, (_, i) => { const t = i / 29, v = 1 - t; return { x: v * v * s2.x + 2 * v * t * c.x + t * t * e2.x, y: v * v * s2.y + 2 * v * t * c.y + t * t * e2.y }; });
    await stroke(pts, r, { color });
    const end = pts[pts.length - 1], prev = pts[pts.length - 4], ang = Math.atan2(end.y - prev.y, end.x - prev.x), hl = px(26);
    for (const side of [-1, 1]) {
      const a2 = ang + Math.PI - side * 0.5;
      await stroke([end, { x: end.x + Math.cos(a2) * hl, y: end.y + Math.sin(a2) * hl }], r, { color, ms: 160 });
    }
  }
  async function write(text, b, r, color) {
    const size = px(Math.max(26, Math.min(64, frame.clientHeight * 0.06)));
    const x = b ? b.x : hand.x, y = b ? b.y + b.h + size * 1.05 : hand.y;
    const id = `vpc${Math.random().toString(36).slice(2, 8)}`;
    const clip = svgEl('clipPath', { id }, inkG);
    const rect = svgEl('rect', { x: x - size, y: y - size * 1.2, width: 0, height: size * 1.8 }, clip);
    const t = svgEl('text', { x, y, 'clip-path': `url(#${id})`, fill: color || INK, class: 'vp-write', 'font-size': size }, inkG);
    t.textContent = text;
    const w = t.getBBox().width;
    await handTo(x, y, r);
    const tok = handTok;
    if (hk === 'hand') hand.pose = 'pen';
    await tween(Math.max(600, text.length * 85), (e) => { rect.setAttribute('width', size + w * e); if (tok === handTok) { hand.x = x + w * e; hand.y = y + Math.sin(e * text.length * 1.7) * size * 0.12; } }, r, (q) => q);
    if (tok === handTok) hand.pose = poseFor(hk);
  }

  // ---------- voice and captions ----------
  const capEl = h('div', { class: 'vp-cap', hidden: true });
  const titleEl = h('div', { class: 'vp-title', hidden: true });
  fx.append(titleEl, capEl);
  let capWords = [], capAt = -1;
  function paintCaption() {
    if (captions === 'off' || !capWords.length) { capEl.hidden = true; return; }
    capEl.hidden = false;
    capEl.className = `vp-cap cap-${captions}`;
    if (captions === 'line') {
      capEl.replaceChildren(...capWords.map((w, i) => h('span', { class: i <= capAt ? 'said' : '' }, `${w} `)));
    } else {
      const i = Math.max(0, capAt), start = Math.floor(i / 3) * 3;
      capEl.replaceChildren(...capWords.slice(start, start + 3).map((w, k) => h('span', { class: start + k === i ? 'now' : '' }, w)));
    }
  }
  let voices = [];
  const loadVoices = () => new Promise((res) => {
    if (!('speechSynthesis' in window)) return res([]);
    const v = speechSynthesis.getVoices();
    if (v.length) return res(v);
    const done = () => res(speechSynthesis.getVoices());
    speechSynthesis.addEventListener('voiceschanged', done, { once: true });
    setTimeout(done, 1200);
  });
  function pickVoice() {
    const lang = video.voice.lang.toLowerCase();
    return voices.find((v) => video.voice.name && v.name === video.voice.name)
      || voices.find((v) => v.lang.toLowerCase() === lang) || voices.find((v) => v.lang.toLowerCase().startsWith(lang.split('-')[0]))
      || voices.find((v) => v.default) || voices[0] || null;
  }
  function say(text, r) {
    capWords = text ? text.split(/\s+/).filter(Boolean) : []; capAt = -1; paintCaption();
    if (!text) return Promise.resolve();
    const est = sayMs(text, video.voice.rate);
    // captions move with the voice when the device reports words, otherwise with an estimate
    let gotWords = false;
    const t0 = now();
    const timer = () => { if (!alive(r) || gotWords) return; const i = Math.min(capWords.length - 1, Math.floor(((now() - t0) / est) * capWords.length)); if (i !== capAt) { capAt = i; paintCaption(); } if (i < capWords.length - 1) requestAnimationFrame(timer); };
    requestAnimationFrame(timer);
    if (!voiceOn || !('speechSynthesis' in window) || !voices.length) { talking = true; return sleep(est, r).then(() => { talking = false; capAt = capWords.length - 1; paintCaption(); }); }
    return new Promise((res) => {
      const u = new SpeechSynthesisUtterance(text);
      const v = pickVoice(); if (v) { u.voice = v; u.lang = v.lang; } else u.lang = video.voice.lang;
      u.rate = video.voice.rate; u.pitch = video.voice.pitch;
      let over = false;
      const finish = () => { if (over) return; over = true; talking = false; capAt = capWords.length - 1; paintCaption(); res(); };
      u.onstart = () => { talking = true; };
      u.onend = finish; u.onerror = finish;
      u.onboundary = (e) => { if (e.name && e.name !== 'word') return; gotWords = true; const i = text.slice(0, e.charIndex).split(/\s+/).filter(Boolean).length; if (i !== capAt) { capAt = Math.min(capWords.length - 1, i); paintCaption(); } };
      talking = true;
      speechSynthesis.speak(u);
      // never hang on a voice that stops reporting
      sleep(est * 2 + 4000, r).then(finish);
    });
  }
  function showTitle(s) {
    if (!s.title) { titleEl.hidden = true; return; }
    titleEl.replaceChildren(h('b', null, s.title), s.subtitle ? h('small', null, s.subtitle) : null);
    titleEl.hidden = false;
    titleEl.classList.remove('out'); void titleEl.offsetWidth; titleEl.classList.add('in');
  }

  // ---------- steps ----------
  async function step(st, r) {
    if (!alive(r)) return;
    const b0 = st.target ? boxOf(st.target) : null;
    // marks on words hug the letters, not the (often much wider) text box
    const tIt = st.target ? E.byId(st.target) : null;
    const b = tIt?.type === 'text' ? inkBox(tIt) || b0 : b0;
    if (st.target && !b && !['pause', 'shake', 'wave', 'hand-off', 'hand-on'].includes(st.do)) return; // not on the board
    const color = st.color || INK;
    if (['point', 'tap', 'circle', 'underline', 'box', 'check', 'cross', 'arrow', 'write', 'highlight', 'shake'].includes(st.do) && st.target) liftOn(st.target);
    switch (st.do) {
      case 'point': { const p = aim(st.target, st.anchor); await handTo(p.x, p.y, r, st.ms); await gesture(st.gesture || 'wiggle', r); await after(st, r); break; }
      case 'tap': { const p = aim(st.target, st.anchor); await handTo(p.x, p.y, r, st.ms); await gesture(st.gesture || 'press', r); await after(st, r); break; }
      // a new pointer: the old one leaves the screen, the new one comes in with the next action
      case 'pointer': { if (st.kind && st.kind !== hk) { await handOff(r); hk = st.kind; hand.pose = poseFor(hk); drawnPose = ''; } break; }
      case 'circle': await stroke(circlePts(b), r, { color, ms: st.ms }); await backTo(st, r); break;
      case 'underline': await stroke(underlinePts(b), r, { color, ms: st.ms }); break;
      case 'box': await stroke(boxPts(b), r, { color, ms: st.ms }); await backTo(st, r); break;
      case 'check': await stroke(checkPts(b), r, { color: st.color || '#2fae66', ms: st.ms ?? 520 }); break;
      case 'cross': { const s = Math.min(b.w, b.h) * 0.32, cx = b.x + b.w / 2, cy = b.y + b.h / 2; await stroke([{ x: cx - s, y: cy - s }, { x: cx + s, y: cy + s }], r, { color }); await stroke([{ x: cx + s, y: cy - s }, { x: cx - s, y: cy + s }], r, { color }); break; }
      case 'arrow': { const to = typeof st.to === 'string' ? boxOf(st.to) : st.to; if (b && to) await arrow(b, to, r, color); break; }
      case 'draw': { if (!st.points) break; const pts = b ? st.points.map((p) => ({ x: b.x + p.x * b.w, y: b.y + p.y * b.h })) : st.points; await stroke(pts, r, { color, ms: st.ms }); break; }
      case 'write': if (st.text) await write(st.text, b, r, st.color); break;
      case 'drag': {
        const it = E.byId(st.target); if (!it) break;
        let dest = typeof st.to === 'string' ? boxOf(st.to) : st.to;
        if (!dest) break;
        const tx = 'w' in dest ? dest.x + dest.w / 2 - it.w / 2 : dest.x - it.w / 2, ty = 'w' in dest ? dest.y + dest.h / 2 - it.h / 2 : dest.y - it.h / 2;
        const g = { x: it.x + it.w / 2, y: it.y + it.h / 2 };
        await handTo(g.x, g.y, r);
        if (hk === 'hand') hand.pose = 'grab';
        await tween(140, (e) => { hand.scale = 1 - 0.06 * e; }, r);
        const x0 = it.x, y0 = it.y;
        await tween(st.ms ?? 1100, (e) => { const x = x0 + (tx - x0) * e, y = y0 + (ty - y0) * e; moveItem(it.id, x, y); hand.x = x + it.w / 2; hand.y = y + it.h / 2; hand.lift = Math.sin(Math.PI * e) * 14; }, r);
        await tween(140, (e) => { hand.scale = 0.94 + 0.06 * e; }, r);
        hand.pose = poseFor(hk); hand.lift = 0;
        break;
      }
      case 'shake': { if (b) { const p = aim(st.target, st.anchor); await handTo(p.x, p.y, r); } else if (!hand.shown) { const c = sf.toWorld(sf.size.W * 0.62, sf.size.H * 0.6); await handTo(c.x, c.y, r); } await tween(150, (e) => { hand.shake = e; }, r); await sleep(st.ms ?? 900, r); await tween(200, (e) => { hand.shake = 1 - e; }, r); break; }
      case 'wave': { if (!hand.shown) { const c = sf.toWorld(sf.size.W * 0.6, sf.size.H * 0.55); await handTo(c.x, c.y, r); } await tween(200, (e) => { hand.wave = e; }, r); await sleep(st.ms ?? 1300, r); await tween(250, (e) => { hand.wave = 1 - e; }, r); break; }
      case 'highlight': { const el = E.els.get(st.target); el?.classList.add('v-glow'); await sleep(st.ms ?? 1500, r); el?.classList.remove('v-glow'); break; }
      case 'zoom': await camera({ target: [st.target], zoom: st.zoom || 1.4 }, r); break;
      case 'scroll': { const f = frameOf({ target: [st.target] }); if (f) { revealIn(f, r, { at: 500 }); settleLift(); await scrollTo(f, r); } break; }
      case 'reveal': setHidden(st.target, false, E.byId(st.target)?.anim?.in && E.byId(st.target).anim.in !== 'none' ? E.byId(st.target).anim.in : 'pop'); await sleep(450, r); break;
      case 'hide': setHidden(st.target, true); await sleep(250, r); break;
      case 'pause': await sleep(st.ms ?? 800, r); break;
      case 'hand-off': await handOff(r); break;
      case 'hand-on': { const c = sf.toWorld(sf.size.W * 0.62, sf.size.H * 0.62); await handTo(c.x, c.y, r); break; }
      default: break;
    }
  }
  function runSteps(steps, r) {
    const all = [];
    let chain = sleep(350, r);
    for (const st of steps) {
      if (Number.isFinite(st.at)) all.push(sleep(st.at * 1000, r).then(() => step(st, r)));
      else { chain = chain.then(() => step(st, r)); }
    }
    all.push(chain);
    return Promise.all(all);
  }

  // ---------- scenes ----------
  function paintProgress() {
    if (video.timeline?.length) {
      const ch = (video.timeline.filter((e) => e.do === 'camera').length ? video.timeline.filter((e) => e.do === 'camera') : [{ t: 0 }]);
      prog.replaceChildren(...ch.map((c, i) => h('button', { type: 'button', class: `vp-seg${i < current ? ' done' : i === current ? ' now' : ''}`, title: `${Math.floor(c.t)} s`, onclick: () => seek(i, true) })));
      return;
    }
    prog.replaceChildren(...video.scenes.map((s, i) => h('button', { type: 'button', class: `vp-seg${i < current ? ' done' : i === current ? ' now' : ''}`, title: s.title || s.say.slice(0, 60) || `Scene ${i + 1}`, onclick: () => seek(i, true) })));
    sceneLab.textContent = current >= 0 ? `${current + 1}/${video.scenes.length}` : `${video.scenes.length} scenes`;
  }
  async function scene(i, r) {
    const s = video.scenes[i];
    current = i; paintProgress();
    if (!s.keepInk) clearInk();
    s.hide.forEach((id) => setHidden(id, true));
    s.show.forEach((id, k) => setTimeout(() => { if (alive(r)) setHidden(id, false, E.byId(id)?.anim?.in && E.byId(id).anim.in !== 'none' ? E.byId(id).anim.in : 'pop'); }, k * 140));
    showTitle(s);
    const est = Math.max(sayMs(s.say, video.voice.rate), 1600);
    const cam = camera(s.camera, r, false, est + s.hold * 1000);
    if (s.title && !s.say && !s.steps.length) { await Promise.all([cam, sleep(2600, r)]); }
    else await Promise.all([cam, say(s.say, r), runSteps(s.steps, r)]);
    if (s.title) setTimeout(() => titleEl.classList.add('out'), 0);
    await sleep(s.hold * 1000, r);
  }
  // put everything as it would be at the start of scene i
  function reset(i) {
    clearInk();
    for (const [id, p] of orig) { const it = E.byId(id); if (it && (it.x !== p.x || it.y !== p.y)) moveItem(id, p.x, p.y); }
    for (const id of new Set([...hidden, ...everShown])) setHidden(id, false);
    everShown.forEach((id) => setHidden(id, true));
    for (let j = 0; j < i; j++) { video.scenes[j].hide.forEach((id) => setHidden(id, true)); video.scenes[j].show.forEach((id) => setHidden(id, false)); }
    autoHideAll();
    for (let j = 0; j < i; j++) revealIn(frameOf(video.scenes[j].camera), run, { animate: false });
    capWords = []; paintCaption(); titleEl.hidden = true;
    hand.shown = false; hand.shake = 0; hand.wave = 0; hand.scale = 1; hand.ox = 0; hand.oy = 0; talking = false;
    hk = video.hand.kind; hand.pose = poseFor(hk); drawnPose = '';
    camera(video.scenes[i]?.camera, run, true);
  }
  // ---------- timeline videos: events at exact seconds, in step with an audio track ----------
  const timed = !!video.timeline?.length;
  const events = video.timeline || [];
  let audioEl = null;
  if (video.audio?.fileId) {
    audioEl = new Audio(); audioEl.preload = 'auto';
    fileUrl(video.audio.fileId, share).then((u) => { audioEl.src = u; }).catch(() => { audioEl = null; });
    audioEl.addEventListener('loadedmetadata', () => { paintProgress(); startInfo(); });
  }
  const lastAt = events.length ? events[events.length - 1].t * 1000 + 2500 : 0;
  const totalMs = () => (video.duration ? video.duration * 1000 : audioEl && Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration * 1000 - (video.audio.offset || 0) * 1000 : lastAt);
  let tBase = 0;
  const tnow = () => (!studio && audioEl && audioEl.src && !audioEl.paused ? audioEl.currentTime * 1000 - (video.audio.offset || 0) * 1000 : now() - tBase);
  const chapters = () => { const c = events.filter((e) => e.do === 'camera'); return c.length ? c : [{ t: 0 }]; };
  function fire(e, r) {
    if (e.do === 'camera') return camera({ target: e.targets, all: e.all, zoom: e.zoom, move: e.move, ms: e.ms }, r, false, 3000);
    if (e.do === 'show' || e.do === 'reveal') { (e.targets || [e.target]).filter(Boolean).forEach((id) => setHidden(id, false, E.byId(id)?.anim?.in && E.byId(id).anim.in !== 'none' ? E.byId(id).anim.in : 'pop')); return; }
    if (e.do === 'hide') { (e.targets || [e.target]).filter(Boolean).forEach((id) => setHidden(id, true)); return; }
    if (e.do === 'clear') { clearInk(); return; }
    return step(e, r);
  }
  function resetTimeline(T) {
    clearInk();
    for (const [id, p] of orig) { const it = E.byId(id); if (it && (it.x !== p.x || it.y !== p.y)) moveItem(id, p.x, p.y); }
    const shownLater = new Set(events.filter((e) => e.do === 'show' || e.do === 'reveal').flatMap((e) => e.targets || [e.target]).filter(Boolean));
    for (const id of new Set([...hidden, ...shownLater])) setHidden(id, false);
    shownLater.forEach((id) => setHidden(id, true));
    let cam = null;
    for (const e of events) {
      if (e.t * 1000 > T) break;
      if (e.do === 'camera') cam = e;
      else if (e.do === 'show' || e.do === 'reveal') (e.targets || [e.target]).filter(Boolean).forEach((id) => setHidden(id, false));
      else if (e.do === 'hide') (e.targets || [e.target]).filter(Boolean).forEach((id) => setHidden(id, true));
      else if (e.do === 'clear') clearInk();
    }
    autoHideAll();
    for (const e of events) { if (e.t * 1000 > T) break; if (e.do === 'camera') revealIn(frameOf({ target: e.targets, all: e.all, zoom: e.zoom }), run, { animate: false }); }
    const sw = events.filter((e) => e.do === 'pointer' && e.kind && e.t * 1000 <= T).pop();
    hand.shown = false; hand.shake = 0; hand.wave = 0; hand.scale = 1; hand.ox = 0; hand.oy = 0; talking = false;
    hk = sw ? sw.kind : video.hand.kind; hand.pose = poseFor(hk); drawnPose = '';
    camera(cam ? { target: cam.targets, all: cam.all, zoom: cam.zoom } : { all: true }, run, true);
  }
  async function playTimeline(fromMs) {
    const r = ++run;
    resetTimeline(fromMs - 1);
    let idx = events.findIndex((e) => e.t * 1000 >= fromMs); if (idx < 0) idx = events.length;
    setPaused(false); playing = true; root.classList.add('is-playing');
    tBase = now() - fromMs;
    if (audioEl?.src && !studio) { audioEl.currentTime = Math.max(0, fromMs / 1000 + (video.audio.offset || 0)); await audioEl.play().catch(() => {}); }
    talking = true; // a timeline is someone talking the whole way through: the hand sways a little
    await new Promise((done) => {
      const tick = () => {
        if (!alive(r)) return done();
        if (!paused) {
          const T = tnow();
          while (idx < events.length && events[idx].t * 1000 <= T) fire(events[idx++], r);
          current = Math.max(0, chapters().filter((c) => c.t * 1000 <= T).length - 1);
          paintClock(T);
          if (T >= totalMs() && idx >= events.length) return done();
        }
        requestAnimationFrame(tick);
      };
      tick();
    });
    if (!alive(r)) return;
    audioEl?.pause(); talking = false;
    await handOff(r);
    playing = false; root.classList.remove('is-playing'); setPaused(true);
    showEnd(); onEnded?.();
  }
  let lastSec = -1;
  function paintClock(T) {
    const s = Math.floor(T / 1000); if (s === lastSec) return; lastSec = s;
    const f = (x) => `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, '0')}`;
    sceneLab.textContent = `${f(Math.max(0, s))} / ${f(totalMs() / 1000)}`;
    prog.querySelectorAll('.vp-seg').forEach((el, i) => { el.classList.toggle('done', i < current); el.classList.toggle('now', i === current); });
  }

  let onEnded = null;
  async function playFrom(i) {
    if (timed) return playTimeline(i > 0 ? chapters()[Math.min(i, chapters().length - 1)].t * 1000 : 0);
    const r = ++run;
    try { speechSynthesis?.cancel(); } catch { /* none */ }
    reset(i);
    setPaused(false); playing = true; root.classList.add('is-playing');
    if (audioEl?.src && i === 0 && !studio) { audioEl.currentTime = Math.max(0, video.audio.offset || 0); audioEl.play().catch(() => {}); }
    for (let k = i; k < video.scenes.length; k++) { if (!alive(r)) return; await scene(k, r); }
    if (!alive(r)) return;
    await handOff(r);
    playing = false; root.classList.remove('is-playing'); setPaused(true); current = video.scenes.length; paintProgress();
    showEnd();
    onEnded?.();
  }
  function seek(i, play) { endEl.hidden = true; startEl.hidden = true; audioEl?.pause(); if (play) playFrom(i); else { run++; if (timed) resetTimeline(0); else reset(i); current = i; paintProgress(); } }
  function toggle() {
    startEl.hidden = true;
    if (!playing) { endEl.hidden = true; playFrom(timed ? 0 : current >= 0 && current < video.scenes.length ? current : 0); return; }
    setPaused(!paused);
  }

  // big start button (a voice may only start after a tap) and the end card
  const startSmall = h('small');
  const startEl = h('button', { type: 'button', class: 'vp-start', onclick: () => toggle() }, h('span', { class: 'vp-start-ic' }, '▶'), h('b', null, video.title), startSmall);
  function startInfo() {
    const secs = video.timeline?.length ? Math.round(totalMs() / 1000) : Math.max(1, Math.round(video.scenes.reduce((t, s) => t + Math.max(sayMs(s.say, video.voice.rate), 1600) + s.hold * 1000 + s.steps.length * 700, 0) / 1000));
    startSmall.textContent = video.timeline?.length ? `${secs} s${video.audio ? ' · with its audio' : ' · silent: talk over it while you screen record'}` : `${video.scenes.length} scenes · about ${secs} s`;
  }
  const endEl = h('div', { class: 'vp-end', hidden: true }, h('button', { type: 'button', class: 'btn primary', onclick: () => seek(0, true) }, '↺ Watch again'), h('button', { type: 'button', class: 'btn', onclick: () => close() }, 'Close'));
  fx.append(startEl, endEl);
  startInfo();
  const showEnd = () => { if (!recording && !studio) endEl.hidden = false; };
  if (studio) startEl.hidden = true;

  // ---------- recording to a file ----------
  let recording = null;
  async function record() {
    if (!navigator.mediaDevices?.getDisplayMedia || typeof MediaRecorder === 'undefined' || inApp) {
      recHint(); return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30, displaySurface: 'browser' }, audio: true, preferCurrentTab: true, selfBrowserSurface: 'include', systemAudio: 'include' });
    } catch { return; }
    const [track] = stream.getVideoTracks();
    try { if (window.CropTarget && track.cropTo) await track.cropTo(await window.CropTarget.fromElement(frame)); } catch { /* whole tab then */ }
    const mime = ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      root.classList.remove('recording'); recording = null;
      const blob = new Blob(chunks, { type: mime || 'video/webm' });
      const name = `${video.title.replace(/[^\w\s-]+/g, '').trim().replace(/\s+/g, '-') || 'flowmap-video'}.${(mime || 'webm').includes('mp4') ? 'mp4' : 'webm'}`;
      await saveFile(name, blob).catch(() => {});
      endEl.hidden = false;
    };
    track.addEventListener('ended', () => { if (rec.state !== 'inactive') rec.stop(); });
    recording = rec;
    root.classList.add('recording');
    run++; if (timed) resetTimeline(0); else reset(0); startEl.hidden = true; endEl.hidden = true;
    for (const n of [3, 2, 1]) { countEl.textContent = String(n); countEl.hidden = false; await new Promise((res) => setTimeout(res, 800)); }
    countEl.hidden = true;
    rec.start(500);
    onEnded = () => { onEnded = null; setTimeout(() => { if (rec.state !== 'inactive') rec.stop(); }, 600); };
    playFrom(0);
  }
  const countEl = h('div', { class: 'vp-count', hidden: true });
  root.append(countEl);
  function recHint() {
    const box = h('div', { class: 'vp-hint' },
      h('b', null, '⏺ Record with your screen recorder'),
      h('p', null, inApp ? 'On Android: pull down the quick settings, tap Screen record (choose "Record audio: device"), come back and tap ▶. The controls hide while it plays.' : 'This browser cannot record the page by itself. Use your computer\'s screen recorder (on Windows: Win+G; on Mac: Cmd+Shift+5), then tap ▶. The controls hide while it plays.'),
      h('button', { type: 'button', class: 'btn primary', onclick: () => box.remove() }, 'OK'));
    root.append(box);
  }

  // ---------- controls ----------
  let hideT = 0;
  const wake = () => { root.classList.remove('idle'); clearTimeout(hideT); hideT = setTimeout(() => { if (playing && !paused) root.classList.add('idle'); }, 2200); };
  root.addEventListener('pointermove', wake); root.addEventListener('pointerdown', wake);
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    else if (e.key === ' ' || e.key === 'k') { e.preventDefault(); toggle(); }
    else if (e.key === 'ArrowRight') seek(Math.min(video.scenes.length - 1, Math.max(0, current) + 1), playing);
    else if (e.key === 'ArrowLeft') seek(Math.max(0, current - 1), playing);
  };
  document.addEventListener('keydown', onKey, true);
  const offBack = onBack(() => { close(); return true; });
  function close() {
    run++;
    audioEl?.pause();
    try { speechSynthesis?.cancel(); } catch { /* none */ }
    if (recording && recording.state !== 'inactive') recording.stop();
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    offBack();
    editor.destroy();
    root.remove();
    document.documentElement.classList.remove('vp-open');
    if (bg.theme) { if (themeBefore) document.documentElement.dataset.theme = themeBefore; else delete document.documentElement.dataset.theme; }
    onClose?.();
  }

  loadVoices().then((v) => { voices = v; });
  const handsReady = hk !== 'none' ? preloadHands(video.hand.skin) : Promise.resolve();
  run++; if (timed) resetTimeline(0); else reset(0); current = -1; paintProgress();
  return { close, play: () => toggle(), studio: studio ? studioApi() : null };

  // what a recorder needs: wait until every picture and font is in, play once, know the length and the cues
  function studioApi() {
    const pictures = () => Promise.all([...host.querySelectorAll('img')].map((im) => (im.complete ? null : new Promise((res) => { im.addEventListener('load', res, { once: true }); im.addEventListener('error', res, { once: true }); setTimeout(res, 15000); }))));
    const ready = (async () => {
      await handsReady; await document.fonts?.ready;
      // board pictures load from blobs a moment after the board draws
      for (let k = 0; k < 3; k++) { await new Promise((res) => setTimeout(res, 400)); await pictures(); }
      return true;
    })();
    const labelOf = (id) => { const it = id && E.byId(id); return it ? String(it.text || it.title || it.data?.name || it.type).replace(/\s+/g, ' ').slice(0, 60) : ''; };
    const durationMs = () => Math.round(timed ? totalMs() : video.scenes.reduce((t, s) => t + Math.max(sayMs(s.say, video.voice.rate), 1600) + s.hold * 1000, 0));
    return {
      ready,
      title: video.title, format, style: video.style,
      size: () => ({ width: frame.clientWidth, height: frame.clientHeight }),
      durationMs,
      audio: video.audio ? { fileId: video.audio.fileId, name: video.audio.name || '', offset: video.audio.offset || 0 } : null,
      audioData: async () => { if (!video.audio?.fileId) return null; const u = await fileUrl(video.audio.fileId, share); const b = await (await fetch(u)).blob(); const buf = new Uint8Array(await b.arrayBuffer()); let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000)); return { mime: b.type, base64: btoa(bin), offset: video.audio.offset || 0 }; },
      cues: () => (timed ? events.map((e) => ({ t: e.t, do: e.do, target: (e.targets || [e.target]).filter(Boolean).map(labelOf).filter(Boolean) })) : video.scenes.map((s, i) => ({ scene: i + 1, say: s.say, title: s.title || '' }))),
      play: () => new Promise((res) => { onEnded = () => { onEnded = null; res(true); }; startEl.hidden = true; endEl.hidden = true; playFrom(0); }),
      frameEl: frame,
    };
  }
}
