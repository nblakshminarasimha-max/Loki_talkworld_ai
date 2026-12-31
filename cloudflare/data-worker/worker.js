// TalkWorld data service: accounts, meeting history, invitations and saved meeting links, in a D1 database.
//
// Only the TalkWorld server calls it. It asks for a named operation (never SQL) and proves itself with a secret key
// that this Worker knows only as a SHA-256 (the secret DATA_KEY_SHA256). The D1 binding is DB; tables: schema.sql.
// Nothing here logs the data: only the name of an operation that failed.
//
// Keep this file free of backticks, dollar-brace and backslashes: it is pasted into a template string when deployed.

const MAX_BODY = 32768;
const MAX_INVITES = 100;
const MAX_NAMES = 200;

class Bad extends Error {}
class Limit extends Error {}

const reply = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

async function sha256Hex(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

function same(a, b) {
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

async function allowed(request, env) {
  const want = String(env.DATA_KEY_SHA256 || '').trim().toLowerCase();
  const h = request.headers.get('authorization') || '';
  if (want.length !== 64 || h.slice(0, 7) !== 'Bearer ') return false;
  return same(await sha256Hex(h.slice(7)), want);
}

/* ---- argument checks ---- */
function text(v, max, min = 1) {
  if (typeof v !== 'string' || v.length < min || v.length > max) throw new Bad();
  return v;
}
function id(v) {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(v)) throw new Bad();
  return v;
}
function num(v) {
  if (!Number.isSafeInteger(v) || v < 0) throw new Bad();
  return v;
}
function hex(v) {
  if (typeof v !== 'string' || !/^[0-9a-f]{16,128}$/.test(v)) throw new Bad();
  return v;
}

const USER = 'id, email, name, pass_salt, pass_hash, recovery_salt, recovery_hash, token_version, is_admin, disabled, created_at, last_login_at';

const OPS = {
  async ping(db) {
    await db.prepare('SELECT 1 AS up').first();
    return { up: true };
  },

  /* ---- accounts ---- */
  async 'user.create'(db, a) {
    await db.prepare('INSERT INTO users (id, email, name, pass_salt, pass_hash, recovery_salt, recovery_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id(a.id), text(a.email, 254), text(a.name, 160), hex(a.passSalt), hex(a.passHash), hex(a.recSalt), hex(a.recHash), num(a.at))
      .run();
    return {};
  },

  async 'user.byEmail'(db, a) {
    return { user: await db.prepare('SELECT ' + USER + ' FROM users WHERE email = ?').bind(text(a.email, 254)).first() };
  },

  async 'user.byId'(db, a) {
    return { user: await db.prepare('SELECT ' + USER + ' FROM users WHERE id = ?').bind(id(a.id)).first() };
  },

  async 'user.touchLogin'(db, a) {
    await db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(num(a.at), id(a.id)).run();
    return {};
  },

  // a new password signs out every other device (token_version goes up)
  async 'user.setPassword'(db, a) {
    const row = await db.prepare('UPDATE users SET pass_salt = ?, pass_hash = ?, token_version = token_version + 1 WHERE id = ? RETURNING token_version AS version')
      .bind(hex(a.passSalt), hex(a.passHash), id(a.id))
      .first();
    return { version: row ? row.version : null };
  },

  async 'user.setRecovery'(db, a) {
    await db.prepare('UPDATE users SET recovery_salt = ?, recovery_hash = ? WHERE id = ?').bind(hex(a.recSalt), hex(a.recHash), id(a.id)).run();
    return {};
  },

  async 'user.bumpVersion'(db, a) {
    const row = await db.prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ? RETURNING token_version AS version').bind(id(a.id)).first();
    return { version: row ? row.version : null };
  },

  async 'user.delete'(db, a) {
    const u = id(a.id);
    await db.batch([
      db.prepare('DELETE FROM invites WHERE owner = ?').bind(u),
      db.prepare('DELETE FROM meetings WHERE owner = ?').bind(u),
      db.prepare('DELETE FROM rooms WHERE owner = ?').bind(u),
      db.prepare('DELETE FROM users WHERE id = ?').bind(u),
    ]);
    return {};
  },

  /* ---- meeting history ---- */
  async 'meeting.upsert'(db, a) {
    await db.prepare('INSERT INTO meetings (owner, id, title, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (owner, id) DO UPDATE SET title = excluded.title')
      .bind(id(a.owner), id(a.id), text(a.title, 160), num(a.createdAt))
      .run();
    return {};
  },

  async 'meeting.end'(db, a) {
    await db.prepare('UPDATE meetings SET ended_at = ? WHERE owner = ? AND id = ?').bind(num(a.at), id(a.owner), id(a.id)).run();
    return {};
  },

  // one statement, so two people joining at once cannot overwrite each other
  async 'meeting.addParticipant'(db, a) {
    const name = text(a.name, 160);
    await db.prepare("UPDATE meetings SET participants = json_insert(participants, '$[#]', ?) WHERE owner = ? AND id = ?"
      + ' AND json_array_length(participants) < ? AND NOT EXISTS (SELECT 1 FROM json_each(meetings.participants) WHERE json_each.value = ?)')
      .bind(name, id(a.owner), id(a.id), MAX_NAMES, name)
      .run();
    return {};
  },

  async 'meeting.setSummary'(db, a) {
    const r = await db.prepare('UPDATE meetings SET summary = ? WHERE owner = ? AND id = ?').bind(text(a.summary, 6000), id(a.owner), id(a.id)).run();
    return { changed: r.meta.changes };
  },

  async 'meeting.list'(db, a) {
    const r = await db.prepare('SELECT m.id, m.title, m.created_at, m.ended_at, m.participants, m.summary,'
      + ' (SELECT COUNT(*) FROM invites i WHERE i.owner = m.owner AND i.meeting_id = m.id) AS invites,'
      + ' (SELECT COUNT(*) FROM invites i WHERE i.owner = m.owner AND i.meeting_id = m.id AND i.joined_at IS NOT NULL) AS joined'
      + ' FROM meetings m WHERE m.owner = ? ORDER BY m.created_at DESC LIMIT ?')
      .bind(id(a.owner), Math.min(num(a.limit), 100))
      .all();
    return { meetings: r.results };
  },

  async 'meeting.delete'(db, a) {
    const owner = id(a.owner);
    const meeting = id(a.id);
    const r = await db.batch([
      db.prepare('DELETE FROM invites WHERE owner = ? AND meeting_id = ?').bind(owner, meeting),
      db.prepare('DELETE FROM meetings WHERE owner = ? AND id = ?').bind(owner, meeting),
    ]);
    return { changed: r[1].meta.changes };
  },

  /* ---- invitations ---- */
  async 'invite.create'(db, a) {
    const owner = id(a.owner);
    const meeting = id(a.meetingId);
    const count = await db.prepare('SELECT COUNT(*) AS n FROM invites WHERE owner = ? AND meeting_id = ?').bind(owner, meeting).first();
    if (count && count.n >= MAX_INVITES) throw new Limit();
    await db.prepare('INSERT INTO invites (token, owner, meeting_id, label, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(id(a.token), owner, meeting, text(a.label, 160), num(a.at))
      .run();
    return {};
  },

  async 'invite.list'(db, a) {
    const r = await db.prepare('SELECT token, label, created_at, opened_at, joined_at, joined_name FROM invites WHERE owner = ? AND meeting_id = ? ORDER BY created_at')
      .bind(id(a.owner), id(a.meetingId))
      .all();
    return { invites: r.results };
  },

  async 'invite.open'(db, a) {
    await db.prepare('UPDATE invites SET opened_at = ? WHERE token = ? AND meeting_id = ? AND opened_at IS NULL').bind(num(a.at), id(a.token), id(a.meetingId)).run();
    return {};
  },

  // the first person who joins with a link is the one recorded
  async 'invite.join'(db, a) {
    const at = num(a.at);
    await db.prepare('UPDATE invites SET joined_at = ?, joined_name = ?, opened_at = COALESCE(opened_at, ?) WHERE token = ? AND meeting_id = ? AND joined_at IS NULL')
      .bind(at, text(a.name, 160), at, id(a.token), id(a.meetingId))
      .run();
    return {};
  },

  /* ---- saved meeting links ---- */
  async 'room.put'(db, a) {
    await db.prepare('INSERT INTO rooms (id, owner, data, expires_at) VALUES (?, ?, ?, ?)'
      + ' ON CONFLICT (id) DO UPDATE SET owner = excluded.owner, data = excluded.data, expires_at = excluded.expires_at')
      .bind(id(a.id), a.owner == null ? null : id(a.owner), text(a.data, 4096), num(a.expiresAt))
      .run();
    return {};
  },

  async 'room.get'(db, a) {
    const row = await db.prepare('SELECT data FROM rooms WHERE id = ? AND expires_at > ?').bind(id(a.id), Date.now()).first();
    return { room: row ? row.data : null };
  },

  async 'room.sweep'(db) {
    await db.prepare('DELETE FROM rooms WHERE expires_at < ?').bind(Date.now()).run();
    return {};
  },

  /* ---- admin ---- */
  async 'admin.stats'(db) {
    return await db.prepare('SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM meetings) AS meetings,'
      + ' (SELECT COUNT(*) FROM invites) AS invites, (SELECT COUNT(*) FROM rooms WHERE expires_at > ?) AS rooms')
      .bind(Date.now())
      .first();
  },

  async 'admin.users'(db, a) {
    const r = await db.prepare('SELECT u.id, u.email, u.name, u.is_admin, u.disabled, u.created_at, u.last_login_at,'
      + ' (SELECT COUNT(*) FROM meetings m WHERE m.owner = u.id) AS meetings'
      + ' FROM users u ORDER BY u.created_at DESC LIMIT ? OFFSET ?')
      .bind(Math.min(num(a.limit), 200), num(a.offset))
      .all();
    return { users: r.results };
  },

  // an admin cannot be switched off from the app
  async 'admin.setDisabled'(db, a) {
    const r = await db.prepare('UPDATE users SET disabled = ?, token_version = token_version + 1 WHERE id = ? AND is_admin = 0')
      .bind(a.disabled ? 1 : 0, id(a.id))
      .run();
    return { changed: r.meta.changes };
  },
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== '/') return reply(404, { ok: false, code: 'not_found' });
    if (!(await allowed(request, env))) return reply(401, { ok: false, code: 'unauthorized' });
    let body;
    try {
      const raw = await request.text();
      if (raw.length > MAX_BODY) return reply(413, { ok: false, code: 'too_large' });
      body = JSON.parse(raw);
    } catch {
      return reply(400, { ok: false, code: 'bad_json' });
    }
    const op = body && typeof body.op === 'string' ? body.op : '';
    if (!Object.hasOwn(OPS, op)) return reply(400, { ok: false, code: 'bad_op' });
    try {
      const args = body.args && typeof body.args === 'object' ? body.args : {};
      return reply(200, { ok: true, data: await OPS[op](env.DB, args) });
    } catch (e) {
      if (e instanceof Bad) return reply(400, { ok: false, code: 'bad_args' });
      if (e instanceof Limit) return reply(409, { ok: false, code: 'limit' });
      if (String((e && e.message) || '').includes('UNIQUE constraint')) return reply(409, { ok: false, code: 'exists' });
      console.log('data_error ' + op);
      return reply(500, { ok: false, code: 'db_error' });
    }
  },
};
