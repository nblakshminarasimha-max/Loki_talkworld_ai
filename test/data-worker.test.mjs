// The data Worker on a real SQLite: who may call it, and that each operation does what it says.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import worker from '../cloudflare/data-worker/worker.js';
import { fakeD1 } from './fake-d1.mjs';

const KEY = 'k'.repeat(43);
const HASH = crypto.createHash('sha256').update(KEY).digest('hex');
const SALT = 'ab'.repeat(16);
const PWH = 'cd'.repeat(32);

function setup() {
  const db = fakeD1();
  const env = { DB: db, DATA_KEY_SHA256: HASH };
  const call = async (op, args, key = KEY) => {
    const res = await worker.fetch(new Request('https://data.example/', {
      method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ op, args }),
    }), env);
    return { status: res.status, body: await res.json() };
  };
  const user = (id, email) => call('user.create', { id, email, name: 'Asha', passSalt: SALT, passHash: PWH, recSalt: SALT, recHash: PWH, at: 1 });
  return { db, env, call, user };
}

test('only the right key gets in, and only POST /', async () => {
  const { env, call } = setup();
  assert.equal((await call('ping', {}, 'wrong-key')).status, 401);
  assert.equal((await call('ping', {})).body.data.up, true);
  const noKey = await worker.fetch(new Request('https://data.example/', { method: 'POST', body: '{"op":"ping"}' }), env);
  assert.equal(noKey.status, 401);
  const get = await worker.fetch(new Request('https://data.example/', { headers: { authorization: `Bearer ${KEY}` } }), env);
  assert.equal(get.status, 404);
  // with no hash set on the Worker nothing gets in, even with an empty key
  const unset = await worker.fetch(new Request('https://data.example/', { method: 'POST', headers: { authorization: 'Bearer ' }, body: '{"op":"ping"}' }), { DB: env.DB });
  assert.equal(unset.status, 401);
});

test('unknown operations and odd arguments are refused', async () => {
  const { call, env } = setup();
  assert.equal((await call('users.all', {})).body.code, 'bad_op');
  assert.equal((await call('toString', {})).body.code, 'bad_op');
  assert.equal((await call('user.byEmail', { email: 7 })).body.code, 'bad_args');
  assert.equal((await call('user.byId', { id: "a' OR 1=1 --" })).body.code, 'bad_args');
  const junk = await worker.fetch(new Request('https://data.example/', { method: 'POST', headers: { authorization: `Bearer ${KEY}` }, body: 'not json' }), env);
  assert.equal(junk.status, 400);
  const big = await worker.fetch(new Request('https://data.example/', { method: 'POST', headers: { authorization: `Bearer ${KEY}` }, body: 'x'.repeat(40000) }), env);
  assert.equal(big.status, 413);
});

test('accounts: one per email, a new password raises the version, delete removes everything', async () => {
  const { call, user, db } = setup();
  assert.equal((await user('a_1', 'asha@example.com')).status, 200);
  assert.equal((await user('a_2', 'asha@example.com')).body.code, 'exists');
  assert.equal((await call('user.byEmail', { email: 'asha@example.com' })).body.data.user.id, 'a_1');
  assert.equal((await call('user.byEmail', { email: 'nobody@example.com' })).body.data.user, null);
  assert.equal((await call('user.setPassword', { id: 'a_1', passSalt: SALT, passHash: PWH })).body.data.version, 2);
  assert.equal((await call('user.bumpVersion', { id: 'a_1' })).body.data.version, 3);

  await call('meeting.upsert', { owner: 'a_1', id: 'TW-AAAAAA', title: 'Standup', createdAt: 5 });
  await call('invite.create', { token: 'f'.repeat(24), owner: 'a_1', meetingId: 'TW-AAAAAA', label: 'Ravi', at: 5 });
  await call('room.put', { id: 'TW-AAAAAA', owner: 'a_1', data: '{}', expiresAt: Date.now() + 1000 });
  await call('user.delete', { id: 'a_1' });
  for (const t of ['users', 'meetings', 'invites', 'rooms']) assert.equal(db.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n, 0, t);
});

test('history: names are added once, summaries only to your own meeting', async () => {
  const { call, user } = setup();
  await user('a_1', 'one@example.com');
  await user('a_2', 'two@example.com');
  await call('meeting.upsert', { owner: 'a_1', id: 'TW-BBBBBB', title: 'Class', createdAt: 10 });
  for (const name of ['Ravi', "O'Brien", 'Ravi', 'తెలుగు పేరు', '"quote"']) await call('meeting.addParticipant', { owner: 'a_1', id: 'TW-BBBBBB', name });
  assert.equal((await call('meeting.setSummary', { owner: 'a_2', id: 'TW-BBBBBB', summary: 'x' })).body.data.changed, 0);
  assert.equal((await call('meeting.setSummary', { owner: 'a_1', id: 'TW-BBBBBB', summary: 'We agreed.' })).body.data.changed, 1);
  await call('meeting.end', { owner: 'a_1', id: 'TW-BBBBBB', at: 20 });
  const [m] = (await call('meeting.list', { owner: 'a_1', limit: 50 })).body.data.meetings;
  assert.deepEqual(JSON.parse(m.participants), ['Ravi', "O'Brien", 'తెలుగు పేరు', '"quote"']);
  assert.equal(m.summary, 'We agreed.');
  assert.equal(m.ended_at, 20);
  assert.equal((await call('meeting.list', { owner: 'a_2', limit: 50 })).body.data.meetings.length, 0);
  assert.equal((await call('meeting.delete', { owner: 'a_2', id: 'TW-BBBBBB' })).body.data.changed, 0);
  assert.equal((await call('meeting.delete', { owner: 'a_1', id: 'TW-BBBBBB' })).body.data.changed, 1);
});

test('invitations: opened and joined are recorded once, at most 100 per meeting', async () => {
  const { call, user } = setup();
  await user('a_1', 'one@example.com');
  const token = 'a'.repeat(24);
  await call('invite.create', { token, owner: 'a_1', meetingId: 'TW-CCCCCC', label: 'Ravi', at: 1 });
  await call('invite.open', { token, meetingId: 'TW-ZZZZZZ', at: 2 }); // a different meeting: ignored
  await call('invite.join', { token, meetingId: 'TW-CCCCCC', name: 'Ravi K', at: 3 });
  await call('invite.open', { token, meetingId: 'TW-CCCCCC', at: 4 });
  await call('invite.join', { token, meetingId: 'TW-CCCCCC', name: 'Someone else', at: 5 });
  const [x] = (await call('invite.list', { owner: 'a_1', meetingId: 'TW-CCCCCC' })).body.data.invites;
  assert.deepEqual([x.opened_at, x.joined_at, x.joined_name], [3, 3, 'Ravi K']);
  for (let i = 1; i < 100; i++) await call('invite.create', { token: `t${i}`, owner: 'a_1', meetingId: 'TW-CCCCCC', label: 'g', at: 1 });
  assert.equal((await call('invite.create', { token: 't100', owner: 'a_1', meetingId: 'TW-CCCCCC', label: 'g', at: 1 })).body.code, 'limit');
});

test('saved links expire', async () => {
  const { call, db } = setup();
  await call('room.put', { id: 'TW-DDDDDD', owner: null, data: '{"id":"TW-DDDDDD"}', expiresAt: Date.now() + 60_000 });
  await call('room.put', { id: 'TW-EEEEEE', owner: null, data: '{}', expiresAt: Date.now() - 1 });
  assert.equal((await call('room.get', { id: 'TW-DDDDDD' })).body.data.room, '{"id":"TW-DDDDDD"}');
  assert.equal((await call('room.get', { id: 'TW-EEEEEE' })).body.data.room, null);
  await call('room.sweep', {});
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM rooms').get().n, 1);
});

test('a database problem is reported without any details', async () => {
  const { env, db } = setup();
  db.raw.exec('DROP TABLE rooms');
  const lines = [];
  const orig = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try {
    const res = await worker.fetch(new Request('https://data.example/', { method: 'POST', headers: { authorization: `Bearer ${KEY}` }, body: JSON.stringify({ op: 'room.get', args: { id: 'TW-SECRET' } }) }), env);
    assert.deepEqual(await res.json(), { ok: false, code: 'db_error' });
  } finally {
    console.log = orig;
  }
  assert.deepEqual(lines, ['data_error room.get']);
});
