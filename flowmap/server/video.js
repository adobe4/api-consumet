// Video tools for AI agents connected over MCP. FlowMap is the stage, not a video library: the agent lays out
// the visuals on a board and writes a take (scenes or a timeline); the studio acts it out (camera moves and an
// on-screen hand that points, taps, circles, draws, writes and drags things) and the agent's recorder captures
// it into an MP4, which the agent finishes in its own editor. A take is kept only until it is recorded.
import { HttpError } from './models.js';
import { findBoard, createBoard, saveBoard, addInto, addFile, lintBoard, itemFromSpec, ITEM_SCHEMA, CONN_SCHEMA } from './boards.js';
import { fetchImage, fetchAudio } from './preview.js';
import { emptyBoard, bounds } from '../shared/board.js';
import { sanitizeVideo, resolveTargets, autoVideo, videoMs, VIDEO_FORMATS, VIDEO_STYLES, HAND_KINDS, GESTURES, ANCHORS, VIDEO_FLOORS, VIDEO_THEMES, BACKGROUND_COLORS, HAND_SKINS, CAPTIONS, CAMERA_MOVES, STEP_KINDS, EVENT_KINDS, VIDEO_LIMITS } from '../shared/video.js';

const parse = (s) => { try { return JSON.parse(s); } catch { return emptyBoard(); } };
const APP_URL = (process.env.PUBLIC_URL || 'https://flowmap-tau.vercel.app').replace(/\/$/, '');
// takes live in their own table for a day (each use keeps them a day longer), never on the board
export const TAKE_HOURS = 24;
const parseTake = (row) => { try { return JSON.parse(row.data); } catch { return null; } };
async function listTakes(db, uid, boardId) {
  const rows = await db.all("SELECT id, data FROM video_takes WHERE user_id = ? AND board_id = ? AND expires_at > datetime('now') ORDER BY created_at", uid, boardId);
  return rows.map(parseTake).filter(Boolean);
}
async function saveTake(db, uid, boardId, v) {
  await db.run(`INSERT INTO video_takes (id, user_id, board_id, data, expires_at) VALUES (?, ?, ?, ?, datetime('now', '+${TAKE_HOURS} hours'))
    ON CONFLICT(id) DO UPDATE SET data = excluded.data, expires_at = excluded.expires_at WHERE video_takes.user_id = excluded.user_id`, v.id, uid, boardId, JSON.stringify(v));
}
async function findTake(db, uid, boardId, idOrTitle, { newest = false } = {}) {
  const takes = await listTakes(db, uid, boardId);
  const v = idOrTitle ? takes.find((x) => x.id === idOrTitle) || takes.find((x) => x.title.toLowerCase() === String(idOrTitle).toLowerCase()) : newest ? takes[takes.length - 1] : null;
  if (!v) throw new HttpError(400, `No take${idOrTitle ? ` "${idOrTitle}"` : ''} on this board (takes are kept ${TAKE_HOURS} hours, until recorded). Takes: ${takes.map((x) => `${x.id} ${x.title}`).join(', ') || 'none'}. Make one with make_video.`);
  return v;
}
// FlowMap is the stage: the agent records what plays there into an MP4, then edits it in its own tools
const recordOf = (ctx, boardId, videoId) => {
  if (!ctx.studioKey) return undefined;
  const url = `${APP_URL}/studio.html?k=${ctx.studioKey(boardId, videoId)}`;
  return { record_url: url, recorder: `${APP_URL}/tools/record.mjs`, command: `curl -sO ${APP_URL}/tools/record.mjs && node record.mjs "${url}" video.mp4`, expires_in_hours: 6, take_kept_hours: TAKE_HOURS,
    how: 'Needs Node 18+, Playwright (npm i playwright; npx playwright install chromium) and ffmpeg. It plays the video in a headless browser and captures it frame by frame (smooth, exact timing) into an MP4 (add --png frames/ for a PNG sequence). To try another background without changing the video, add &floor=dots|grid|plain&theme=light|dark&color=<name or hex> to the record_url. Next to it, video.cues.json lists every action with its second, to sync your edit in Remotion, HyperFrames or any editor. The studio link opens only this video and expires; get a new one with record_link.' };
};

export const VIDEO_GUIDE = `VIDEOS: FlowMap is the STAGE for screen-recorded videos, not a place to keep or watch them. make_video sets up a take (what plays on a board), returns a record_url, and you record it to an MP4 with the recorder (see record_link), then finish the edit in your own tools (Remotion, HyperFrames, ffmpeg) and give the owner the MP4. Takes are not saved on the board and disappear after a day. What plays inside FlowMap (voice, camera moves and an on-screen hand that points, taps, circles, underlines, draws arrows, writes words, drags things, scrolls the screen and shakes while talking). Build the visuals as items in the same call (give each a ref) or use what is on the board, then write scenes: say (the voiceover), camera.target (refs to frame), show (refs that pop in), steps (hand actions on refs). Pictures: add image items with an https url (logos, screenshots, product photos, animated GIFs; a web page link gives its preview picture), FlowMap keeps a copy; or use add_image. Styles: yapper (DEFAULT for TikTok/Reels talking videos: someone pointing at a phone screen; 9:16, no captions, big finger, the hand scrolls from screen to screen), board (the board's own tactile look shown as it is: cards, notes, logos and pictures placed freely, no frames or sections, no animations, few words), explainer (16:9, hand points, circles, arrows between ideas), documentary (calm drift, no hand, titles), tutorial (numbered steps, taps and check marks), reel (9:16 with word-by-word captions). For yapper and reels: ONE idea per screen. Place the screens FREELY across the canvas in any direction (to the right, up, diagonally, back to the left; never forced into one column going down), each about 560-760 wide, far enough apart that the next one does not peek in (about 400 sideways, 900 up or down), so the camera travels between them; per screen use one big picture or logo plus 2-5 huge words (size 60-110, bold, display or round font), never sentences or paragraphs, because viewers do not pause to read. The voice does the explaining, the screen only shows the punchline. Short spoken scenes (1-2 sentences), point at or tap the thing being talked about, circle the key number. Pictures: prefer REAL assets over emojis or drawn shapes: real logos and brand icons (cdn.simpleicons.org/<brand>, api.iconify.design/logos/<name>.svg), real PNGs with a clear background, real GIFs (a direct .gif media link), real screenshots and photos; show pictures clean and serious by default: finish none, shadow flat, no stroke. Never put a stroke or a shadow on logos, wordmarks, money notes, screenshots or documents. A sticker stroke (strokeW 6-10) or a soft shadow is only for an odd cut-out object that gets lost on the background, at most one or two per video. Camera: keep it close. Frame one idea at a time and move to the next; do not zoom out so far that everything shows at once (it spoils what comes next and the words get tiny), zoom out only a little to reveal the one thing next to it. BEFORE make_video, ask the owner which background they want (floor dots/grid/plain, light or dark, an optional warm colour like paper, sand, clay, cream, charcoal, espresso; say what the board uses now) unless they already said, and pass it as background. Build with the board's own features, not only text and pictures: frames as screens, cards, notes, stickers, shapes (pill buttons, ellipses, stars, speech bubbles, arrows), checklists, progress bars, stat tiles, tables, a connection line only when it really explains something (rarely), paper clips, pins and tape, link previews, and hide items (covers to reveal). Read video_help for every action and timing. Record the take and give the owner the MP4.`;

const STEP_SCHEMA = {
  type: 'object',
  properties: {
    do: { type: 'string', enum: STEP_KINDS, description: 'scroll: the finger drags the screen to the target. point: hand moves to it and points, then wiggles (see gesture). tap: points and presses. pointer: switch the pointer kind (see kind). circle / underline / box / check / cross: hand draws that mark on it with a marker. arrow: draws an arrow from target to "to". draw: hand draws "points" (fractions 0-1 of the target box when target is given, else board coordinates). write: hand writes "text" in handwriting next to the target. drag: hand grabs the target and moves it to "to" (a ref or {x,y}). shake: the hand shakes for emphasis. wave: hand waves. highlight: the target glows. zoom: camera zooms to the target ("zoom" times closer). reveal / hide: make the target appear or disappear. pause: wait "ms". hand-off / hand-on: hide or show the hand.' },
    target: { type: 'string', description: 'Item id or ref' },
    to: { description: 'For arrow and drag: an item id/ref, or {x, y} on the board' },
    points: { type: 'array', items: { type: 'array', items: { type: 'number' } }, description: 'For draw: [[x,y], ...]' },
    text: { type: 'string', description: 'For write: the words to handwrite (short)' },
    color: { type: 'string', description: 'Marker colour, hex. Default warm red-orange' },
    at: { type: 'number', description: 'Seconds after the scene starts. Leave out to run after the previous step.' },
    ms: { type: 'number', description: 'How long the action takes, milliseconds' },
    zoom: { type: 'number', description: 'For zoom: how much closer (1.5 = 50% closer)' },
    gesture: { type: 'string', enum: GESTURES, description: 'For point/tap: what the pointer does once there. wiggle (quick left-right like shaking a mouse cursor at it; default for point), bob (pops up and down), press (pushes in; default for tap), nudge (pokes forward and back twice), pulse (the hand grows and shrinks at the tip, like saying THIS), knock (tap-tap-tap on the board, like tapping a screen or a whiteboard), still, ripple (a ring on screen; looks artificial, rarely)' },
    anchor: { description: `For point/tap/shake: where on the target the finger lands: ${ANCHORS.join(', ')}, or [fx, fy] fractions of its box ([0.5, 0.5] = the middle). Default: the middle of a picture; just under the words of text and wide wordmark logos, in the space below the words on a button or card (the stick points at words from the side), so no letter is covered` },
    after: { type: 'string', enum: ['stay', 'back', 'off'], description: 'For point/tap: stay on the target (default), back (drop back a little so it can be seen), off (the hand leaves the screen)' },
    kind: { type: 'string', enum: HAND_KINDS, description: 'For do "pointer": switch the pointer from now on: hand (3D hand), stick (white cartoon glove on a chrome telescopic pointer stick, held from off screen), cursor (mouse arrow), pen, custom, none' },
  },
  required: ['do'],
};
const EVENT_SCHEMA = {
  type: 'object',
  properties: {
    t: { type: 'number', description: 'Exact second the action starts (0 = the start of the video / audio)' },
    do: { type: 'string', enum: EVENT_KINDS, description: 'Any step action (see video_help), plus camera (frame targets, zoom in or out, move: glide/cut/scroll/drift), show and hide (items appear/disappear), clear (wipe the marker ink)' },
    target: { description: 'Item id/ref; for camera/show/hide a list of them, or "all" for the whole board' },
    to: { description: 'For arrow and drag: an item id/ref, or {x, y}' },
    points: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
    text: { type: 'string' }, color: { type: 'string' },
    ms: { type: 'number', description: 'How long the action takes, milliseconds (match the audio)' },
    zoom: { type: 'number', description: 'Camera/zoom: 1 = fit the targets, 2 = twice as close, 0.5 = zoomed out to show what is around' },
    move: { type: 'string', enum: CAMERA_MOVES },
    gesture: { type: 'string', enum: GESTURES, description: 'For point/tap: what the pointer does once there. wiggle (quick left-right like shaking a mouse cursor at it; default for point), bob (pops up and down), press (pushes in; default for tap), nudge (pokes forward and back twice), pulse (the hand grows and shrinks at the tip, like saying THIS), knock (tap-tap-tap on the board, like tapping a screen or a whiteboard), still, ripple (a ring on screen; looks artificial, rarely)' },
    anchor: { description: `For point/tap/shake: where on the target the finger lands: ${ANCHORS.join(', ')}, or [fx, fy] fractions of its box ([0.5, 0.5] = the middle). Default: the middle of a picture; just under the words of text and wide wordmark logos, in the space below the words on a button or card (the stick points at words from the side), so no letter is covered` },
    after: { type: 'string', enum: ['stay', 'back', 'off'], description: 'For point/tap: stay on the target (default), back (drop back a little so it can be seen), off (the hand leaves the screen)' },
    kind: { type: 'string', enum: HAND_KINDS, description: 'For do "pointer": switch the pointer from now on: hand (3D hand), stick (white cartoon glove on a chrome telescopic pointer stick, held from off screen), cursor (mouse arrow), pen, custom, none' },
  },
  required: ['t', 'do'],
};
const AUDIO_PROPS = {
  audio_url: { type: 'string', description: 'https link to the voice track (mp3, m4a, wav, ogg; up to 2.2 MB, about 2 minutes). FlowMap keeps a copy and plays it with the video.' },
  audio_base64: { type: 'string', description: 'The voice track itself, base64 (small files only, under 700 KB)' },
  audio_mime: { type: 'string', description: 'With audio_base64, e.g. audio/mpeg' },
  audio_seconds: { type: 'number', description: 'Length of the audio in seconds, if you know it' },
};
const SCENE_SCHEMA = {
  type: 'object',
  properties: {
    say: { type: 'string', description: 'Voiceover for this scene (also the captions). Short, spoken, natural.' },
    title: { type: 'string', description: 'Optional big title on screen (intro, chapter, punchline)' },
    subtitle: { type: 'string', description: 'Optional smaller line under the title' },
    camera: { type: 'object', properties: { target: { description: 'Item id/ref or a list of them to frame; "all" for the whole board' }, zoom: { type: 'number', description: '1 = fit; 1.4 = closer' }, move: { type: 'string', enum: CAMERA_MOVES, description: 'scroll (the finger drags the screen there; default for yapper), glide (smooth move), cut (jump), drift (slow documentary push-in)' } } },
    show: { type: 'array', items: { type: 'string' }, description: 'Items that pop in at the start of this scene (hidden until then)' },
    hide: { type: 'array', items: { type: 'string' }, description: 'Items that disappear at the start of this scene' },
    steps: { type: 'array', items: STEP_SCHEMA, description: `Hand and camera actions, up to ${VIDEO_LIMITS.steps}` },
    hold: { type: 'number', description: 'Extra seconds to stay on the scene after the voice ends' },
    keepInk: { type: 'boolean', description: 'Keep the marks drawn in the previous scene' },
  },
};
const LOOK_PROPS = {
  title: { type: 'string' },
  style: { type: 'string', enum: VIDEO_STYLES, description: 'yapper = TikTok talker pointing at a phone screen (no captions, scrolling); board = the board\'s own tactile look shown as it is, items placed freely in any direction, no animations; explainer, documentary, tutorial, reel' },
  format: { type: 'string', enum: VIDEO_FORMATS, description: '16:9 YouTube, 9:16 reels/TikTok/Shorts, 1:1 feed' },
  voice: { type: 'object', properties: { lang: { type: 'string', description: 'Voice language, e.g. en-US, en-GB, sw (Swahili)' }, rate: { type: 'number', description: '0.5-2, 1 normal' }, pitch: { type: 'number' }, on: { type: 'boolean', description: 'false: silent with captions, for the owner to narrate' } } },
  captions: { type: 'string', enum: CAPTIONS, description: 'line (a subtitle line), words (big word-by-word, for reels), off' },
  background: { type: 'object', description: 'The look behind everything. ASK THE OWNER FIRST which background they want (offer these options and say what the board uses now), unless they already said.', properties: {
    floor: { type: 'string', enum: VIDEO_FLOORS, description: 'Board floor pattern: dots, grid or plain' },
    theme: { type: 'string', enum: VIDEO_THEMES, description: 'light (warm paper look) or dark (charcoal)' },
    color: { type: 'string', description: `A warm background colour: ${Object.keys(BACKGROUND_COLORS).join(', ')}, or a hex` } } },
  hand: { type: 'object', properties: { kind: { type: 'string', enum: HAND_KINDS, description: 'hand (a real-looking 3D pointing hand), stick (a white cartoon glove on a chrome telescopic pointer stick, held from off screen, like a presenter pointing), cursor (mouse arrow), pen (hand holding a marker), custom (the owner\'s own pointer picture), none. Switch mid-video with the pointer action.' }, skin: { type: 'string', enum: HAND_SKINS }, size: { type: 'number', description: 'Pixels, 50-320' }, side: { type: 'string', enum: ['right', 'left'], description: 'Which side the arm comes from' } } },
};
const BOARD_ARG = { type: 'string', description: 'Board id or name. A name that does not exist yet makes a new board with that name.' };

async function boardFor(db, uid, ref, create = true) {
  try { const r = await findBoard(db, uid, ref); return r; }
  catch (e) { if (!create || /^\d+$/.test(String(ref ?? ''))) throw e; }
  const b = await createBoard(db, uid, { name: String(ref || 'Video').slice(0, 80), icon: '🎬' });
  return findBoard(db, uid, b.id);
}
// a voice track for a video: from a link or sent directly
async function storeAudio(db, uid, boardId, a) {
  if (!a.audio_url && !a.audio_base64) return null;
  const got = a.audio_url ? await fetchAudio(a.audio_url) : { mime: String(a.audio_mime || 'audio/mpeg'), data: String(a.audio_base64), name: 'voice' };
  const f = await addFile(db, uid, { boardId, name: got.name || 'voice', mime: got.mime, data: got.data });
  return { fileId: f.id, name: f.name, offset: 0, ...(Number.isFinite(a.audio_seconds) ? { seconds: a.audio_seconds } : {}) };
}
// keep a copy of every linked picture on the board (logos, screenshots, GIFs), so it never breaks later, and give
// it its real shape. A web page link becomes that page's preview picture.
async function storeImages(db, uid, boardId, d, ids) {
  const notes = [];
  for (const it of d.items.filter((i) => ids.includes(i.id) && i.type === 'image' && i.data?.url && !i.data.fileId).slice(0, 12)) {
    try {
      const img = await fetchImage(it.data.url);
      const f = await addFile(db, uid, { boardId, name: img.name, mime: img.mime, data: img.data });
      it.data.fileId = f.id;
      if (img.width > 0 && img.height > 0) it.h = Math.max(20, Math.round(it.w * (img.height / img.width)));
    } catch (e) { notes.push(`Image ${it.data.url.slice(0, 80)} stays a link: ${e.message}`); }
  }
  return notes;
}
const summary = (v) => ({ id: v.id, title: v.title, style: v.style, format: v.format, ...(v.timeline ? { mode: 'timeline', events: v.timeline.length } : { scenes: v.scenes.length }), seconds: Math.round(videoMs(v) / 1000), ...(v.audio ? { audio: v.audio.name || 'yes' } : {}) });

export const VIDEO_TOOLS = [
  { name: 'make_video', description: `Set up a video take on a board, to record. ${VIDEO_GUIDE} Pass items (with refs) to build the visuals in the same call, placed at "at" (default: right of what is there; item x/y relative to it). Set auto=true to get a first cut from the board's slides instead of writing scenes. Pass replace (a take id) to rewrite a take.`,
    input_schema: { type: 'object', properties: { board: BOARD_ARG, ...LOOK_PROPS,
      items: { type: 'array', items: ITEM_SCHEMA, description: 'Visuals to add for the video (give each a ref to use in scenes)' },
      connections: { type: 'array', items: CONN_SCHEMA },
      at: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, description: 'Board position for the new items. {"x":0,"y":0} makes their x/y absolute.' },
      scenes: { type: 'array', items: SCENE_SCHEMA },
      timeline: { type: 'array', items: EVENT_SCHEMA, description: 'Instead of scenes: every action at an exact second, to match your audio or plan. FlowMap adds no voice and no captions. Read video_help first.' },
      duration: { type: 'number', description: 'Video length in seconds (default: the audio length, or the last action + 2 s)' },
      ...AUDIO_PROPS,
      auto: { type: 'boolean', description: 'Build scenes from the slides (frames) on the board' },
      replace: { type: 'string', description: 'Id of a take on this board to rewrite' } }, required: ['board'] },
    run: async (ctx, a) => {
      const { db, uid } = ctx;
      const r = await boardFor(db, uid, a.board);
      const d = parse(r.data);
      let refs = {};
      let added = [];
      if (Array.isArray(a.items) && a.items.length) {
        const b = bounds((d.items || []).filter((i) => i.type !== 'ink'));
        const origin = a.at && Number.isFinite(a.at.x) && Number.isFinite(a.at.y) ? a.at : b ? { x: b.x1 + 300, y: b.y0 } : { x: 0, y: 0 };
        const out = addInto(d, { items: a.items, connections: a.connections }, origin);
        refs = out.refs; added = out.ids;
      }
      const imgNotes = added.length ? await storeImages(db, uid, r.id, d, added) : [];
      let v;
      if (Array.isArray(a.timeline) && a.timeline.length) {
        v = sanitizeVideo({ ...pickLook(a), timeline: a.timeline, duration: a.duration, scenes: [] });
      } else if (a.auto || !Array.isArray(a.scenes) || !a.scenes.length) {
        v = autoVideo(d, { title: a.title, style: a.style, format: a.format });
        if (!v.scenes.length) throw new HttpError(400, 'This board has nothing to make a video from yet. Pass items and scenes, or add slides (frames) first.');
        Object.assign(v, sanitizeVideo({ ...v, ...pickLook(a), scenes: v.scenes }));
      } else {
        v = sanitizeVideo({ ...pickLook(a), scenes: a.scenes });
      }
      const unknown = resolveTargets(v, refs, new Set(d.items.map((i) => i.id)));
      const wide = cameraChecks(v, d);
      const audio = await storeAudio(db, uid, r.id, a);
      if (audio) v.audio = audio;
      if (a.replace) v.id = (await findTake(db, uid, r.id, a.replace)).id;
      else if ((await listTakes(db, uid, r.id)).length >= VIDEO_LIMITS.videos) throw new HttpError(400, `A board holds ${VIDEO_LIMITS.videos} takes at a time. Delete one (delete_video) or wait a day.`);
      if (added.length) await saveBoard(db, uid, r.id, { data: d }); // the visuals belong to the board; the take does not
      await saveTake(db, uid, r.id, v);
      const check = added.length ? lintBoard(d, new Set(added)) : [];
      const warnings = [...(unknown.length ? [`These targets are not on the board, so those actions are skipped: ${unknown.slice(0, 20).join(', ')}`] : []), ...imgNotes, ...wide];
      return { board: r.id, name: r.name, video: summary(v), record: recordOf(ctx, r.id, v.id), added: added.length, refs,
        ...(warnings.length ? { warnings } : {}),
        ...(check.length ? { designCheck: check.slice(0, 10) } : {}) };
    } },
  { name: 'add_image', description: 'Put a picture on a board: a logo, a screenshot, a product photo or an animated GIF, from a link. FlowMap keeps its own copy and gives it its real shape. A web page link (e.g. a website home page) gives that page\'s preview picture. Returns the item id to use in videos.',
    input_schema: { type: 'object', properties: { board: BOARD_ARG, url: { type: 'string', description: 'https link to a .png, .jpg, .gif, .webp or .svg (or a web page)' },
      x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number', description: 'Width on the board (height follows the picture)' }, rot: { type: 'number' }, caption: { type: 'string', description: 'Optional words under the picture' } }, required: ['board', 'url'] },
    run: async ({ db, uid }, a) => {
      const r = await boardFor(db, uid, a.board);
      const d = parse(r.data);
      const img = await fetchImage(a.url);
      const f = await addFile(db, uid, { boardId: r.id, name: img.name, mime: img.mime, data: img.data });
      const b = bounds((d.items || []).filter((i) => i.type !== 'ink'));
      const w = Number.isFinite(a.w) ? Math.max(20, Math.min(4000, a.w)) : 480;
      const h = img.width > 0 && img.height > 0 ? Math.round(w * (img.height / img.width)) : Math.round(w * 0.6);
      const it = itemFromSpec({ type: 'image', url: img.url, w, h, rot: a.rot, text: a.caption, x: Number.isFinite(a.x) ? a.x : b ? b.x1 + 200 : 0, y: Number.isFinite(a.y) ? a.y : b ? b.y0 : 0 }, { x: 0, y: 0 });
      it.data.fileId = f.id;
      d.items.push(it);
      await saveBoard(db, uid, r.id, { data: d });
      return { board: r.id, id: it.id, x: it.x, y: it.y, w: it.w, h: it.h, kind: img.mime, size: img.size };
    } },
  { name: 'video_help', description: 'The full guide to FlowMap videos: every action with its options and how long it takes, the camera, timelines with exact seconds, audio, styles and how to lay a board out for a video. Read it before planning a video.',
    input_schema: { type: 'object', properties: {} },
    run: async () => ({ guide: VIDEO_HELP }) },
  { name: 'get_videos', description: `List the takes waiting to be recorded on a board (kept ${TAKE_HOURS} hours), or read one take's full script (pass video).`,
    input_schema: { type: 'object', properties: { board: { type: 'string', description: 'Board id or name' }, video: { type: 'string', description: 'Video id or title' } }, required: ['board'] },
    run: async (ctx, a) => {
      const { db, uid } = ctx;
      const r = await findBoard(db, uid, a.board);
      if (!a.video) return { board: r.id, name: r.name, videos: (await listTakes(db, uid, r.id)).map(summary) };
      const v = await findTake(db, uid, r.id, a.video);
      return { board: r.id, video: v, record: recordOf(ctx, r.id, v.id) };
    } },
  { name: 'edit_video', description: 'Change a take: its look (title, style, format, voice, captions, hand) and/or its scenes (pass scenes to replace them all, or scene with an index to replace one).',
    input_schema: { type: 'object', properties: { board: { type: 'string' }, video: { type: 'string', description: 'Video id' }, ...LOOK_PROPS,
      timeline: { type: 'array', items: EVENT_SCHEMA, description: 'Replace the whole timeline' }, duration: { type: 'number' }, ...AUDIO_PROPS,
      remove_audio: { type: 'boolean' }, audio_offset: { type: 'number', description: 'Seconds to shift the audio against the actions (+ starts the audio later in the file)' },
      scenes: { type: 'array', items: SCENE_SCHEMA }, scene: { ...SCENE_SCHEMA, properties: { ...SCENE_SCHEMA.properties, index: { type: 'number', description: '0-based scene to replace; equal to the scene count adds one at the end' } } } }, required: ['board', 'video'] },
    run: async (ctx, a) => {
      const { db, uid } = ctx;
      const r = await findBoard(db, uid, a.board);
      const d = parse(r.data);
      const cur = await findTake(db, uid, r.id, a.video);
      const scenes = Array.isArray(a.scenes) ? a.scenes : cur.scenes.slice();
      if (a.scene && Number.isInteger(a.scene.index)) {
        const k = Math.max(0, Math.min(scenes.length, a.scene.index));
        const { index, ...sc } = a.scene;
        scenes[k] = sc;
      }
      const v = sanitizeVideo({ ...cur, ...pickLook(a, cur), scenes, id: cur.id, updatedAt: new Date().toISOString(),
        ...(Array.isArray(a.timeline) ? { timeline: a.timeline } : {}), ...(Number.isFinite(a.duration) ? { duration: a.duration } : {}),
        ...(a.remove_audio ? { audio: null } : cur.audio && Number.isFinite(a.audio_offset) ? { audio: { ...cur.audio, offset: a.audio_offset } } : {}) });
      const audio = await storeAudio(db, uid, r.id, a);
      if (audio) v.audio = audio;
      const unknown = resolveTargets(v, {}, new Set(d.items.map((x) => x.id)));
      await saveTake(db, uid, r.id, v);
      const warnings = [...(unknown.length ? [`Not on the board (skipped): ${unknown.slice(0, 20).join(', ')}`] : []), ...cameraChecks(v, d)];
      return { board: r.id, video: summary(v), record: recordOf(ctx, r.id, v.id), ...(warnings.length ? { warnings } : {}) };
    } },
  { name: 'record_link', description: 'Get a fresh studio link to RECORD a video into an MP4 (FlowMap is the stage; you finish the edit in Remotion, HyperFrames or any editor). Returns record_url (opens only this video, no login, expires in 6 hours), the recorder script and the exact command. The recorder captures frame by frame, so motion is smooth and every action lands on its second; it also writes a cues file with the second of every action.',
    input_schema: { type: 'object', properties: { board: { type: 'string', description: 'Board id or name' }, video: { type: 'string', description: 'Take id or title (default: the newest take)' } }, required: ['board'] },
    run: async (ctx, a) => {
      const r = await findBoard(ctx.db, ctx.uid, a.board);
      const v = await findTake(ctx.db, ctx.uid, r.id, a.video, { newest: true });
      await saveTake(ctx.db, ctx.uid, r.id, v); // a day longer
      const rec = recordOf(ctx, r.id, v.id);
      if (!rec) throw new HttpError(400, 'Recording links are only for agents connected over MCP');
      return { board: r.id, video: summary(v), ...rec };
    } },
  { name: 'delete_video', description: 'Throw away a take (the board and its items stay). Takes also disappear by themselves after a day.',
    input_schema: { type: 'object', properties: { board: { type: 'string' }, video: { type: 'string' } }, required: ['board', 'video'] },
    run: async ({ db, uid }, a) => {
      const r = await findBoard(db, uid, a.board);
      const v = await findTake(db, uid, r.id, a.video);
      await db.run('DELETE FROM video_takes WHERE id = ? AND user_id = ?', v.id, uid);
      return { board: r.id, deleted: v.id, left: (await listTakes(db, uid, r.id)).length };
    } },
];
// a camera that shows too much at once spoils the next reveal and makes the words tiny
function cameraChecks(v, d) {
  const byId = new Map((d.items || []).map((i) => [i.id, i]));
  const wideMax = v.format === '9:16' ? 1500 : v.format === '1:1' ? 2000 : 2800;
  const cams = v.timeline ? v.timeline.filter((e) => e.do === 'camera').map((e) => ({ t: e.t, all: e.all, targets: e.targets || [], zoom: e.zoom || 1 }))
    : v.scenes.map((s, i) => ({ scene: i + 1, all: s.camera?.all, targets: s.camera?.target || [], zoom: s.camera?.zoom || 1 }));
  const out = [];
  for (const c of cams) {
    const at = c.t !== undefined ? `at ${c.t}s` : `in scene ${c.scene}`;
    if (c.all) { out.push(`The camera ${at} shows the whole board at once: it gives away what comes next and makes the words tiny. Frame just the items you are talking about.`); continue; }
    const its = c.targets.map((id) => byId.get(id)).filter(Boolean);
    if (!its.length) continue;
    const w = Math.max(...its.map((i) => i.x + i.w)) - Math.min(...its.map((i) => i.x)), h = Math.max(...its.map((i) => i.y + i.h)) - Math.min(...its.map((i) => i.y));
    const span = Math.max(w, h * (v.format === '9:16' ? 9 / 16 : v.format === '1:1' ? 1 : 16 / 9)) / c.zoom;
    if (span > wideMax) out.push(`The camera ${at} frames an area about ${Math.round(span)} wide, which is far out for a ${v.format} video: the words will be small. Frame fewer items, or move from one to the next.`);
  }
  return out.slice(0, 6);
}

// the look fields an agent passed, merged over the current ones
function pickLook(a, cur = {}) {
  const o = {};
  for (const k of ['title', 'style', 'format', 'captions']) if (a[k] !== undefined) o[k] = a[k];
  for (const k of ['voice', 'hand', 'background']) if (a[k] && typeof a[k] === 'object') o[k] = { ...(cur[k] || {}), ...a[k] };
  return o;
}

// everything an agent needs to plan a video to the second
export const VIDEO_HELP = `FLOWMAP VIDEO GUIDE

HOW IT WORKS
FlowMap is the stage, like a screen with a hand on it, not a place to keep or watch videos. You lay the visuals out on a board and write what happens when (make_video): that is a take, kept only a day, until you record it. Then RECORD it: record_link gives a studio link and a recorder script; run it and you get an MP4 (smooth, frame by frame, every action exactly on its second) plus a cues file with the second of every action. Finish the video in your own editor (Remotion, HyperFrames, ffmpeg): add the voice, music, cuts, captions if any. FlowMap does not need to be smart about engagement: you plan the beats, FlowMap acts them out.

TWO WAYS TO WRITE A VIDEO
1. timeline (best when you have audio or a precise plan): a list of events, each with t = the exact second it starts. FlowMap plays your audio_url (or the owner's recording) and fires each event on time. No voice and no captions are added. You decide everything.
2. scenes (quick): each scene has say (FlowMap reads it with the device voice), camera, show, steps. Timing follows the voice.

THE CANVAS
The board is an endless canvas. The video frame (9:16, 16:9 or 1:1) is a camera looking at part of it. Lay things out anywhere: in a row to reveal left to right, in a column to scroll down, spread out to zoom out and show the big picture, or small and hidden in a corner to zoom into later. The camera can go any direction and zoom in or out at any time.

CAMERA (timeline: {t, do:"camera", target:[ids] or "all", zoom, move, ms})
- target: the items to frame (the camera fits them in the frame). "all" = the whole board.
- zoom: 1 = fit; 1.5 = closer; 0.5 = further out (shows what is around, good for reveals).
- move: glide (smooth, default 1.0 s), cut (instant), scroll (the hand drags the screen there, 0.65-1.3 s, best for yapper), drift (slow documentary push-in).
- ms: exact duration of the move.

HAND ACTIONS (timeline: {t, do, target, ...}; default durations in brackets; ms overrides)
- point (moves there ~0.4-1.1 s by distance, then a 0.5 s gesture, and stays there)
- tap (moves there, then a 0.3 s press, and stays)
  gesture (point/tap): wiggle = quick left-right like shaking a mouse cursor at it (point default), bob = pops up and down, press = pushes in (tap default), nudge = pokes forward and back twice, pulse = grows and shrinks at the tip, knock = tap-tap-tap on the board, still, ripple (a ring; looks artificial, use rarely). The hand turns from the wrist, so the finger tip moves and the arm stays; the stick pivots at its holder, so only the tip moves.
  anchor: where on the target the finger lands: center, top, bottom, left, right, above, below, top-left, top-right, bottom-left, bottom-right, or [fx, fy] fractions of the box. Default: the middle of a picture; just under the words of text and wide wordmark logos, in the space below the words on a button or card; the stick points at words from the side. No letter is covered. Rotated items are followed. After circle or box, the finger comes back to point at the thing.
  after: stay (default: the finger stays on it while you talk), back (drops back a little), off (leaves the screen).
- circle (marker circle around it ~0.8-1.8 s), underline (~0.6-1 s), box (~1.2 s), check (green tick 0.5 s), cross (~1 s)
- arrow (from target to "to", ~1.2 s plus head)
- draw (points, fractions 0-1 of the target box, or board coordinates without a target)
- write (handwrites text under the target, ~0.09 s per letter + 0.6 s)
- drag (grabs the target and moves it to "to": an item or {x,y}, ~1.4 s)
- scroll (drags the screen to the target)
- shake (emphasis shake ~1.2 s), wave (~1.7 s)
- highlight (target glows 1.5 s), zoom (camera to target, zoom factor)
- show / hide / reveal (items pop in or vanish; items that show later start hidden), clear (wipe the ink), pause, hand-off, hand-on
POINTERS (hand.kind, or switch at any second with {t, do:"pointer", kind})
- hand: a real-looking 3D hand (default). It uses a pencil while drawing or writing and a fist while dragging.
- stick: a white cartoon glove on a chrome telescopic pointer stick, held from outside the screen (bottom corner of hand.side), like a presenter's pointer. Good for calm explainers, a playful change of pace, or pointing at small things far apart.
- cursor: a mouse arrow, for screen-recording or software tutorials. pen, custom (the owner's own pointer picture), none.
Mix them when it helps: for example the 3D hand for the hook, then the stick for a list. Start an action a little before the word it matches (about 0.3 s), because the hand has to travel. Do not start two hand actions at the same time.

PICTURES (prefer real assets every time)
Image items with an https url (png, jpg, gif, webp, svg) are copied onto the board with their real shape. A website link gives its preview picture. add_image adds one picture to any board.
- Real logos and brand icons, with the brand name when it helps: cdn.simpleicons.org/<brand> (one colour), api.iconify.design/logos/<name>.svg (full colour), or the brand's own logo file / website.
- Real PNGs with a clear background (money notes, products, people, objects) instead of emojis.
- Real GIFs: a direct .gif media link (for example from GIPHY or Tenor media servers), up to 1.5 MB. They keep moving in the recording.
- Real screenshots and photos.
- Keep pictures clean and real: style {finish:"none", shadow:"flat"} and no stroke is the default and right for most things. Never add a stroke or shadow to logos and wordmarks, screenshots or documents: it makes them look fake. Banknotes in a small fanned pile may have a soft float shadow (it makes the pile look physical).
- A sticker stroke (strokeW 6-10, strokeC "#ffffff" on dark or "#1c1916" on light; it follows the picture's own outline) or a soft shadow ("raised") is a rare extra, only for a cut-out object that gets lost on the background. At most one or two in a whole video, never on everything.

AUDIO
audio_url (mp3/m4a/wav/ogg, up to 2.2 MB, about 2 minutes) plays with the video in FlowMap, and the recorder puts it into the MP4 (or add your audio later in your editor; the actions keep their seconds either way). When the owner gives you their own voice recording, pass it as audio_url (or audio_base64). When writing a timeline for an audio, give each action the second where the matching words are spoken.

STYLES
yapper: a TikTok talker pointing at a phone screen. 9:16, no captions, big finger, scroll and zoom between ideas. explainer: 16:9, points, circles, arrows. documentary: drift, titles, no hand. tutorial: numbered steps, taps and ticks. reel: 9:16 with word-by-word captions.
board: the board's own look, shown as it is (16:9 by default, any format works): tactile cards and notes with their finishes and shadows, stickers, pill buttons, real logos, pictures and screenshots (few or no connection lines). No entrance or loop animations: everything is already there, the camera travels and the hand points. Place items FREELY on the canvas like a real board, not grouped into frames, pages or sections; few words (a title or 2-4 words per card), more pictures and logos than words. Nothing pops or lifts when pointed at; only the hand moves.

BACKGROUND (ask first)
Before make_video, ask the owner which background they want, unless they already said: floor (dots, grid, plain), theme (light = warm paper look, dark = charcoal), and optionally a warm colour (paper, sand, clay, blush, sage, cream, charcoal, espresso, olive, or a hex). Tell them what the board uses now (get_board shows its floor). Pass it as background: {floor, theme, color}. Never blue or purple.

USE THE BOARD'S OWN FEATURES
A video is the board acted out, so build it with everything a board has: frames (as screens or slides), cards with a title and text, sticky notes, stickers and emoji, shapes (pill buttons, ellipses, stars, speech bubbles, arrows, diamonds), checklists (tick them with check), progress bars and stat tiles (numbers that matter), tables, a connection line only when it really explains something (use them rarely), paper clips, pins and tape on pictures, link cards with previews, and hide items (a cover you reveal). Mix them with real pictures. Then point, circle, drag and reveal them.

THE OWNER'S TASTE (learned from how the owner rearranged a board reel; follow it)
- Lay the story out like a sentence that reads LEFT TO RIGHT in one row: logo, its name, "+", logo, its name, "=", result. Then keep going to the right for the next part; do not drop the next part underneath where it peeks into the shots above.
- Logo on top, a short name card under it (the name only, in capitals, e.g. "CLAUDE AI", "DOMO SAUTI"); no extra description words on the card. Logos sit on the board as they are (no tile behind them).
- Money looks physical: a small pile of 2-3 banknotes slightly fanned, with a soft float shadow.
- Steps the owner explains in order get one card each in a row with an arrow between them; show each step on its own and let the camera follow the arrow to the next.
- A list of options (things you can make) is a short column of coloured pills; point at them one by one from the side so no word is covered.
- Only what the voice talks about is on screen; leftovers that the script does not mention are not used in the shots.
- Each shot must hold only its own part: keep about 400 sideways and 900 up or down between parts.

CAMERA DISTANCE
Keep the camera close. Frame one idea at a time and travel to the next (scroll, glide, pan sideways). Never zoom out so far that the whole layout shows at once: it gives away what comes next and the words get tiny. To reveal, zoom out only a little, just enough to bring the one hidden thing next to it into view, then move in again. make_video warns when a camera frames too much.

LOOKING GOOD
One idea per screen. A big picture or logo plus 2-5 huge words (size 70-140, bold, display or round font). No sentences on screen, people do not pause to read. Warm colours. Leave space around each idea so the camera can frame it alone.`;
