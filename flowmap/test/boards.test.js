import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateBoard, sanitizeBoard } from '../shared/board.js';

const PORT = 19000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmap-boards-'));
let proc, A, B;

const call = async (method, url, body, token) => {
  const r = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};

before(async () => {
  proc = spawn('node', ['--disable-warning=ExperimentalWarning', 'server/index.js'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, TURSO_DATABASE_URL: '' }, stdio: 'pipe' });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(BASE + '/api/health')).ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  A = (await call('POST', '/api/auth/register', { email: 'owner@example.com', password: 'supersecret1', template: 'blank' })).body.token;
  B = (await call('POST', '/api/auth/register', { email: 'other@example.com', password: 'supersecret2', template: 'blank' })).body.token;
});
after(() => { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); });

test('generator lays out slides, workflows and mind maps', () => {
  const s = generateBoard({ layout: 'slides', slides: [{ title: 'Hook', points: ['Why: people lose money', 'What: a plan'], emoji: '🔥', note: 'say hi' }, { title: 'Steps', points: ['a', 'b', 'c', 'd'] }] });
  assert.equal(s.order.length, 2);
  assert.equal(s.items.filter((i) => i.type === 'frame').length, 2);
  assert.ok(s.items.some((i) => i.type === 'sticker'));
  assert.equal(s.links.length, 1);
  const w = generateBoard({ layout: 'workflow', nodes: [{ id: 'a', title: 'Idea' }, { id: 'b', title: 'Script' }, { id: 'c', title: 'Post' }], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }] });
  const xs = ['Idea', 'Script', 'Post'].map((t) => w.items.find((i) => i.title === t).x);
  assert.ok(xs[0] < xs[1] && xs[1] < xs[2], 'left to right even with a loop');
  const m = generateBoard({ layout: 'mindmap', center: 'Brand', branches: [{ title: 'YouTube', children: ['a', 'b'] }] });
  assert.equal(m.items.length, 4);
  // generated boards pass validation unchanged
  assert.equal(sanitizeBoard({ ...s, v: 1 }).items.length, s.items.length);
});

test('validation drops junk and refuses oversized boards', () => {
  const b = sanitizeBoard({ items: [{ id: 'ok1', type: 'note', x: 5, y: 'bad' }, { id: 'bad id!', type: 'note' }, { id: 'x', type: 'virus' }], links: [{ id: 'l1', from: { item: 'ok1' }, to: { x: 1, y: 2 }, style: { kind: 'laser', end: 'dot' } }] });
  assert.equal(b.items.length, 1);
  assert.equal(b.items[0].y, 0);
  assert.equal(b.links[0].style.kind, 'line');
  assert.equal(b.links[0].style.end, 'dot');
  assert.throws(() => sanitizeBoard({ items: [{ id: 'big', type: 'note', text: 'x', data: { blob: 'y'.repeat(300000) } }] }));
});

test('boards: create, save with versions, list, isolate, duplicate, delete', async () => {
  const c = await call('POST', '/api/boards', { name: 'Course plan', icon: '🎓', spec: { layout: 'kanban', columns: [{ title: 'To do', cards: ['Record intro'] }] } }, A);
  assert.equal(c.status, 200);
  assert.ok(c.body.data.items.length >= 2);
  const id = c.body.id;
  const s1 = await call('PUT', `/api/boards/${id}`, { data: { ...c.body.data, items: [...c.body.data.items, { id: 'n1', type: 'prompt', x: 0, y: 0, w: 300, h: 200, text: 'Write a hook for...' }] }, version: c.body.version }, A);
  assert.equal(s1.status, 200);
  assert.equal(s1.body.version, c.body.version + 1);
  // saving from a stale copy is refused and hands back the latest version
  const stale = await call('PUT', `/api/boards/${id}`, { data: c.body.data, version: c.body.version }, A);
  assert.equal(stale.status, 409);
  assert.equal(stale.body.latest.version, s1.body.version);
  assert.equal((await call('GET', `/api/boards/${id}`, null, B)).status, 404);
  const list = (await call('GET', '/api/boards', null, A)).body;
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'Course plan');
  const f = await call('POST', `/api/boards/${id}/files`, { name: 'notes.txt', mime: 'text/plain', data: Buffer.from('hello').toString('base64') }, A);
  assert.equal(f.status, 200);
  assert.equal((await call('POST', `/api/boards/${id}/files`, { name: 'x.exe', mime: 'application/x-msdownload', data: 'AAAA' }, A)).status, 400);
  assert.equal(Buffer.from((await call('GET', `/api/board-files/${f.body.id}`, null, A)).body.data, 'base64').toString(), 'hello');
  assert.equal((await call('GET', `/api/board-files/${f.body.id}`, null, B)).status, 404);
  const d = await call('POST', `/api/boards/${id}/duplicate`, null, A);
  assert.equal(d.status, 200);
  assert.equal(d.body.data.items.length, s1.body.items);
  assert.equal((await call('DELETE', `/api/boards/${d.body.id}`, null, A)).status, 200);
  assert.equal((await call('GET', '/api/boards', null, A)).body.length, 1);
});

test('agents build boards over MCP', async () => {
  const key = (await call('POST', '/api/agent-keys', { name: 'bot' }, A)).body.key;
  const mcp = async (name, args) => (await fetch(`${BASE}/api/mcp/${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json();
  const tools = await (await fetch(`${BASE}/api/mcp/${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })).json();
  assert.ok(tools.result.tools.some((t) => t.name === 'create_board'));
  const made = JSON.parse((await mcp('create_board', { name: 'How to grow on TikTok', icon: '🎬', spec: { layout: 'slides', slides: [{ title: 'Intro', points: ['One', 'Two'] }] } })).result.content[0].text);
  assert.equal(made.created.slides, 1);
  const more = JSON.parse((await mcp('add_to_board', { board: 'grow on tiktok', items: [{ type: 'sticker', emoji: '🚀', ref: 'r' }, { type: 'card', title: 'Next', ref: 'n' }], connections: [{ from: 'r', to: 'n', kind: 'tunnel', flow: true }] })).result.content[0].text);
  assert.equal(more.added, 2);
  const got = JSON.parse((await mcp('get_board', { board: made.created.id })).result.content[0].text);
  assert.ok(got.connections.length >= 1);
  assert.ok(got.items.some((i) => i.type === 'sticker'));
});

test('sharing: public, password, seat limits, revoking and resetting', async () => {
  const id = (await call('GET', '/api/boards', null, A)).body.find((b) => b.name === 'Course plan').id;
  assert.equal((await call('PUT', `/api/boards/${id}/share`, { mode: 'password' }, A)).status, 400, 'password mode needs a password');
  const sh = (await call('PUT', `/api/boards/${id}/share`, { mode: 'password', password: 'open-sesame', seats: 2 }, A)).body;
  assert.ok(sh.token);
  assert.equal((await call('PUT', `/api/boards/${id}/share`, { mode: 'public' }, B)).status, 404);
  const meta = (await call('GET', `/api/share/${sh.token}`)).body;
  assert.equal(meta.needsPassword, true);
  assert.equal(meta.name, 'Course plan');
  assert.equal((await call('POST', `/api/share/${sh.token}/open`, { password: 'wrong' })).status, 403);
  const v1 = (await call('POST', `/api/share/${sh.token}/open`, { password: 'open-sesame', label: 'Student 1' })).body;
  assert.ok(v1.viewer);
  assert.ok(v1.board.data.items.length);
  // the same browser comes back without the password and without taking another place
  assert.equal((await call('POST', `/api/share/${sh.token}/open`, { viewer: v1.viewer })).status, 200);
  const v2 = await call('POST', `/api/share/${sh.token}/open`, { password: 'open-sesame' });
  assert.equal(v2.status, 200);
  const v3 = await call('POST', `/api/share/${sh.token}/open`, { password: 'open-sesame' });
  assert.equal(v3.status, 403, 'third person refused when limited to two');
  assert.equal((await call('GET', `/api/share/${sh.token}`)).body.full, true);
  // files come through the link only for admitted viewers
  const fid = (await call('POST', `/api/boards/${id}/files`, { name: 'a.txt', mime: 'text/plain', data: 'aGk=' }, A)).body.id;
  assert.equal((await call('GET', `/api/share/${sh.token}/files/${fid}?viewer=${v1.viewer}`)).status, 200);
  assert.equal((await call('GET', `/api/share/${sh.token}/files/${fid}?viewer=nope`)).status, 403);
  // freeing a place lets a new person in
  const info = (await call('GET', `/api/boards/${id}/share`, null, A)).body;
  assert.equal(info.viewers.length, 2);
  assert.equal(info.viewers[0].label, 'Student 1');
  await call('DELETE', `/api/boards/${id}/share/viewers/${info.viewers[1].id}`, null, A);
  assert.equal((await call('POST', `/api/share/${sh.token}/open`, { password: 'open-sesame' })).status, 200);
  // a new link kills the old one
  const reset = (await call('POST', `/api/boards/${id}/share/reset`, null, A)).body;
  assert.notEqual(reset.token, sh.token);
  assert.equal((await call('GET', `/api/share/${sh.token}`)).status, 404);
  await call('PUT', `/api/boards/${id}/share`, { mode: 'off' }, A);
  assert.equal((await call('GET', `/api/share/${reset.token}`)).status, 404);
});

test('connection styles are saved on project pipes', async () => {
  const p1 = (await call('POST', '/api/projects', { name: 'One', createdOn: '2026-09-01' }, A)).body;
  const p2 = (await call('POST', '/api/projects', { name: 'Two', createdOn: '2026-09-01' }, A)).body;
  const l = (await call('POST', '/api/links', { from: p1.id, to: p2.id, resource: 'attention', look: { kind: 'line', end: 'arrow', dash: 'dashed' } }, A)).body;
  assert.deepEqual(l.look, { kind: 'line', end: 'arrow', dash: 'dashed' });
  const w = (await call('GET', '/api/world', null, A)).body;
  assert.equal(w.links.find((x) => x.id === l.id).look.dash, 'dashed');
});

test('New Beginning template: real projects, pipes, tasks, goals and its board, once', async () => {
  const r = await call('POST', '/api/world/reset', { template: 'newstart' }, B);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.projects.map((p) => p.name).sort(), ['AI Mikeka', 'Blonxin', 'Domo Sauti AI', 'Kuni Box', 'Vinei TV']);
  assert.equal(r.body.links.length, 3);
  assert.equal(r.body.tasks.filter((t) => t.status === 'todo').length, 6);
  assert.equal(r.body.projects.find((p) => p.name === 'AI Mikeka').cfg.price, 15000);
  assert.ok(r.body.projects.every((p) => p.cfg.goal));
  const list = async () => (await call('GET', '/api/boards', null, B)).body.boards || (await call('GET', '/api/boards', null, B)).body;
  let nb = (await list()).filter((b) => b.name === 'New Beginning');
  assert.equal(nb.length, 1);
  assert.equal(nb[0].slides, 9);
  await call('POST', '/api/world/reset', { template: 'newstart' }, B);
  nb = (await list()).filter((b) => b.name === 'New Beginning');
  assert.equal(nb.length, 1, 'loading it again adds no copy');
});

test('AI tools see and change every style: items, clips, restyle, connections, floor', async () => {
  const key = (await call('POST', '/api/agent-keys', { name: 'Designer' }, A)).body.key;
  const tool = async (name, args) => {
    const r = await fetch(`${BASE}/api/mcp/${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const j = await r.json();
    assert.ok(!j.result.isError, j.result.content[0].text);
    return JSON.parse(j.result.content[0].text);
  };
  const made = await tool('create_board', { name: 'Styled', floor: 'grid', spec: { layout: 'notes', notes: ['One', 'Two'] } });
  const add = await tool('add_to_board', { board: made.created.id, at: { x: 0, y: 600 }, items: [
    { type: 'shape', ref: 'btn', shape: 'pill', text: 'ChatGPT - Script', color: '#e8b86b', w: 286, h: 55, style: { finish: 'soft', shadow: 'raised', font: 'l', bold: true } },
    { type: 'clip', ref: 'clip', clip: 'binder', metal: 'gold', x: 100, y: -30, rot: -6 },
    { type: 'checklist', ref: 'ck', items: ['[x] Script', 'Voice'], x: 400 },
  ], connections: [{ from: 'btn', to: 'ck', kind: 'tunnel', flow: true, color: '#ff8a5c' }] });
  assert.equal(add.added, 3);
  assert.equal(add.connections, 1);
  let b = await tool('get_board', { board: 'Styled' });
  assert.equal(b.floor, 'grid');
  const pill = b.items.find((i) => i.text === 'ChatGPT - Script');
  assert.equal(pill.data.shape, 'pill'); assert.equal(pill.style.weight, 800); assert.equal(pill.style.font, 'l');
  const clip = b.items.find((i) => i.type === 'clip' && i.data.kind === 'binder');
  assert.deepEqual([clip.data.kind, clip.data.metal, clip.rot, clip.w], ['binder', 'gold', -6, 96]);
  assert.ok(clip.z > pill.z, 'new items stack on top');
  assert.deepEqual(b.items.find((i) => i.type === 'checklist').data.items.map((x) => x.done), [true, false]);
  assert.equal(b.connections[0].style.kind, 'tunnel');
  const notes = b.items.filter((i) => i.type === 'note').map((i) => i.id);
  const ed = await tool('edit_board_items', { board: b.id, floor: 'plain', name: 'Styled v2',
    changes: [{ id: pill.id, style: { finish: 'glass', radius: 30, textColor: '#1c1916', align: 'left' }, rot: 2, shape: 'round' }, { id: clip.id, clip: 'pin', metal: 'color', color: '#ff4d5e' }, { id: 'nope' }],
    restyle: [{ types: ['note'], style: { shadow: 'float', muted: true }, color: '#ffb020' }],
    connections: [{ id: b.connections[0].id, kind: 'drawn', dash: 'dashed', label: 'feeds' }] });
  assert.equal(ed.notFound[0], 'nope');
  b = await tool('get_board', { board: 'Styled v2' });
  assert.equal(b.floor, 'plain');
  const pill2 = b.items.find((i) => i.id === pill.id);
  assert.deepEqual([pill2.style.finish, pill2.style.radius, pill2.style.textColor, pill2.style.align, pill2.rot, pill2.data.shape], ['glass', 30, '#1c1916', 'left', 2, 'round']);
  const clip2 = b.items.find((i) => i.id === clip.id);
  assert.deepEqual([clip2.data.kind, clip2.data.metal, clip2.color, clip2.w], ['pin', 'color', '#ff4d5e', 54]);
  for (const id of notes) { const n = b.items.find((i) => i.id === id); assert.equal(n.style.shadow, 'float'); assert.equal(n.color, '#ffb020'); }
  assert.deepEqual([b.connections[0].style.kind, b.connections[0].style.dash, b.connections[0].label], ['drawn', 'dashed', 'feeds']);
  // bad values are ignored, not saved
  await tool('edit_board_items', { board: b.id, changes: [{ id: pill.id, color: 'javascript:alert(1)', style: { finish: 'laser', font: 'huge' } }] });
  b = await tool('get_board', { board: b.id });
  const pill3 = b.items.find((i) => i.id === pill.id);
  assert.deepEqual([pill3.color, pill3.style.finish, pill3.style.font], ['#e8b86b', 'glass', 'l']);
});

test('jump links: added by ref, read back, removed', async () => {
  const key = (await call('POST', '/api/agent-keys', { name: 'Jumper' }, A)).body.key;
  const tool = async (name, args) => {
    const r = await fetch(`${BASE}/api/mcp/${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    return JSON.parse((await r.json()).result.content[0].text);
  };
  const made = await tool('create_board', { name: 'Menu', spec: { layout: 'notes', notes: ['Start'] } });
  await tool('add_to_board', { board: made.created.id, at: { x: 0, y: 0 }, items: [
    { type: 'shape', shape: 'pill', ref: 'go', text: 'See details', jump: 'far', jumpLabel: 'Details' },
    { type: 'card', ref: 'far', title: 'Details', x: 6000, y: 0, jump: 'go' },
  ] });
  let b = await tool('get_board', { board: made.created.id });
  const go = b.items.find((i) => i.text === 'See details'), far = b.items.find((i) => i.title === 'Details');
  assert.equal(go.data.jump, far.id); assert.equal(go.data.jumpLabel, 'Details'); assert.equal(far.data.jump, go.id);
  await tool('edit_board_items', { board: b.id, changes: [{ id: go.id, jump: '' }] });
  b = await tool('get_board', { board: b.id });
  const go2 = b.items.find((i) => i.id === go.id);
  assert.equal(go2.data?.jump, undefined); assert.equal(go2.data?.jumpLabel, undefined);
});

test('assets: save a design, list it, use it, delete it; only your own', async () => {
  const items = [{ id: 'a1', type: 'card', x: 10, y: 10, w: 200, h: 100, title: 'Hero', style: { strokeW: 3, strokeC: '#1c1916' } }, { id: 'a2', type: 'arrow', x: 240, y: 20, w: 200, h: 80, color: '#ff8a5c', data: { body: 20, head: 'wide', pts: [[10, 40], [100, 10], [190, 40]], w0: 200, h0: 80 } }];
  const made = await call('POST', '/api/assets', { name: 'My hero', thumb: 'data:image/jpeg;base64,/9j/', data: { items, links: [{ id: 'l1', from: { item: 'a1' }, to: { item: 'a2' } }] } }, A);
  assert.equal(made.status, 200);
  const list = await call('GET', '/api/assets', null, A);
  assert.equal(list.body[0].name, 'My hero'); assert.equal(list.body[0].data, undefined, 'the list is light');
  const one = await call('GET', `/api/assets/${made.body.id}`, null, A);
  assert.equal(one.body.data.items.length, 2); assert.equal(one.body.data.items[1].data.head, 'wide'); assert.equal(one.body.data.links.length, 1);
  assert.equal((await call('GET', `/api/assets/${made.body.id}`, null, B)).status, 404, 'not visible to others');
  assert.equal((await call('POST', '/api/assets', { name: 'empty', data: { items: [] } }, A)).status, 400);
  await call('DELETE', `/api/assets/${made.body.id}`, null, A);
  assert.equal((await call('GET', '/api/assets', null, A)).body.length, 0);
});

test('AI tools build trackers and business items with their settings', async () => {
  const key = (await call('POST', '/api/agent-keys', { name: 'Tracker' }, A)).body.key;
  const tool = async (name, args) => {
    const r = await fetch(`${BASE}/api/mcp/${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const j = await r.json();
    assert.ok(!j.result.isError, j.result.content[0].text);
    return JSON.parse(j.result.content[0].text);
  };
  const made = await tool('create_board', { name: 'Challenge', items: [
    { ref: 'h', type: 'habit', title: 'Post a TikTok', every: 'day', length: 182, onMiss: 'restart', x: 0, y: 0 },
    { ref: 'p', type: 'progress', view: 'calendar', x: 400, y: 0 },
    { ref: 'c', type: 'checklist', every: 'week', items: ['Review'], x: 0, y: 300 },
    { ref: 't', type: 'table', template: 'expenses', x: 0, y: 600 },
    { ref: 'x', type: 'text', text: 'Big', style: { family: 'display' }, x: 0, y: -100 },
  ], connections: [{ from: 'h', to: 'p' }] });
  const b = await tool('get_board', { board: made.created.id });
  const by = (t) => b.items.find((i) => i.type === t);
  assert.equal(by('habit').data.every, 'day');
  assert.equal(by('habit').data.length, 182);
  assert.equal(by('habit').data.onMiss, 'restart');
  assert.match(by('habit').data.start, /^\d{4}-\d\d-\d\d$/);
  assert.equal(by('progress').data.view, 'calendar');
  assert.equal(by('checklist').data.every, 'week');
  assert.equal(by('table').title, 'Spending');
  assert.equal(by('text').style.family, 'display');
});

test('a deleted board waits in Recently deleted: undo, other people, share links and erasing', async () => {
  const b = (await call('POST', '/api/boards', { name: 'Oops board', data: { items: [{ id: 'n1', type: 'note', x: 0, y: 0, w: 200, h: 150, text: 'keep me' }] } }, A)).body;
  await call('PUT', `/api/boards/${b.id}/share`, { mode: 'public' }, A);
  const tok = (await call('GET', `/api/boards/${b.id}/share`, null, A)).body.token;
  assert.equal((await call('GET', `/api/share/${tok}`)).status, 200);

  assert.equal((await call('DELETE', `/api/boards/${b.id}`, null, A)).status, 200);
  assert.ok(!(await call('GET', '/api/boards', null, A)).body.some((x) => x.id === b.id), 'gone from the list');
  assert.equal((await call('GET', `/api/boards/${b.id}`, null, A)).status, 404);
  assert.equal((await call('GET', `/api/share/${tok}`)).status, 404, 'its link stops working');
  const trash = (await call('GET', '/api/boards-deleted', null, A)).body;
  const t = trash.find((x) => x.id === b.id);
  assert.ok(t && t.daysLeft === 30 && t.name === 'Oops board');
  assert.equal((await call('GET', '/api/boards-deleted', null, B)).body.length, 0, 'nobody else sees it');
  assert.equal((await call('POST', `/api/boards-deleted/${b.id}/restore`, null, B)).status, 404, 'nobody else can bring it back');

  assert.equal((await call('POST', `/api/boards-deleted/${b.id}/restore`, null, A)).status, 200);
  const back = (await call('GET', `/api/boards/${b.id}`, null, A)).body;
  assert.equal(back.data.items[0].text, 'keep me');
  assert.equal((await call('GET', `/api/share/${tok}`)).status, 200, 'the link works again');

  await call('DELETE', `/api/boards/${b.id}`, null, A);
  assert.equal((await call('DELETE', `/api/boards-deleted/${b.id}`, null, A)).status, 200);
  assert.ok(!(await call('GET', '/api/boards-deleted', null, A)).body.some((x) => x.id === b.id), 'erased for good');
  assert.equal((await call('POST', `/api/boards-deleted/${b.id}/restore`, null, A)).status, 404);
});

test('agents set up video takes over MCP (not kept on the board): items with refs, scenes, auto cut, edit, delete', async () => {
  const { key } = (await call('POST', '/api/agent-keys', { name: 'video bot' }, A)).body;
  const mcp = async (name, args) => {
    const r = await fetch(`${BASE}/api/mcp/${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const j = await r.json();
    return j.result?.isError ? { error: j.result.content[0].text } : JSON.parse(j.result.content[0].text);
  };
  const made = await mcp('make_video', { board: 'Reel lab', title: 'Grow fast', style: 'reel',
    items: [{ ref: 'hook', type: 'card', x: 0, y: 0, w: 400, h: 160, title: 'Hook' }, { ref: 'cta', type: 'card', x: 0, y: 220, w: 400, h: 160, title: 'Follow' }],
    scenes: [
      { say: 'Hook them fast.', camera: { target: 'hook' }, show: ['hook'], steps: [{ do: 'tap', target: 'hook' }, { do: 'circle', target: 'hook' }, { do: 'nonsense', target: 'hook' }] },
      { say: 'Then ask them to follow.', show: ['cta'], steps: [{ do: 'arrow', target: 'hook', to: 'cta' }, { do: 'write', target: 'cta', text: 'now!' }, { do: 'point', target: 'ghost' }] },
    ] });
  assert.equal(made.video.format, '9:16', 'reels default to vertical');
  assert.equal(made.video.scenes, 2);
  assert.equal(made.watch, undefined, 'no watch links: FlowMap is the stage, not a video library');
  assert.match(made.record.record_url, /studio\.html\?k=/);
  assert.ok(made.warnings?.[0].includes('ghost'), 'unknown targets are reported');
  const read = await mcp('get_videos', { board: made.board, video: made.video.id });
  const s0 = read.video.scenes[0];
  assert.equal(s0.steps.length, 2, 'unknown actions are dropped');
  assert.equal(s0.show[0], made.refs.hook, 'refs became real ids');
  assert.equal(read.video.scenes[1].steps[0].to, made.refs.cta);
  assert.equal(read.video.captions, 'words');
  // the take is not kept on the board: only its visuals are; and a board saved with videos drops them
  const b = (await call('GET', `/api/boards/${made.board}`, null, A)).body;
  assert.equal(b.data.videos, undefined);
  assert.ok(b.data.items.some((i) => i.id === made.refs.hook));
  const saved = await call('PUT', `/api/boards/${made.board}`, { data: { ...b.data, videos: [{ id: 'old1', title: 'Old', scenes: [] }] }, version: b.version }, A);
  assert.equal(saved.status, 200);
  assert.equal((await call('GET', `/api/boards/${made.board}`, null, A)).body.data.videos, undefined);
  const edited = await mcp('edit_video', { board: made.board, video: made.video.id, hand: { skin: 'dark' }, scene: { index: 2, say: 'Bye!', steps: [{ do: 'wave' }] } });
  assert.equal(edited.video.scenes, 3);
  const auto = await mcp('make_video', { board: made.board, auto: true, style: 'documentary' });
  assert.ok(auto.video.scenes >= 1);
  assert.equal((await mcp('get_videos', { board: made.board })).videos.length, 2);
  assert.equal((await mcp('delete_video', { board: made.board, video: auto.video.id })).left, 1);
  assert.ok((await mcp('make_video', { board: 'Empty one', scenes: [] })).error, 'nothing to make a video from');
});

test('timeline videos: exact seconds, camera moves and zoom, no voice or captions, audio kept on the board', async () => {
  const { key } = (await call('POST', '/api/agent-keys', { name: 'timeline bot' }, A)).body;
  const mcp = async (name, args) => {
    const r = await fetch(`${BASE}/api/mcp/${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const j = await r.json();
    return j.result?.isError ? { error: j.result.content[0].text } : JSON.parse(j.result.content[0].text);
  };
  const help = await mcp('video_help', {});
  assert.match(help.guide, /timeline/); assert.match(help.guide, /zoom/);
  const tinyMp3 = Buffer.from('ID3\u0003\u0000\u0000\u0000\u0000\u0000\u0000', 'latin1').toString('base64');
  const made = await mcp('make_video', { board: 'Timeline lab', title: 'Yap', style: 'yapper',
    items: [{ ref: 'a', type: 'text', x: 0, y: 0, w: 400, h: 120, text: 'CLAUDE' }, { ref: 'b', type: 'text', x: 600, y: 0, w: 400, h: 120, text: 'PESA' }],
    timeline: [{ t: 0, do: 'camera', target: 'a', move: 'cut' }, { t: 1.5, do: 'camera', target: ['a', 'b'], zoom: 0.6, move: 'scroll', ms: 900 }, { t: 2.6, do: 'tap', target: 'b' }, { t: 1, do: 'show', target: 'b' }],
    duration: 6, audio_base64: tinyMp3, audio_mime: 'audio/mpeg', audio_seconds: 6 });
  assert.equal(made.video.mode, 'timeline'); assert.equal(made.video.events, 4); assert.equal(made.video.seconds, 6); assert.ok(made.video.audio);
  const v = (await mcp('get_videos', { board: made.board, video: made.video.id })).video;
  assert.deepEqual(v.timeline.map((e) => e.t), [0, 1, 1.5, 2.6], 'sorted by time');
  assert.equal(v.timeline[2].zoom, 0.6); assert.equal(v.timeline[2].move, 'scroll'); assert.deepEqual(v.timeline[1].targets, [made.refs.b]);
  assert.equal(v.voice.on, false); assert.equal(v.captions, 'off');
  assert.ok(v.audio.fileId > 0);
  const f = await call('GET', `/api/board-files/${v.audio.fileId}`, null, A);
  assert.equal(f.body.mime, 'audio/mpeg');
  const shifted = await mcp('edit_video', { board: made.board, video: made.video.id, audio_offset: 0.4 });
  assert.equal((await mcp('get_videos', { board: made.board, video: made.video.id })).video.audio.offset, 0.4, shifted.video.id);
  const gone = await mcp('edit_video', { board: made.board, video: made.video.id, remove_audio: true });
  assert.equal(gone.video.audio, undefined);
});

test('studio links: a recorder opens one video without logging in, the link cannot log in, and it is checked', async () => {
  const { key } = (await call('POST', '/api/agent-keys', { name: 'studio bot' }, A)).body;
  const mcp = async (name, args) => {
    const r = await fetch(`${BASE}/api/mcp/${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const j = await r.json();
    return j.result?.isError ? { error: j.result.content[0].text } : JSON.parse(j.result.content[0].text);
  };
  const made = await mcp('make_video', { board: 'Studio lab', title: 'Rec', style: 'yapper',
    items: [{ ref: 'a', type: 'text', x: 0, y: 0, w: 400, h: 120, text: 'ONE' }, { ref: 'b', type: 'text', x: 4000, y: 0, w: 400, h: 120, text: 'TWO' }],
    timeline: [{ t: 0, do: 'camera', target: 'a' }, { t: 1, do: 'camera', target: ['a', 'b'] }, { t: 2, do: 'camera', target: 'all' }], duration: 4 });
  assert.match(made.record.record_url, /\/studio\.html\?k=/);
  assert.match(made.record.command, /record\.mjs/);
  assert.ok(made.warnings.some((w) => /whole board/.test(w)), 'warns when the camera shows everything');
  assert.ok(made.warnings.some((w) => /far out/.test(w)), 'warns when the camera frames too wide');
  const k = new URL(made.record.record_url).searchParams.get('k');
  const open = await call('GET', `/api/studio/${encodeURIComponent(k)}`);
  assert.equal(open.status, 200); assert.equal(open.body.video.id, made.video.id); assert.equal(open.body.board.id, made.board);
  // the studio key is not a login
  assert.equal((await call('GET', '/api/boards', null, k)).status, 401);
  // a changed key is refused
  const bad = k.slice(0, -3) + (k.endsWith('AAA') ? 'BBB' : 'AAA');
  assert.equal((await call('GET', `/api/studio/${encodeURIComponent(bad)}`)).status, 410);
  // record_link gives a fresh link for the newest video
  const again = await mcp('record_link', { board: made.board });
  assert.equal(again.video.id, made.video.id); assert.match(again.record_url, /studio\.html/);
  // deleting the video closes the link
  await mcp('delete_video', { board: made.board, video: made.video.id });
  assert.equal((await call('GET', `/api/studio/${encodeURIComponent(k)}`)).status, 404);
});

test('pointer options: gestures, anchors, after, and switching to the stick pointer are kept; bad values dropped', async () => {
  const { sanitizeVideo } = await import('../shared/video.js');
  const v = sanitizeVideo({ title: 'P', style: 'yapper', hand: { kind: 'stick' }, scenes: [], timeline: [
    { t: 0, do: 'point', target: 'a', gesture: 'wiggle', anchor: 'bottom', after: 'stay' },
    { t: 1, do: 'tap', target: 'a', gesture: 'bob', anchor: [0.2, 0.8] },
    { t: 2, do: 'pointer', kind: 'hand' },
    { t: 3, do: 'point', target: 'a', gesture: 'spin', anchor: 'middle-ish', after: 'later' },
  ] });
  assert.equal(v.hand.kind, 'stick');
  assert.deepEqual([v.timeline[0].gesture, v.timeline[0].anchor, v.timeline[0].after], ['wiggle', 'bottom', 'stay']);
  assert.deepEqual(v.timeline[1].anchor, [0.2, 0.8]);
  assert.equal(v.timeline[2].kind, 'hand');
  assert.equal(v.timeline[3].gesture, undefined); assert.equal(v.timeline[3].anchor, undefined); assert.equal(v.timeline[3].after, undefined);
});
