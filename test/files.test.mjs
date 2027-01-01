// Voice messages and shared files: who may send and fetch them, limits, and how they travel in chat.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, wsClient, wsPath } from './helpers.mjs';
import { FileStore } from '../server/files.js';

let t;
test.before(async () => { t = await boot(); });
test.after(async () => { await t.close(); });

async function meeting() {
  return (await t.api('POST', '/api/meetings', { title: 'Files', hostName: 'H' })).body;
}
async function join(m, name, extra = {}) {
  const r = await t.api('POST', `/api/meetings/${m.id}/join`, { name, ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}
async function send(m, who, bytes, headers = {}) {
  const res = await fetch(`${t.base}/api/meetings/${m.id}/files`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent('voice note.weba'), ...(who ? { authorization: `Bearer ${who.session}` } : {}), ...headers },
    body: bytes,
  });
  return { status: res.status, body: await res.json() };
}
const fetchFile = (m, id, who) => fetch(`${t.base}/api/meetings/${m.id}/files/${id}`, { headers: who ? { authorization: `Bearer ${who.session}` } : {} });

test('a person in the meeting can send a file and others there can fetch the same bytes as a download', async () => {
  const m = await meeting();
  const a = await join(m, 'Anu');
  const b = await join(m, 'Bhanu');
  const bytes = Buffer.from([1, 2, 3, 0, 255]);
  const up = await send(m, a, bytes, { 'x-file-name': encodeURIComponent('../../తెలుగు "x".weba') });
  assert.equal(up.status, 200);
  assert.equal(up.body.size, 5);
  assert.ok(!up.body.name.includes('/'), up.body.name);
  const got = await fetchFile(m, up.body.id, b);
  assert.equal(got.status, 200);
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), bytes);
  assert.equal(got.headers.get('content-type'), 'application/octet-stream');
  assert.match(got.headers.get('content-disposition'), /^attachment; filename\*=UTF-8''/);
  assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
});

test('no session, a session of another meeting, or a made up id gets nothing', async () => {
  const m = await meeting();
  const other = await meeting();
  const a = await join(m, 'Anu');
  const x = await join(other, 'Eve');
  const up = await send(m, a, Buffer.from('hi'));
  assert.equal((await send(m, null, Buffer.from('hi'))).status, 401);
  assert.equal((await send(m, x, Buffer.from('hi'))).status, 401);
  assert.equal((await fetchFile(m, up.body.id, null)).status, 401);
  assert.equal((await fetchFile(m, up.body.id, x)).status, 401);
  assert.equal((await fetchFile(other, up.body.id, x)).status, 404);
  assert.equal((await fetchFile(m, 'A'.repeat(24), a)).status, 404);
});

test('a private file is only for its sender and the one it was sent to', async () => {
  const m = await meeting();
  const a = await join(m, 'Anu');
  const b = await join(m, 'Bhanu');
  const c = await join(m, 'Chitra');
  const up = await send(m, a, Buffer.from('secret'), { 'x-file-to': b.identity });
  assert.equal((await fetchFile(m, up.body.id, b)).status, 200);
  assert.equal((await fetchFile(m, up.body.id, a)).status, 200);
  assert.equal((await fetchFile(m, up.body.id, c)).status, 404);
});

test('empty and oversized files are refused', async () => {
  const m = await meeting();
  const a = await join(m, 'Anu');
  assert.equal((await send(m, a, Buffer.alloc(0))).status, 400);
  assert.equal((await send(m, a, Buffer.alloc(5 * 1024 * 1024 + 1))).status, 413);
});

test('ending the meeting deletes its files', async () => {
  const m = await meeting();
  const a = await join(m, 'Anu');
  const up = await send(m, a, Buffer.from('bye'));
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/host/end`, {}, { 'x-host-key': m.hostKey })).status, 200);
  assert.notEqual((await fetchFile(m, up.body.id, a)).status, 200);
});

test('the store drops the oldest files of a busy meeting, never another meeting, and forgets old ones', () => {
  const s = new FileStore({ maxFile: 10, maxRoomBytes: 20, maxRoomFiles: 3, maxTotalBytes: 30, ttlMs: 1000 });
  const add = (room, n) => s.add(room, { name: 'f', from: 'a', data: Buffer.alloc(n) });
  const a1 = add('a', 10);
  const a2 = add('a', 10);
  const b1 = add('b', 10);
  const a3 = add('a', 10);
  assert.equal(s.get('a', a1.id), null);
  assert.ok(s.get('a', a2.id) && s.get('a', a3.id) && s.get('b', b1.id));
  assert.equal(add('c', 10), null, 'the whole server is full');
  assert.equal(add('a', 11), null, 'too big');
  s.sweep(Date.now() + 5000);
  assert.equal(s.total, 0);
  assert.equal(s.rooms.size, 0);
});

test('chat carries a file description and reactions carry only short effect ids', async () => {
  const m = await meeting();
  const a = await join(m, 'Anu');
  const b = await join(m, 'Bhanu');
  const ca = wsClient(t.base, wsPath(a));
  const cb = wsClient(t.base, wsPath(b));
  await ca.open;
  await cb.open;
  await cb.waitFor((x) => x.t === 'hello');
  await ca.waitFor((x) => x.t === 'hello');
  const file = { id: 'abcdefghijklmnopqrstuvwx', name: 'v.weba', size: 12, kind: 'voice', mime: 'audio/webm', dur: 3, fx: 'robot', extra: '<img>' };
  ca.send({ t: 'pub', topic: 'chat', d: { text: '', mid: 'm1', file } });
  const got = await cb.waitFor((x) => x.t === 'pub' && x.topic === 'chat');
  assert.deepEqual(got.d.file, { id: file.id, name: 'v.weba', size: 12, kind: 'voice', mime: 'audio/webm', dur: 3, fx: 'robot' });
  ca.send({ t: 'pub', topic: 'react', d: { emoji: '🎊', fx: 'confetti', st: '<script>alert(1)</script>' } });
  const r = await cb.waitFor((x) => x.t === 'pub' && x.topic === 'react');
  assert.deepEqual(r.d, { emoji: '🎊', fx: 'confetti' });
  ca.send({ t: 'state', k: 'look', v: 'warm' });
  await cb.waitFor((x) => x.t === 'state' || JSON.stringify(x).includes('warm'));
  ca.close();
  cb.close();
});
