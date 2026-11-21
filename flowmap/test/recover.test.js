import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 21000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowmap-recover-'));
const CODE = 'a-long-test-recovery-code-123';
let proc;
const call = async (method, url, body) => {
  const r = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
before(async () => {
  proc = spawn('node', ['--disable-warning=ExperimentalWarning', 'server/index.js'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, TURSO_DATABASE_URL: '', FLOWMAP_RECOVERY_CODE: CODE, FLOWMAP_RECOVERY_EMAIL: 'Owner@Example.com' }, stdio: 'pipe' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/api/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  await call('POST', '/api/auth/register', { email: 'owner@example.com', password: 'old-password-1', template: 'blank' });
  await call('POST', '/api/auth/register', { email: 'other@example.com', password: 'other-password-1', template: 'blank' });
});
after(() => { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); });

test('the owner can set a new password with the recovery code, and nobody else can', async () => {
  assert.deepEqual((await call('GET', '/api/auth/recovery')).body, { on: true });
  assert.equal((await call('POST', '/api/auth/recover', { email: 'owner@example.com', code: 'wrong-code-wrong-code', password: 'new-password-1' })).status, 403);
  assert.equal((await call('POST', '/api/auth/recover', { email: 'other@example.com', code: CODE, password: 'new-password-1' })).status, 403, 'only the owner account');
  assert.equal((await call('POST', '/api/auth/recover', { email: 'owner@example.com', code: CODE, password: 'short' })).status, 400);
  const r = await call('POST', '/api/auth/recover', { email: 'owner@example.com', code: CODE, password: 'new-password-1' });
  assert.equal(r.status, 200); assert.ok(r.body.token);
  assert.equal((await call('POST', '/api/auth/login', { email: 'owner@example.com', password: 'old-password-1' })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { email: 'owner@example.com', password: 'new-password-1' })).status, 200);
  assert.equal((await call('POST', '/api/auth/login', { email: 'other@example.com', password: 'other-password-1' })).status, 200, 'other accounts untouched');
});
