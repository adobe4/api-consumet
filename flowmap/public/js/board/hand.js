// The on-screen hand for videos. The hands are Microsoft's Fluent Emoji 3D art (MIT licence, see
// /hands/LICENSE-fluent-emoji.txt), in five skin tones: a pointing hand, a fist for grabbing and dragging, and a
// hand holding a pencil for drawing and writing. A mouse cursor, or the owner's own pointer picture, also work.
// Everything sits in a 256×256 box; tip is where the hand "touches" (finger tip, pencil point, cursor point).
export const HAND_BOX = 256;
export const HAND_TIPS = { point: [100, 20], grab: [128, 127], pen: [39, 237], cursor: [40, 30], custom: [128, 128] };
const SKIN_FILES = ['light', 'medium', 'tan', 'brown', 'dark'];

export const handSrc = (pose, skin) => `/hands/${pose}-${SKIN_FILES.includes(skin) ? skin : 'brown'}.png`;
// load the pictures before the video starts, so the first move is not a blank hand
export function preloadHands(skin) { return Promise.all(['point', 'grab', 'pen'].map((p) => { const i = new Image(); i.src = handSrc(p, skin); return i.decode().catch(() => {}); })); }

const esc = (s) => String(s).replace(/[<>&"]/g, '');
const cursor = '<path d="M40 30 L40 196 L80 158 L108 226 L138 213 L110 148 L166 148 Z" fill="#fff" stroke="#1d1c1a" stroke-width="10" stroke-linejoin="round"/>';

// the SVG markup for a pose, inside a 256×256 viewBox
export function handArt(kind, skin = 'brown', custom = null) {
  if (kind === 'custom' && custom?.img) return `<image href="${esc(custom.img)}" x="0" y="0" width="256" height="256" preserveAspectRatio="xMidYMid meet"/>`;
  if (kind === 'custom' && custom?.emoji) return `<text x="128" y="200" font-size="210" text-anchor="middle">${esc(custom.emoji)}</text>`;
  if (kind === 'cursor') return cursor;
  const pose = kind === 'grab' || kind === 'pen' ? kind : 'point';
  return `<image href="${handSrc(pose, skin)}" x="0" y="0" width="256" height="256"/>`;
}
