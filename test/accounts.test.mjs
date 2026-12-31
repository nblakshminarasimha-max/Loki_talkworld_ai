// Accounts, history, invitations, saved links and admin, end to end: the real server talking to the real data Worker.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.mjs';
import { startMockData } from './mock-data-server.mjs';

const APP_SECRET = 'accounts-test-secret-' + '0123456789abcdef'.repeat(2); // fake

async function setup(env = {}) {
  const mock = await startMockData({ appSecret: APP_SECRET });
  const s = await boot({ APP_SECRET, DATA_URL: mock.url, ...env });
  const as = (token) => ({ 'x-account-token': token });
  const register = async (email, name = 'Asha', password = 'correct horse 1') => {
    const r = await s.api('POST', '/api/account/register', { email, name, password });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  const stop = async () => { await s.close(); await mock.close(); };
  return { mock, s, as, register, stop };
}

/** Wait until the data service has the answer we expect (history writes are sent in the background). */
async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('sign up, sign in, recovery code, password change and log out everywhere', async () => {
  const { s, as, register, stop, mock } = await setup();
  try {
    assert.equal((await s.api('GET', '/api/config')).body.accounts.enabled, true);
    const a = await register(' Asha@Example.com ');
    assert.equal(a.user.email, 'asha@example.com');
    assert.equal(a.user.isAdmin, false);
    assert.match(a.recoveryCode, /^([A-Z2-9]{5}-){3}[A-Z2-9]{5}$/);
    const stored = JSON.stringify(mock.db.raw.prepare('SELECT * FROM users').all());
    assert.ok(!stored.includes('correct horse') && !stored.includes(a.recoveryCode.replace(/-/g, '')), 'only hashes are stored');
    assert.equal((await s.api('GET', '/api/account/me', undefined, as(a.token))).body.user.name, 'Asha');
    assert.equal((await s.api('GET', '/api/account/me', undefined, as('junk'))).status, 401);

    const again = await s.api('POST', '/api/account/register', { email: 'asha@example.com', name: 'X', password: 'another pass 9' });
    assert.equal(again.body.error.code, 'email_taken');
    for (const bad of [{ email: 'nope', name: 'A', password: 'long enough' }, { email: 'a@b.co', name: '', password: 'long enough' }, { email: 'a@b.co', name: 'A', password: 'short' }]) {
      assert.equal((await s.api('POST', '/api/account/register', bad)).status, 400);
    }

    const login = await s.api('POST', '/api/account/login', { email: 'ASHA@example.com', password: 'correct horse 1' });
    assert.equal(login.status, 200);
    const wrong = await s.api('POST', '/api/account/login', { email: 'asha@example.com', password: 'correct horse 2' });
    const unknown = await s.api('POST', '/api/account/login', { email: 'ghost@example.com', password: 'correct horse 2' });
    assert.deepEqual([wrong.status, wrong.body.error.code, wrong.body.error.message], [unknown.status, unknown.body.error.code, unknown.body.error.message]);

    // the recovery code (typed in any style) sets a new password, signs out the old sessions and gives a new code
    const bad = await s.api('POST', '/api/account/recover', { email: 'asha@example.com', recoveryCode: 'AAAAA-AAAAA-AAAAA-AAAAA', newPassword: 'brand new pass' });
    assert.equal(bad.body.error.code, 'wrong_code');
    const rec = await s.api('POST', '/api/account/recover', { email: 'asha@example.com', recoveryCode: a.recoveryCode.toLowerCase().replace(/-/g, ' '), newPassword: 'brand new pass' });
    assert.equal(rec.status, 200);
    assert.notEqual(rec.body.recoveryCode, a.recoveryCode);
    assert.equal((await s.api('GET', '/api/account/me', undefined, as(a.token))).status, 401);
    assert.equal((await s.api('GET', '/api/account/me', undefined, as(rec.body.token))).status, 200);
    assert.equal((await s.api('POST', '/api/account/recover', { email: 'asha@example.com', recoveryCode: a.recoveryCode, newPassword: 'brand new pass' })).body.error.code, 'wrong_code');

    const chg = await s.api('POST', '/api/account/password', { current: 'nope nope', newPassword: 'third password' }, as(rec.body.token));
    assert.equal(chg.body.error.code, 'wrong_password');
    const chg2 = await s.api('POST', '/api/account/password', { current: 'brand new pass', newPassword: 'third password' }, as(rec.body.token));
    assert.equal(chg2.status, 200);
    assert.equal((await s.api('GET', '/api/account/me', undefined, as(rec.body.token))).status, 401);

    const code = await s.api('POST', '/api/account/recovery-code', { password: 'third password' }, as(chg2.body.token));
    assert.match(code.body.recoveryCode, /^([A-Z2-9]{5}-){3}[A-Z2-9]{5}$/);

    assert.equal((await s.api('POST', '/api/account/logout-all', {}, as(chg2.body.token))).status, 200);
    assert.equal((await s.api('GET', '/api/account/me', undefined, as(chg2.body.token))).status, 401);
  } finally {
    await stop();
  }
});

test('guesses at a password are slowed down', async () => {
  const { s, register, stop } = await setup();
  try {
    await register('slow@example.com');
    let last;
    for (let i = 0; i < 9; i++) last = await s.api('POST', '/api/account/login', { email: 'slow@example.com', password: 'wrong guess ' + i });
    assert.equal(last.status, 429);
    assert.ok(Number(last.headers.get('retry-after')) > 0);
    // even the right password waits now
    assert.equal((await s.api('POST', '/api/account/login', { email: 'slow@example.com', password: 'correct horse 1' })).status, 429);
  } finally {
    await stop();
  }
});

test('history: a signed-in host sees who joined, the end time and a saved summary', async () => {
  const { s, as, register, stop, mock } = await setup();
  try {
    const me = await register('host@example.com', 'Host Amma');
    const guest = await s.api('POST', '/api/meetings', { hostName: 'Anon' });
    assert.equal(guest.body.saved, false);

    const made = await s.api('POST', '/api/meetings', { title: 'Family call', hostName: 'Host Amma' }, as(me.token));
    assert.equal(made.body.saved, true);
    assert.equal(made.body.history, true);
    const { id, hostKey } = made.body;
    assert.equal((await s.api('GET', `/api/meetings/${id}`)).body.history, true);
    await s.api('POST', `/api/meetings/${id}/join`, { name: 'Host Amma', hostKey });
    await s.api('POST', `/api/meetings/${id}/join`, { name: 'Ravi' });
    await s.api('POST', `/api/meetings/${id}/join`, { name: 'Ravi' });
    await s.api('POST', `/api/meetings/${id}/host/end`, {}, { 'x-host-key': hostKey });

    const h = await until(async () => {
      const r = await s.api('GET', '/api/history', undefined, as(me.token));
      const m = r.body.meetings[0];
      return m && m.endedAt && m.participants.length === 2 ? r.body : null;
    });
    assert.equal(h.meetings.length, 1);
    assert.equal(h.meetings[0].title, 'Family call');
    assert.deepEqual(h.meetings[0].participants.sort(), ['Host Amma', 'Ravi']);

    const long = 'తెలుగు సారాంశం '.repeat(200);
    assert.equal((await s.api('POST', `/api/history/${id}/summary`, { summary: `Topics:\n- ${long}` }, as(me.token))).status, 200);
    assert.match((await s.api('GET', '/api/history', undefined, as(me.token))).body.meetings[0].summary, /^Topics:\n- తెలుగు/);
    assert.equal((await s.api('POST', `/api/history/${guest.body.id}/summary`, { summary: 'x' }, as(me.token))).body.error.code, 'not_in_history');

    const other = await register('other@example.com');
    assert.equal((await s.api('GET', '/api/history', undefined, as(other.token))).body.meetings.length, 0);
    await s.api('DELETE', `/api/history/${id}`, undefined, as(other.token));
    assert.equal((await s.api('GET', '/api/history', undefined, as(me.token))).body.meetings.length, 1);
    assert.equal((await s.api('DELETE', `/api/history/${id}`, undefined, as(me.token))).status, 200);
    assert.equal((await s.api('GET', '/api/history', undefined, as(me.token))).body.meetings.length, 0);

    // with the meeting record switched off, names are not kept either
    const quiet = await s.api('POST', '/api/meetings', { hostName: 'Host Amma' }, as(me.token));
    await s.api('POST', `/api/meetings/${quiet.body.id}/host/settings`, { keepLog: false }, { 'x-host-key': quiet.body.hostKey });
    await s.api('POST', `/api/meetings/${quiet.body.id}/join`, { name: 'Sita' });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(mock.db.raw.prepare('SELECT participants FROM meetings WHERE id = ?').get(quiet.body.id).participants, '[]');
  } finally {
    await stop();
  }
});

test('tracked invitations: created by the owner, then opened and joined', async () => {
  const { s, as, register, stop } = await setup();
  try {
    const me = await register('owner@example.com');
    const made = await s.api('POST', '/api/meetings', { hostName: 'Owner' }, as(me.token));
    const { id } = made.body;
    const inv = await s.api('POST', `/api/meetings/${id}/invites`, { label: 'Ravi' }, as(me.token));
    assert.equal(inv.status, 201);
    assert.match(inv.body.invite.link, new RegExp(`^/m/${id}\\?i=[a-f0-9]{24}$`));
    const token = inv.body.invite.link.split('i=')[1];

    assert.equal((await s.api('GET', `/api/meetings/${id}/invites`)).status, 401);
    const stranger = await register('stranger@example.com');
    assert.equal((await s.api('GET', `/api/meetings/${id}/invites`, undefined, as(stranger.token))).body.error.code, 'not_owner');
    assert.equal((await s.api('POST', `/api/meetings/${id}/invites`, {}, as(stranger.token))).status, 403);

    const list = async () => (await s.api('GET', `/api/meetings/${id}/invites`, undefined, as(me.token))).body.invites[0];
    assert.equal((await list()).openedAt, null);
    await s.api('GET', `/api/meetings/${id}?i=${token}`);
    await until(async () => (await list()).openedAt);
    assert.equal((await list()).joinedAt, null);
    await s.api('POST', `/api/meetings/${id}/join`, { name: 'Ravi K', invite: token });
    const done = await until(async () => { const x = await list(); return x.joinedAt ? x : null; });
    assert.equal(done.joinedName, 'Ravi K');

    // through the waiting room the invitation is kept until the host lets them in
    const w = await s.api('POST', '/api/meetings', { hostName: 'Owner', waitingRoom: true }, as(me.token));
    const winv = (await s.api('POST', `/api/meetings/${w.body.id}/invites`, { label: 'Sita' }, as(me.token))).body.invite;
    const wt = winv.link.split('i=')[1];
    const knock = await s.api('POST', `/api/meetings/${w.body.id}/join`, { name: 'Sita', invite: wt });
    assert.equal(knock.body.status, 'waiting');
    await s.api('POST', `/api/meetings/${w.body.id}/host/admit`, { requestId: knock.body.requestId }, { 'x-host-key': w.body.hostKey });
    assert.equal((await s.api('POST', `/api/meetings/${w.body.id}/join`, { requestId: knock.body.requestId })).body.status, 'ok');
    await until(async () => (await s.api('GET', `/api/meetings/${w.body.id}/invites`, undefined, as(me.token))).body.invites[0].joinedName === 'Sita');

    // a guest-made meeting has no invitations
    const anon = await s.api('POST', '/api/meetings', {});
    assert.equal((await s.api('GET', `/api/meetings/${anon.body.id}/invites`, undefined, as(me.token))).status, 403);
  } finally {
    await stop();
  }
});

test('a meeting link still works after the server restarts, with its password and host key', async () => {
  const mock = await startMockData({ appSecret: APP_SECRET });
  const env = { APP_SECRET, DATA_URL: mock.url };
  let s = await boot(env);
  try {
    const reg = await s.api('POST', '/api/account/register', { email: 'r@example.com', name: 'R', password: 'long enough 1' });
    const made = await s.api('POST', '/api/meetings', { title: 'Later', hostName: 'R', password: 'open sesame', scheduledFor: new Date(Date.now() + 5 * 86400_000).toISOString() }, { 'x-account-token': reg.body.token });
    const anon = await s.api('POST', '/api/meetings', { title: 'No account' });
    await until(() => mock.db.raw.prepare('SELECT COUNT(*) AS n FROM rooms').get().n === 2);
    const row = mock.db.raw.prepare('SELECT data, expires_at FROM rooms WHERE id = ?').get(made.body.id);
    assert.ok(!row.data.includes('open sesame') && !row.data.includes(made.body.hostKey), 'no password or key in the saved data');
    assert.ok(row.expires_at > Date.now() + 5 * 86400_000, 'a meeting planned for later is kept until then');
    await s.close();

    s = await boot(env);
    const info = await s.api('GET', `/api/meetings/${made.body.id}`);
    assert.equal(info.status, 200);
    assert.deepEqual([info.body.title, info.body.hasPassword, info.body.history], ['Later', true, true]);
    assert.equal((await s.api('POST', `/api/meetings/${made.body.id}/join`, { name: 'G' })).body.error.code, 'password_required');
    assert.equal((await s.api('POST', `/api/meetings/${made.body.id}/join`, { name: 'G', password: 'open sesame' })).status, 200);
    const host = await s.api('POST', `/api/meetings/${made.body.id}/join`, { name: 'R', hostKey: made.body.hostKey });
    assert.equal(host.body.role, 'host');
    assert.equal((await s.api('GET', `/api/meetings/${anon.body.id}`)).status, 200);
    assert.equal((await s.api('GET', '/api/meetings/TW-NOPE22')).status, 404);

    // ended meetings stay ended
    await s.api('POST', `/api/meetings/${made.body.id}/host/end`, {}, { 'x-host-key': made.body.hostKey });
    await until(() => JSON.parse(mock.db.raw.prepare('SELECT data FROM rooms WHERE id = ?').get(made.body.id).data).ended);
    await s.close();
    s = await boot(env);
    assert.equal((await s.api('POST', `/api/meetings/${made.body.id}/join`, { name: 'G', password: 'open sesame' })).body.error.code, 'ended');
  } finally {
    await s.close();
    await mock.close();
  }
});

test('admin: only an admin sees the numbers and can switch accounts off', async () => {
  const { s, as, register, stop, mock } = await setup();
  try {
    const boss = await register('boss@example.com', 'Boss');
    const kid = await register('kid@example.com', 'Kid');
    assert.equal((await s.api('GET', '/api/admin/stats', undefined, as(boss.token))).status, 403);
    await fetch(`${mock.url}/__test/admin`, { method: 'POST', body: JSON.stringify({ email: 'boss@example.com' }) });
    assert.equal((await s.api('GET', '/api/account/me', undefined, as(boss.token))).body.user.isAdmin, true);
    const stats = (await s.api('GET', '/api/admin/stats', undefined, as(boss.token))).body;
    assert.equal(stats.users, 2);
    const users = (await s.api('GET', '/api/admin/users', undefined, as(boss.token))).body.users;
    assert.equal(users.length, 2);
    assert.ok(!JSON.stringify(users).includes('pass_hash') && !JSON.stringify(users).includes('salt'));
    assert.equal((await s.api('GET', '/api/admin/users', undefined, as(kid.token))).status, 403);
    assert.equal((await s.api('POST', `/api/admin/users/${boss.user.id}/disabled`, { disabled: true }, as(boss.token))).body.error.code, 'not_yourself');
    assert.equal((await s.api('POST', `/api/admin/users/${kid.user.id}/disabled`, { disabled: true }, as(boss.token))).status, 200);
    assert.equal((await s.api('GET', '/api/account/me', undefined, as(kid.token))).status, 401);
    assert.equal((await s.api('POST', '/api/account/login', { email: 'kid@example.com', password: 'correct horse 1' })).body.error.code, 'account_off');
    await s.api('POST', `/api/admin/users/${kid.user.id}/disabled`, { disabled: false }, as(boss.token));
    assert.equal((await s.api('POST', '/api/account/login', { email: 'kid@example.com', password: 'correct horse 1' })).status, 200);
  } finally {
    await stop();
  }
});

test('deleting an account removes its history, invitations and saved links', async () => {
  const { s, as, register, stop, mock } = await setup();
  try {
    const me = await register('bye@example.com');
    const made = await s.api('POST', '/api/meetings', {}, as(me.token));
    await s.api('POST', `/api/meetings/${made.body.id}/invites`, { label: 'x' }, as(me.token));
    await until(() => mock.db.raw.prepare('SELECT COUNT(*) AS n FROM rooms').get().n === 1);
    assert.equal((await s.api('POST', '/api/account/delete', { password: 'wrong wrong' }, as(me.token))).status, 403);
    assert.equal((await s.api('POST', '/api/account/delete', { password: 'correct horse 1' }, as(me.token))).status, 200);
    for (const t of ['users', 'meetings', 'invites', 'rooms']) assert.equal(mock.db.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n, 0, t);
    assert.equal((await s.api('GET', '/api/account/me', undefined, as(me.token))).status, 401);
    assert.equal((await s.api('GET', `/api/meetings/${made.body.id}`)).body.history, false);
  } finally {
    await stop();
  }
});

test('when the account service is down, meetings still work', async () => {
  const { s, as, register, stop, mock } = await setup();
  try {
    const me = await register('down@example.com');
    mock.setDown(true);
    const made = await s.api('POST', '/api/meetings', { hostName: 'D' }, as(me.token));
    assert.equal(made.status, 201);
    assert.equal(made.body.saved, false);
    assert.equal((await s.api('POST', `/api/meetings/${made.body.id}/join`, { name: 'G' })).status, 200);
    const meCall = await s.api('GET', '/api/account/me', undefined, as(me.token));
    assert.deepEqual([meCall.status, meCall.body.error.code], [503, 'unavailable']);
    const unknown = await s.api('GET', '/api/meetings/TW-ABCDEF');
    assert.deepEqual([unknown.status, unknown.body.error.code], [503, 'unavailable']);
  } finally {
    await stop();
  }
});

test('without DATA_URL there are no accounts, and nothing else changes', async () => {
  const s = await boot({ APP_SECRET });
  try {
    assert.equal((await s.api('GET', '/api/config')).body.accounts.enabled, false);
    assert.equal((await s.api('POST', '/api/account/login', { email: 'a@b.co', password: 'xxxxxxxx' })).body.error.code, 'accounts_off');
    assert.equal((await s.api('GET', '/api/history')).status, 503);
    const made = await s.api('POST', '/api/meetings', {}, { 'x-account-token': 'anything' });
    assert.deepEqual([made.status, made.body.saved, made.body.history], [201, false, false]);
    assert.equal((await s.api('GET', '/api/meetings/TW-ABCDEF')).status, 404);
  } finally {
    await s.close();
  }
});

test('the account owner can host from another device; nobody else can', async () => {
  const { s, as, register, stop, mock } = await setup();
  try {
    const me = await register('owner@example.com', 'Owner');
    const other = await register('other@example.com', 'Other');
    const made = await s.api('POST', '/api/meetings', { title: 'Two phones', hostName: 'Owner' }, as(me.token));
    const { id, hostKey } = made.body;

    assert.equal((await s.api('GET', `/api/meetings/${id}`, undefined, as(me.token))).body.mine, true);
    assert.equal((await s.api('GET', `/api/meetings/${id}`, undefined, as(other.token))).body.mine, undefined);
    assert.equal((await s.api('GET', `/api/meetings/${id}`)).body.mine, undefined);

    // without asking to host, the owner joins as a guest; someone else cannot host by asking
    assert.equal((await s.api('POST', `/api/meetings/${id}/join`, { name: 'Owner' }, as(me.token))).body.role, 'guest');
    const sneaky = await s.api('POST', `/api/meetings/${id}/join`, { name: 'Other', asOwner: true }, as(other.token));
    assert.deepEqual([sneaky.body.role, sneaky.body.hostKey], ['guest', undefined]);

    const phone = await s.api('POST', `/api/meetings/${id}/join`, { name: 'Owner', asOwner: true }, as(me.token));
    assert.equal(phone.body.role, 'host');
    assert.match(phone.body.hostKey, /^[a-f0-9]{64}$/);
    assert.notEqual(phone.body.hostKey, hostKey);
    // both keys run the meeting, a made-up one does not
    for (const key of [hostKey, phone.body.hostKey]) {
      assert.equal((await s.api('GET', `/api/meetings/${id}/host/state`, undefined, { 'x-host-key': key })).status, 200);
    }
    assert.equal((await s.api('GET', `/api/meetings/${id}/host/state`, undefined, { 'x-host-key': 'f'.repeat(64) })).status, 403);
    // the derived key works to rejoin later without the account
    assert.equal((await s.api('POST', `/api/meetings/${id}/join`, { name: 'Owner', hostKey: phone.body.hostKey })).body.role, 'host');

    // turned off by an admin: the derived key stops working, the first device keeps the meeting
    const boss = await register('boss@example.com', 'Boss');
    mock.db.raw.prepare('UPDATE users SET is_admin = 1 WHERE email = ?').run('boss@example.com');
    const off = await s.api('POST', `/api/admin/users/${me.user.id}/disabled`, { disabled: true }, as(boss.token));
    assert.equal(off.status, 200);
    assert.equal((await s.api('GET', `/api/meetings/${id}/host/state`, undefined, { 'x-host-key': phone.body.hostKey })).status, 403);
    assert.equal((await s.api('GET', `/api/meetings/${id}/host/state`, undefined, { 'x-host-key': hostKey })).status, 200);
  } finally {
    await stop();
  }
});
