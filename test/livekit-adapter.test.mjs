import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { loadConfig } from '../server/config.js';
import { LiveKitAdapter } from '../server/adapters/livekit.js';
import { boot, wsClient } from './helpers.mjs';

/** A pretend LiveKit server that speaks just enough Twirp to exercise the SDK client. */
async function mockLiveKit() {
  const calls = [];
  const rooms = new Map(); // room -> participants
  let mode = 'ok';
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const method = req.url.split('/').pop();
      const json = body ? JSON.parse(body) : {};
      const auth = String(req.headers.authorization || '').replace('Bearer ', '');
      const claims = JSON.parse(Buffer.from(auth.split('.')[1] || 'e30', 'base64url').toString());
      calls.push({ method, json, claims });
      if (mode === 'hang') return; // never answer
      if (mode === 'down') { res.writeHead(503); return res.end('{"code":"unavailable","msg":"down"}'); }
      const reply = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      switch (method) {
        case 'ListParticipants':
          if (!rooms.has(json.room)) return reply({ code: 'not_found', msg: 'room does not exist' }, 404);
          return reply({ participants: rooms.get(json.room) });
        case 'GetParticipant': {
          const p = (rooms.get(json.room) || []).find((x) => x.identity === json.identity);
          return p ? reply(p) : reply({ code: 'not_found', msg: 'participant does not exist' }, 404);
        }
        case 'MutePublishedTrack': return reply({ sid: json.trackSid, type: 'AUDIO', muted: true });
        default: return reply({});
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `ws://127.0.0.1:${server.address().port}`,
    calls, rooms,
    setMode: (m) => { mode = m; },
    close: () => { server.closeAllConnections?.(); return new Promise((r) => server.close(r)); },
  };
}

const P = (identity, extra = {}) => ({ sid: 'PA_' + identity, identity, name: identity.toUpperCase(), state: 'ACTIVE', metadata: '{"lang":"te"}', tracks: [], ...extra });
const decode = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());

let lk; let cfg; let adapter;
test.before(async () => {
  lk = await mockLiveKit();
  cfg = loadConfig({ LIVEKIT_URL: lk.url, LIVEKIT_API_KEY: 'APIkey123', LIVEKIT_API_SECRET: 'x'.repeat(40), DATA_DIR: '/tmp/tw-lk' });
  adapter = new LiveKitAdapter({ cfg, timeoutMs: 400 });
});
test.after(async () => { await lk.close(); });

test('config picks LiveKit mode and tells Cloud from self-hosted', () => {
  assert.equal(cfg.mediaMode, 'livekit');
  assert.equal(cfg.provider, 'self-hosted');
  const cloud = loadConfig({ LIVEKIT_URL: 'wss://demo-abc.livekit.cloud', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's'.repeat(32), DATA_DIR: '/tmp/tw-lk' });
  assert.equal(cloud.provider, 'cloud');
  const partial = loadConfig({ LIVEKIT_URL: 'wss://x.livekit.cloud', DATA_DIR: '/tmp/tw-lk' });
  assert.equal(partial.mediaMode, 'direct');
  assert.ok(partial.warnings.some((w) => /partly configured/.test(w)));
  const bad = loadConfig({ LIVEKIT_URL: 'not a url', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's', DATA_DIR: '/tmp/tw-lk' });
  assert.equal(bad.mediaMode, 'direct');
  const forced = loadConfig({ ...{ LIVEKIT_URL: lk.url, LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's'.repeat(32) }, MEDIA_MODE: 'direct', DATA_DIR: '/tmp/tw-lk' });
  assert.equal(forced.mediaMode, 'direct');
  const http = loadConfig({ LIVEKIT_URL: 'https://x.example.com/', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's'.repeat(32), DATA_DIR: '/tmp/tw-lk' });
  assert.equal(http.livekit.publicUrl, 'wss://x.example.com');
  const pub = loadConfig({ LIVEKIT_URL: 'ws://livekit:7880', PUBLIC_LIVEKIT_URL: 'wss://rtc.example.com', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's'.repeat(32), DATA_DIR: '/tmp/tw-lk' });
  assert.equal(pub.livekit.url, 'ws://livekit:7880');
  assert.equal(pub.livekit.publicUrl, 'wss://rtc.example.com');
});

test('issued token has the right identity, room grant, metadata and a short life', async () => {
  const c = await adapter.issue({ meeting: { id: 'TW-ABC234' }, identity: 'u_1', name: 'Ravi', role: 'guest', lang: 'te', room: 'TW-ABC234__g1' });
  const p = decode(c.token);
  assert.equal(p.iss, 'APIkey123');
  assert.equal(p.sub, 'u_1');
  assert.equal(p.name, 'Ravi');
  assert.equal(p.video.room, 'TW-ABC234__g1');
  assert.equal(p.video.roomJoin, true);
  assert.equal(p.video.roomAdmin, undefined);
  assert.equal(JSON.parse(p.metadata).lang, 'te');
  assert.ok(p.exp - p.nbf <= 900 + 5);
  assert.equal(c.url, lk.url);
});

test('list maps participants and treats a missing room as empty', async () => {
  lk.rooms.set('R1', [P('h_a'), P('u_b', { tracks: [{ sid: 'TR1', type: 'AUDIO', muted: true }, { sid: 'TR2', type: 'VIDEO', muted: false }] })]);
  const l = await adapter.list('R1');
  assert.deepEqual(l.map((x) => [x.identity, x.role, x.lang, x.mic, x.cam]), [['h_a', 'host', 'te', false, false], ['u_b', 'guest', 'te', false, true]]);
  assert.deepEqual(await adapter.list('NOPE'), []);
  assert.equal((lk.calls.at(-1).claims.video.roomAdmin), true);
  assert.equal(lk.calls.at(-1).claims.video.room, 'NOPE');
});

test('mute only touches audio tracks that are on, and also tells the client', async () => {
  lk.rooms.set('R2', [P('u_x', { tracks: [{ sid: 'A1', type: 'AUDIO', muted: false }, { sid: 'V1', type: 'VIDEO', muted: false }] })]);
  lk.calls.length = 0;
  await adapter.mute('R2', 'u_x');
  const muted = lk.calls.filter((c) => c.method === 'MutePublishedTrack');
  assert.equal(muted.length, 1);
  assert.deepEqual([muted[0].json.trackSid, muted[0].json.muted], ['A1', true]);
  const data = lk.calls.find((c) => c.method === 'SendData');
  assert.equal(data.json.topic, 'tw-ctl');
  assert.deepEqual(data.json.destinationIdentities, ['u_x']);
  assert.deepEqual(JSON.parse(Buffer.from(data.json.data, 'base64').toString()), { type: 'mute' });
  await adapter.mute('R2', 'u_gone'); // already left: no throw
});

test('remove, end, sendCtl broadcast hit the right API calls', async () => {
  lk.calls.length = 0;
  await adapter.remove('R3', 'u_bad');
  await adapter.endRoom('R3');
  await adapter.sendCtl('R3', null, { type: 'broadcast', text: 'hi' });
  const names = lk.calls.map((c) => c.method);
  assert.deepEqual(names, ['RemoveParticipant', 'SendData', 'DeleteRoom', 'SendData']);
  const bc = lk.calls[3];
  assert.equal(bc.json.destinationIdentities, undefined);
  assert.equal(lk.calls[0].json.identity, 'u_bad');
});

test('a down or hanging LiveKit server never crashes join-time checks', async () => {
  lk.setMode('down');
  assert.equal(await adapter.count('R1'), 0);
  await assert.rejects(adapter.list('R1'));
  lk.setMode('hang');
  const started = Date.now();
  assert.equal(await adapter.count('R1'), 0);
  assert.ok(Date.now() - started < 2000);
  lk.setMode('ok');
});

test('whole app in LiveKit mode: join returns a LiveKit token, host actions call LiveKit', async () => {
  const env = { LIVEKIT_URL: lk.url, LIVEKIT_API_KEY: 'APIkey123', LIVEKIT_API_SECRET: 'x'.repeat(40), PUBLIC_LIVEKIT_URL: 'wss://rtc.example.com' };
  const t = await boot(env);
  try {
    assert.equal(t.cfg.mediaMode, 'livekit');
    assert.equal(t.hub, null);
    assert.equal((await t.api('GET', '/api/config')).body.mode, 'livekit');
    const m = (await t.api('POST', '/api/meetings', { title: 'LK', hostName: 'H' })).body;
    const g = (await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'Guest' })).body;
    assert.equal(g.mode, 'livekit');
    assert.equal(g.url, 'wss://rtc.example.com');
    assert.equal(g.rtc, null);
    assert.equal(decode(g.token).video.room, m.id);
    assert.equal(decode(g.token).sub, g.identity);
    // groups + breakout: moved people get a token for the group room via the data channel
    lk.rooms.set(m.id, [P(g.identity, { name: 'Guest' })]);
    const hk = { 'x-host-key': m.hostKey };
    await t.api('POST', `/api/meetings/${m.id}/host/groups`, { count: 2 }, hk);
    lk.calls.length = 0;
    const open = await t.api('POST', `/api/meetings/${m.id}/host/breakout/open`, {}, hk);
    assert.equal(open.body.moved, 1);
    const send = lk.calls.find((c) => c.method === 'SendData');
    const msg = JSON.parse(Buffer.from(send.json.data, 'base64').toString());
    assert.equal(msg.type, 'breakout');
    assert.equal(decode(msg.token).video.room, msg.room);
    assert.equal(msg.url, 'wss://rtc.example.com');
    // host mute-all and remove
    lk.calls.length = 0;
    await t.api('POST', `/api/meetings/${m.id}/host/mute`, { all: true }, hk);
    assert.ok(lk.calls.some((c) => c.method === 'GetParticipant' || c.method === 'ListParticipants'));
    await t.api('POST', `/api/meetings/${m.id}/host/remove`, { identity: g.identity }, hk);
    assert.ok(lk.calls.some((c) => c.method === 'RemoveParticipant' && c.json.identity === g.identity));
    // when LiveKit is unreachable the host panel still loads and says so
    lk.setMode('down');
    const st = await t.api('GET', `/api/meetings/${m.id}/host/state`, undefined, hk);
    assert.equal(st.status, 200);
    assert.equal(st.body.mediaOk, false);
    lk.setMode('ok');
  } finally {
    await t.close();
  }
});
