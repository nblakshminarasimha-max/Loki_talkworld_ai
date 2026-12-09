import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, wsClient, wsPath } from './helpers.mjs';
import { CLOSE } from '../server/hub.js';

let t;
test.before(async () => { t = await boot({ MESH_MAX: '3' }); });
test.after(async () => { await t.close(); });

async function meeting() {
  return (await t.api('POST', '/api/meetings', { title: 'WS', hostName: 'H' })).body;
}
async function join(m, name, extra = {}) {
  const r = await t.api('POST', `/api/meetings/${m.id}/join`, { name, ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}
async function connect(cred) {
  const c = wsClient(t.base, wsPath(cred));
  await c.open;
  return c;
}

test('hello lists peers; join and leave are announced', async () => {
  const m = await meeting();
  const a = await join(m, 'Anu'); const b = await join(m, 'Bhanu');
  const ca = await connect(a);
  const helloA = await ca.waitFor((x) => x.t === 'hello');
  assert.equal(helloA.self, a.identity);
  assert.deepEqual(helloA.peers, []);
  const cb = await connect(b);
  const helloB = await cb.waitFor((x) => x.t === 'hello');
  assert.equal(helloB.peers.length, 1);
  assert.equal(helloB.peers[0].name, 'Anu');
  const joined = await ca.waitFor((x) => x.t === 'join');
  assert.equal(joined.peer.id, b.identity);
  cb.close();
  const left = await ca.waitFor((x) => x.t === 'leave');
  assert.equal(left.id, b.identity);
  ca.close();
});

test('signaling is relayed only to the addressed peer in the same room', async () => {
  const m = await meeting(); const other = await meeting();
  const [a, b, c, z] = [await join(m, 'A'), await join(m, 'B'), await join(m, 'C'), await join(other, 'Z')];
  const [ca, cb, cc, cz] = [await connect(a), await connect(b), await connect(c), await connect(z)];
  ca.send({ t: 'sig', to: b.identity, d: { type: 'offer', sdp: 'v=0' } });
  const got = await cb.waitFor((x) => x.t === 'sig');
  assert.equal(got.from, a.identity);
  assert.equal(got.d.type, 'offer');
  ca.send({ t: 'sig', to: z.identity, d: { type: 'offer', sdp: 'leak' } }); // other room
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(cc.msgs.filter((x) => x.t === 'sig').length, 0);
  assert.equal(cz.msgs.filter((x) => x.t === 'sig').length, 0);
  [ca, cb, cc, cz].forEach((x) => x.close());
});

test('state is validated and broadcast; unknown keys are ignored', async () => {
  const m = await meeting();
  const [a, b] = [await join(m, 'A'), await join(m, 'B')];
  const ca = await connect(a); const cb = await connect(b);
  await cb.waitFor((x) => x.t === 'hello');
  ca.send({ t: 'state', k: 'mic', v: 1 });
  const s = await cb.waitFor((x) => x.t === 'state');
  assert.deepEqual([s.id, s.k, s.v], [a.identity, 'mic', true]);
  ca.send({ t: 'state', k: 'role', v: 'host' });
  ca.send({ t: 'state', k: 'lang', v: 'te' });
  const l = await cb.waitFor((x) => x.t === 'state' && x.k === 'lang');
  assert.equal(l.v, 'te');
  assert.equal(cb.msgs.some((x) => x.k === 'role'), false);
  ca.close(); cb.close();
});

test('chat: broadcast, direct message, sanitising, server-stamped sender', async () => {
  const m = await meeting();
  const [a, b, c] = [await join(m, 'A'), await join(m, 'B'), await join(m, 'C')];
  const [ca, cb, cc] = [await connect(a), await connect(b), await connect(c)];
  await cc.waitFor((x) => x.t === 'hello');
  ca.send({ t: 'pub', topic: 'chat', from: 'forged', name: 'Forged', d: { text: 'hi‮ there 👋', mid: 'm1' } });
  const g = await cb.waitFor((x) => x.t === 'pub' && x.topic === 'chat');
  assert.equal(g.from, a.identity);
  assert.equal(g.name, 'A');
  assert.equal(g.d.text, 'hi there 👋');
  await cc.waitFor((x) => x.t === 'pub');
  ca.send({ t: 'pub', topic: 'chat', to: b.identity, d: { text: 'secret', dm: true } });
  const dm = await cb.waitFor((x) => x.t === 'pub' && x.d.text === 'secret');
  assert.equal(dm.d.dm, true);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(cc.msgs.some((x) => x.d?.text === 'secret'), false);
  ca.send({ t: 'pub', topic: 'chat', d: { text: '   ' } });
  ca.send({ t: 'pub', topic: 'evil', d: { text: 'x' } });
  ca.send({ t: 'pub', topic: 'chat', d: { text: 'x'.repeat(5000) } });
  const long = await cb.waitFor((x) => x.t === 'pub' && x.d.text.startsWith('xxx'));
  assert.equal(long.d.text.length, 1000);
  assert.equal(cb.msgs.some((x) => x.topic === 'evil'), false);
  [ca, cb, cc].forEach((x) => x.close());
});

test('reactions carry only a short emoji string', async () => {
  const m = await meeting();
  const [a, b] = [await join(m, 'A'), await join(m, 'B')];
  const ca = await connect(a); const cb = await connect(b);
  await cb.waitFor((x) => x.t === 'hello');
  ca.send({ t: 'pub', topic: 'react', d: { emoji: '🎉' } });
  assert.equal((await cb.waitFor((x) => x.topic === 'react')).d.emoji, '🎉');
  ca.send({ t: 'pub', topic: 'react', d: { emoji: 'ABCDEFGHIJKLMNOP' } });
  const long = await cb.waitFor((x) => x.topic === 'react' && x.d.emoji.startsWith('ABC'));
  assert.equal(Array.from(long.d.emoji).length, 8);
  ca.close(); cb.close();
});

test('bad tickets are refused with 4401', async () => {
  const m = await meeting();
  const a = await join(m, 'A');
  for (const path of ['/ws', '/ws?t=garbage', `/ws?t=${a.token.slice(0, -3)}abc`]) {
    const c = wsClient(t.base, path);
    await c.closed;
    assert.equal(c.closeCode, CLOSE.AUTH, path);
  }
  // a session token is not a ws ticket
  const c = wsClient(t.base, `/ws?t=${a.session}`);
  await c.closed;
  assert.equal(c.closeCode, CLOSE.AUTH);
});

test('the room is full after MESH_MAX people; join API refuses too', async () => {
  const m = await meeting();
  const people = [await join(m, 'A'), await join(m, 'B'), await join(m, 'C')];
  const cs = [];
  for (const p of people) { const c = await connect(p); await c.waitFor((x) => x.t === 'hello'); cs.push(c); }
  const full = await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'D' });
  assert.equal(full.status, 409);
  assert.equal(full.body.error.code, 'full');
  cs.forEach((c) => c.close());
});

test('same identity reconnecting replaces the old socket (code 4000)', async () => {
  const m = await meeting();
  const a = await join(m, 'A');
  const c1 = await connect(a);
  await c1.waitFor((x) => x.t === 'hello');
  const again = (await t.api('POST', `/api/meetings/${m.id}/token`, {}, { authorization: `Bearer ${a.session}` })).body;
  const c2 = await connect(again);
  await c2.waitFor((x) => x.t === 'hello');
  await c1.closed;
  assert.equal(c1.closeCode, CLOSE.REPLACED);
  c2.close();
});

test('host: mute asks the person; remove closes their socket with 4001 and bans them', async () => {
  const m = await meeting();
  const hk = { 'x-host-key': m.hostKey };
  const [h, g] = [await join(m, 'H', { hostKey: m.hostKey }), await join(m, 'G')];
  const ch = await connect(h); const cg = await connect(g);
  await cg.waitFor((x) => x.t === 'hello');
  await t.api('POST', `/api/meetings/${m.id}/host/mute`, { identity: g.identity }, hk);
  const ctl = await cg.waitFor((x) => x.t === 'ctl');
  assert.equal(ctl.d.type, 'mute');
  const st = await t.api('GET', `/api/meetings/${m.id}/host/state`, undefined, hk);
  assert.equal(st.body.participants.length, 2);
  await t.api('POST', `/api/meetings/${m.id}/host/remove`, { identity: g.identity }, hk);
  await cg.closed;
  assert.equal(cg.closeCode, CLOSE.REMOVED);
  assert.ok(cg.msgs.some((x) => x.t === 'ctl' && x.d.type === 'removed'));
  // cannot sneak back in with the old ticket either
  const sneaky = wsClient(t.base, wsPath(g));
  await sneaky.closed;
  assert.equal(sneaky.closeCode, CLOSE.AUTH);
  ch.close();
});

test('host: end closes everyone with 4002', async () => {
  const m = await meeting();
  const [h, g] = [await join(m, 'H', { hostKey: m.hostKey }), await join(m, 'G')];
  const ch = await connect(h); const cg = await connect(g);
  await cg.waitFor((x) => x.t === 'hello');
  await t.api('POST', `/api/meetings/${m.id}/host/end`, {}, { 'x-host-key': m.hostKey });
  await Promise.all([ch.closed, cg.closed]);
  assert.equal(cg.closeCode, CLOSE.ENDED);
  assert.equal(ch.closeCode, CLOSE.ENDED);
});

test('breakout rooms: assign, open pushes tokens, recall, broadcast, late joiner', async () => {
  const m = await meeting();
  const hk = { 'x-host-key': m.hostKey };
  const h = await join(m, 'Host', { hostKey: m.hostKey });
  const guests = [await join(m, 'Asha'), await join(m, 'Bala')];
  const ch = await connect(h);
  const cgs = [];
  for (const g of guests) { const c = await connect(g); await c.waitFor((x) => x.t === 'hello'); cgs.push(c); }
  const gs = await t.api('POST', `/api/meetings/${m.id}/host/groups`, { count: 2 }, hk);
  assert.equal(gs.body.groups.length, 2);
  assert.deepEqual(gs.body.groups.map((g) => g.members.length), [1, 1]);
  const open = await t.api('POST', `/api/meetings/${m.id}/host/breakout/open`, {}, hk);
  assert.equal(open.body.moved, 2);
  const pushes = [];
  for (const c of cgs) pushes.push((await c.waitFor((x) => x.t === 'ctl' && x.d.type === 'breakout')).d);
  assert.notEqual(pushes[0].room, pushes[1].room);
  assert.ok(pushes[0].room.startsWith(m.id + '__g'));
  // they connect to their group rooms with the pushed credentials
  const moved = [];
  for (let i = 0; i < 2; i++) { cgs[i].close(); const c = await connect(pushes[i]); const hello = await c.waitFor((x) => x.t === 'hello'); assert.equal(hello.peers.length, 0); moved.push(c); }
  // groups cannot be changed while open
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/host/groups`, { count: 3 }, hk)).body.error.code, 'breakout_open');
  // a participant cannot fetch a token for somebody else's group
  const other = pushes[0].room.endsWith('g1') ? 'g2' : 'g1';
  const denied = await t.api('POST', `/api/meetings/${m.id}/token`, { group: other }, { authorization: `Bearer ${guests[0].session}` });
  assert.equal(denied.status, 403);
  // broadcast reaches every room
  await t.api('POST', `/api/meetings/${m.id}/host/broadcast`, { text: '5 minutes left ⏰' }, hk);
  for (const c of moved) assert.equal((await c.waitFor((x) => x.t === 'ctl' && x.d.type === 'broadcast')).d.text, '5 minutes left ⏰');
  await ch.waitFor((x) => x.t === 'ctl' && x.d.type === 'broadcast');
  // state shows people in their group rooms
  const st = await t.api('GET', `/api/meetings/${m.id}/host/state`, undefined, hk);
  assert.equal(st.body.participants.filter((p) => p.where).length, 2);
  // recall
  await t.api('POST', `/api/meetings/${m.id}/host/breakout/recall`, {}, hk);
  for (const c of moved) await c.waitFor((x) => x.t === 'ctl' && x.d.type === 'recall');
  const back = await t.api('POST', `/api/meetings/${m.id}/token`, {}, { authorization: `Bearer ${guests[0].session}` });
  assert.equal(back.body.room, m.id);
  moved.forEach((c) => c.close()); ch.close();
});

test('host can visit a group room', async () => {
  const m = await meeting();
  const hk = { 'x-host-key': m.hostKey };
  const h = await join(m, 'Host', { hostKey: m.hostKey });
  await t.api('POST', `/api/meetings/${m.id}/host/groups`, { count: 2, assign: 'none' }, hk);
  const v = await t.api('POST', `/api/meetings/${m.id}/token`, { group: 'g2' }, { authorization: `Bearer ${h.session}` });
  assert.equal(v.status, 200);
  assert.equal(v.body.room, `${m.id}__g2`);
});

test('oversized and binary frames are ignored without crashing', async () => {
  const m = await meeting();
  const a = await join(m, 'A');
  const c = await connect(a);
  await c.waitFor((x) => x.t === 'hello');
  c.ws.send(Buffer.from([1, 2, 3]));
  c.ws.send('not json');
  c.ws.send('[]');
  c.send({ t: 'ping' });
  await c.waitFor((x) => x.t === 'pong');
  c.ws.send('x'.repeat(70_000)); // over maxPayload: server closes the socket
  await c.closed;
  assert.equal(c.closeCode, 1009);
});
