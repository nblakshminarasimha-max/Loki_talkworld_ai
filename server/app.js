import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import express from 'express';
import {
  ROOT,
} from './config.js';
import {
  cleanText, cleanLang, cleanId, newMeetingId, newIdentity, newToken, sha256, safeEqual,
  hashPassword, verifyPassword, signJwt, verifyJwt, isHostIdentity,
} from './security.js';
import { TranslateError, normLang } from './translate.js';
import { AssistError, MAX_EXPLAIN, cleanTranscript, fit } from './assist.js';
import { HttpError } from './errors.js';
import { createAccounts } from './accounts.js';
import { pickPersisted } from './store.js';
import { FileStore } from './files.js';

export { HttpError };

const groupRoom = (meetingId, gid) => `${meetingId}__${gid}`;
const PENDING_MAX = 50;
const PENDING_TTL_MS = 15 * 60_000;
const PENDING_STALE_MS = 60_000;
const INVITE_TOKEN = /^[a-f0-9]{24}$/;
const MEETING_CODE = /^TW-[A-Z0-9]{6}$/;
const inviteOf = (v) => (typeof v === 'string' && INVITE_TOKEN.test(v) ? v : null);

function bodyOf(req) {
  return req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
}

function publicInfo(m, cfg) {
  return {
    id: m.id,
    title: m.title,
    hostName: m.hostName,
    hasPassword: Boolean(m.passHash),
    waitingRoom: Boolean(m.waitingRoom),
    locked: Boolean(m.locked),
    ended: Boolean(m.ended),
    scheduledFor: m.scheduledFor || null,
    mode: cfg.mediaMode,
    recordPolicy: m.recordPolicy === 'everyone' ? 'everyone' : 'host',
    keepLog: m.keepLog !== false,
    history: Boolean(m.owner), // the host is signed in: their history keeps the title and who joined
  };
}

export function createApp({
  cfg, store, adapter, limiter, translator = null, assist = null, data = null, publicDir = path.join(ROOT, 'public'), files = new FileStore(),
  log = (line) => console.log(line),
}) {
  const app = express();
  app.set('trust proxy', cfg.trustProxy);
  app.disable('x-powered-by');
  app.set('etag', 'strong');

  /* ---------- security headers ---------- */
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob: mediastream:",
    "connect-src 'self' ws: wss: https:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    cfg.allowEmbed ? 'frame-ancestors *' : "frame-ancestors 'self'",
  ].join('; ');

  app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self), fullscreen=(self), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    next();
  });

  // A meeting transcript for the AI summary is bigger than any other request (the first parser that reads a body wins).
  app.use('/api/assist', express.json({ limit: '48kb' }));
  app.use('/api/history', express.json({ limit: '32kb' })); // a saved summary in Telugu takes three bytes a letter
  app.use('/api', express.json({ limit: '8kb' }));
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const limit = (name, max, windowMs = 60_000) => (req, res, next) => {
    if (!limiter) return next();
    const r = limiter.hit(`${name}:${req.ip}`, max, windowMs);
    if (!r.ok) {
      res.setHeader('Retry-After', String(r.retryAfter));
      return next(new HttpError(429, 'rate_limited', 'Too many requests. Please wait a moment.', { retryAfter: r.retryAfter }));
    }
    next();
  };

  /* ---------- helpers ---------- */
  // Meetings live in memory. With the data service their settings are saved too, so a link still works after the
  // server restarts (free hosting sleeps when nobody uses it). Codes that were not found are not asked again for a while.
  const notSaved = new Map(); // id -> when

  async function findMeeting(id) {
    if (!id) return null;
    const m = store.get(id);
    if (m || !data?.enabled || !MEETING_CODE.test(id)) return m;
    if (Date.now() - (notSaved.get(id) || 0) < 30_000) return null;
    let room;
    try {
      ({ room } = await data.call('room.get', { id }));
    } catch {
      throw new HttpError(503, 'unavailable', 'Could not look up the meeting just now. Please try again.');
    }
    let saved = null;
    try { saved = room ? JSON.parse(room) : null; } catch { /* unreadable */ }
    if (!saved || saved.id !== id) {
      if (notSaved.size > 5000) notSaved.clear();
      notSaved.set(id, Date.now());
      return null;
    }
    return store.restore(saved);
  }

  function keepRoom(m) {
    if (!data?.enabled) return;
    data.call('room.put', { id: m.id, owner: m.owner || null, data: JSON.stringify(pickPersisted(m)), expiresAt: store.expiresAt(m) })
      .catch(() => {});
  }

  /** History writes never hold up (or break) the meeting itself. */
  const note = (op, args) => data.call(op, args).catch(() => {});

  async function meetingOf(req) {
    const m = await findMeeting(cleanId(req.params.id));
    if (!m) throw new HttpError(404, 'not_found', 'Meeting not found. Check the link or ask the host for a new one.');
    return m;
  }

  // The signed-in person who made a meeting can host it from another device. That device gets its own key, worked out
  // from the server secret, so nothing new is stored and it stops working if the account is deleted or turned off.
  const ownerKey = (m) => crypto.createHmac('sha256', cfg.appSecret).update(`owner-host|${m.id}|${m.owner}`).digest('hex');
  const isHostKey = (m, key) => Boolean(key) && key.length <= 128
    && (safeEqual(sha256(key), m.hostKeyHash) || Boolean(m.owner && safeEqual(key, ownerKey(m))));
  async function isOwner(req, m) {
    if (!m.owner || !req.get('x-account-token')) return false;
    const user = await accounts.accountOf(req).catch(() => null);
    return user?.id === m.owner;
  }

  function requireHost(req, m) {
    if (!isHostKey(m, String(req.get('x-host-key') || ''))) {
      throw new HttpError(403, 'host_only', 'Only the host can do this.');
    }
  }

  function sessionOf(req, m, { allowBody = false } = {}) {
    const h = String(req.get('authorization') || '');
    // A page that is closing can only send a beacon, which cannot carry headers: allow the session in the body there.
    const raw = h.startsWith('Bearer ') ? h.slice(7) : allowBody && typeof req.body?.session === 'string' ? req.body.session : '';
    const claims = raw ? verifyJwt(raw, cfg.appSecret) : null;
    if (!claims || claims.k !== 'sess' || claims.m !== m.id) throw new HttpError(401, 'bad_session', 'Your session expired. Please join again.');
    if (m.rt.banned.has(claims.id)) throw new HttpError(403, 'removed', 'You were removed from this meeting.');
    return claims;
  }

  /** For routes that are not under one meeting: the session says which meeting. */
  async function sessionAnywhere(req) {
    const h = String(req.get('authorization') || '');
    const claims = h.startsWith('Bearer ') ? verifyJwt(h.slice(7), cfg.appSecret) : null;
    const m = claims && claims.k === 'sess' ? await findMeeting(claims.m) : null;
    if (!m) throw new HttpError(401, 'bad_session', 'Your session expired. Please join again.');
    if (m.rt.banned.has(claims.id)) throw new HttpError(403, 'removed', 'You were removed from this meeting.');
    return { claims, m };
  }

  function hit(res, key, max, windowMs, message) {
    if (!limiter) return;
    const r = limiter.hit(key, max, windowMs);
    if (r.ok) return;
    res.setHeader('Retry-After', String(r.retryAfter));
    throw new HttpError(429, 'rate_limited', message, { retryAfter: r.retryAfter });
  }

  const rtcFor = (cred) => ({ token: cred.token, url: cred.url, rtc: cred.rtc || null });

  async function safeList(room) {
    try {
      return { list: await adapter.list(room), ok: true };
    } catch {
      return { list: [], ok: false };
    }
  }

  function purgePending(m) {
    const now = Date.now();
    for (const [id, p] of m.rt.pending) {
      if (now - p.since > PENDING_TTL_MS || (p.status === 'waiting' && now - p.lastPoll > PENDING_STALE_MS)) m.rt.pending.delete(id);
    }
  }

  async function joinResult(m, { identity, name, lang, role, invite = null }) {
    const room = m.id;
    const cred = await adapter.issue({ meeting: m, identity, name, role, lang, room });
    const session = signJwt(
      { k: 'sess', m: m.id, id: identity, n: name, r: role, l: lang, exp: Math.floor(Date.now() / 1000) + cfg.sessionTtlSec },
      cfg.appSecret,
    );
    let assigned = null;
    const gid = m.rt.assigned.get(identity);
    if (m.rt.breakoutOpen && gid) {
      const g = m.rt.groups.find((x) => x.id === gid);
      if (g) assigned = { id: g.id, name: g.name };
    }
    m.rt.names.set(identity, name);
    store.addLog(m, { k: 'join', id: identity, n: name, role });
    if (m.owner && data?.enabled) {
      if (m.keepLog !== false) note('meeting.addParticipant', { owner: m.owner, id: m.id, name });
      if (invite && role !== 'host') note('invite.join', { token: invite, meetingId: m.id, name, at: Date.now() });
    }
    return {
      status: 'ok',
      identity,
      role,
      name,
      lang,
      session,
      room,
      mode: cfg.mediaMode,
      assigned,
      ...rtcFor(cred),
      meeting: publicInfo(m, cfg),
    };
  }

  /* ---------- request log: one JSON line per API call ----------
     Writes the route pattern (never the real URL), method, status and time.
     No query string, body, headers, IP or meeting id is written. Health checks are skipped. */
  app.use('/api', (req, res, next) => {
    if (req.path === '/health') return next();
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const status = res.statusCode;
      log(JSON.stringify({
        t: new Date().toISOString(),
        level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
        msg: 'request',
        method: req.method,
        route: req.route ? req.route.path : 'unmatched',
        status,
        ms: Math.round(Number(process.hrtime.bigint() - started) / 1e5) / 10,
      }));
    });
    next();
  });

  /* ---------- public API ---------- */
  app.get('/api/health', (req, res) => {
    res.json({ ok: true, version: cfg.version, mode: cfg.mediaMode, provider: cfg.provider, uptimeSeconds: Math.round(process.uptime()) });
  });

  app.get('/api/config', (req, res) => {
    res.json({
      version: cfg.version,
      mode: cfg.mediaMode,
      provider: cfg.provider,
      capacity: adapter.capacity,
      features: { waitingRoom: true, password: true, breakouts: true, chat: true, reactions: true, screenShare: true },
      translate: {
        enabled: Boolean(translator?.enabled),
        provider: translator?.enabled ? translator.provider : null,
        maxChars: translator?.enabled ? translator.maxChars : 0,
      },
      assist: { enabled: Boolean(assist?.enabled) },
      apk: fs.existsSync(path.join(publicDir, 'talkworld.apk')),
      accounts: { enabled: Boolean(data?.enabled) },
    });
  });

  /* ---------- accounts, meeting history, admin ---------- */
  const accounts = createAccounts({
    cfg,
    data,
    hit,
    // meetings of a deleted or turned-off account that are running stop being linked to it
    onRevoke: (userId) => { for (const m of store.map.values()) if (m.owner === userId) m.owner = undefined; },
  });
  accounts.mount(app, { limit });

  /* ---------- translation (text only; needs a meeting session) ---------- */
  app.get('/api/translate/status', limit('tr-status', 60), async (req, res) => {
    if (!translator) return res.json({ enabled: false, provider: 'none' });
    const probe = req.query.probe === '1';
    const out = translator.status({ includeProbe: probe });
    if (probe && translator.enabled) {
      // Rate limited separately and cached for 30 minutes inside the translator, so this cannot burn the free quota.
      const lim = limiter?.hit(`tr-probe:${req.ip}`, 6, 60_000);
      if (lim && !lim.ok) throw new HttpError(429, 'rate_limited', 'Too many requests. Please wait a moment.', { retryAfter: lim.retryAfter });
      await translator.probe();
      return res.json(translator.status({ includeProbe: true }));
    }
    res.json(out);
  });

  app.post('/api/translate', limit('tr-ip', 600), async (req, res) => {
    if (!translator?.enabled) throw new HttpError(503, 'disabled', 'Translation is switched off on this server.');
    const { claims } = await sessionAnywhere(req);
    hit(res, `tr:${claims.m}:${claims.id}`, 90, 60_000, 'Too many translations at once. Please wait a moment.');
    const b = bodyOf(req);
    if (typeof b.text !== 'string') throw new HttpError(400, 'bad_request', 'There is no text to translate.');
    if (!normLang(b.to)) throw new HttpError(400, 'bad_request', 'Language codes look wrong.');
    if (b.from != null && !normLang(b.from, { allowAuto: true })) throw new HttpError(400, 'bad_request', 'Language codes look wrong.');
    try {
      const r = await translator.translate({ text: b.text, from: b.from, to: b.to });
      if (r.cached || r.same) res.setHeader('X-Translate-Cache', r.same ? 'same' : 'hit');
      res.json({ text: r.text, from: r.from, to: r.to, provider: r.provider, cached: r.cached, same: r.same });
    } catch (e) {
      if (e instanceof TranslateError) {
        if (e.extra?.retryAfter) res.setHeader('Retry-After', String(e.extra.retryAfter));
        throw new HttpError(e.status, e.code, e.message, e.extra);
      }
      throw e;
    }
  });

  /* ---------- AI helper: explain a message simply, or summarize the meeting (needs a meeting session) ---------- */
  app.post('/api/assist', limit('assist-ip', 60), async (req, res) => {
    if (!assist?.enabled) throw new HttpError(503, 'disabled', 'AI help is not switched on for this server.');
    const { claims, m } = await sessionAnywhere(req);
    const b = bodyOf(req);
    const task = b.task === 'explain' || b.task === 'summary' ? b.task : '';
    if (!task || typeof b.text !== 'string') throw new HttpError(400, 'bad_request', 'There is nothing for the AI to read.');
    const to = normLang(b.to || claims.l);
    if (!to) throw new HttpError(400, 'bad_request', 'Language codes look wrong.');
    const text = task === 'summary' ? cleanTranscript(b.text) : fit(cleanText(b.text, MAX_EXPLAIN), MAX_EXPLAIN);
    if (!text) throw new HttpError(400, 'bad_request', 'There is nothing for the AI to read.');
    if (task === 'explain') hit(res, `as-x:${m.id}:${claims.id}`, 8, 60_000, 'Too many AI requests at once. Please wait a moment.');
    else {
      hit(res, `as-s:${m.id}:${claims.id}`, 2, 10 * 60_000, 'You asked for a summary just now. Please wait a few minutes.');
      hit(res, `as-s:${m.id}`, 6, 60 * 60_000, 'This meeting has had enough summaries for now. Please try later.');
      // Everyone is told: the summary reads what was captioned and typed in the meeting.
      const rooms = [m.id, ...m.rt.groups.map((g) => groupRoom(m.id, g.id))];
      Promise.allSettled(rooms.map((r) => adapter.sendCtl(r, null, { type: 'notice', kind: 'summary', name: claims.n }))).catch(() => {});
    }
    const base = to.split('-')[0];
    try {
      res.json(await assist.run({ task, text, to: base === 'fil' ? 'tl' : base }));
    } catch (e) {
      if (!(e instanceof AssistError)) throw e;
      if (e.extra?.retryAfter) res.setHeader('Retry-After', String(e.extra.retryAfter));
      throw new HttpError(e.status, e.code, e.message, e.extra);
    }
  });

  app.post('/api/meetings', limit('create', cfg.createPerMin), async (req, res) => {
    const b = bodyOf(req);
    const title = cleanText(b.title, 80) || 'TalkWorld meeting';
    const hostName = cleanText(b.hostName, 40) || 'Host';
    let passSalt;
    let passHash;
    const pw = typeof b.password === 'string' ? b.password.trim() : '';
    if (pw) {
      if (pw.length > 64) throw new HttpError(400, 'bad_password', 'Password can be up to 64 characters.');
      const h = await hashPassword(pw);
      passSalt = h.salt;
      passHash = h.hash;
    }
    let scheduledFor = null;
    if (b.scheduledFor) {
      const t = Date.parse(String(b.scheduledFor));
      const now = Date.now();
      if (!Number.isFinite(t) || t < now - 86_400_000 || t > now + 365 * 86_400_000) {
        throw new HttpError(400, 'bad_date', 'Pick a date within the next year.');
      }
      scheduledFor = t;
    }
    // A signed-in host gets the meeting in their history. If the account service is down, the meeting is still made.
    const account = req.get('x-account-token') ? await accounts.accountOf(req).catch(() => null) : null;
    let id = newMeetingId();
    for (let i = 0; i < 5 && store.get(id); i++) id = newMeetingId();
    const hostKey = newToken(24);
    const m = store.create({
      id,
      title,
      hostName,
      hostKeyHash: sha256(hostKey),
      passSalt,
      passHash,
      waitingRoom: Boolean(b.waitingRoom),
      scheduledFor,
      createdAt: Date.now(),
      owner: account?.id,
    });
    // saved before the answer, so people who join next are added to it
    if (account) await note('meeting.upsert', { owner: account.id, id, title, createdAt: m.createdAt });
    keepRoom(m);
    res.status(201).json({ ...publicInfo(m, cfg), hostKey, link: `/m/${id}`, saved: Boolean(account) });
  });

  app.get('/api/meetings/:id', limit('info', 120), async (req, res) => {
    const m = await meetingOf(req);
    const invite = inviteOf(req.query.i);
    const mine = await isOwner(req, m);
    if (invite && !mine && m.owner && data?.enabled) note('invite.open', { token: invite, meetingId: m.id, at: Date.now() });
    res.json(mine ? { ...publicInfo(m, cfg), mine } : publicInfo(m, cfg));
  });

  /* ---------- tracked invitations (only the signed-in person who made the meeting) ---------- */
  async function ownedMeeting(req) {
    const user = await accounts.requireAccount(req);
    const m = await meetingOf(req);
    if (m.owner !== user.id) throw new HttpError(403, 'not_owner', 'Only the person who made this meeting can track invitations.');
    return { user, m };
  }
  const inviteJson = (m, r) => ({
    link: `/m/${m.id}?i=${r.token}`,
    label: r.label,
    createdAt: r.created_at,
    openedAt: r.opened_at || null,
    joinedAt: r.joined_at || null,
    joinedName: r.joined_name || '',
  });
  const dataError = (e) => (e?.code === 'limit'
    ? new HttpError(409, 'invite_limit', 'This meeting already has 100 invitations.')
    : new HttpError(503, 'unavailable', 'The account service is not answering. Please try again in a moment.'));

  app.get('/api/meetings/:id/invites', limit('invites', 120), async (req, res) => {
    const { user, m } = await ownedMeeting(req);
    let r;
    try { r = await data.call('invite.list', { owner: user.id, meetingId: m.id }); } catch (e) { throw dataError(e); }
    res.json({ invites: r.invites.map((x) => inviteJson(m, x)) });
  });

  app.post('/api/meetings/:id/invites', limit('invites', 60), async (req, res) => {
    const { user, m } = await ownedMeeting(req);
    hit(res, `inv:${user.id}`, 60, 3600_000, 'Too many invitations at once. Please wait a while.');
    const label = cleanText(bodyOf(req).label, 60) || 'Guest';
    const token = newToken(12);
    const at = Date.now();
    try { await data.call('invite.create', { token, owner: user.id, meetingId: m.id, label, at }); } catch (e) { throw dataError(e); }
    res.status(201).json({ invite: inviteJson(m, { token, label, created_at: at }) });
  });

  app.post('/api/meetings/:id/join', limit('join', 40), async (req, res) => {
    const m = await meetingOf(req);
    const b = bodyOf(req);
    if (m.ended) throw new HttpError(410, 'ended', 'This meeting has ended.');
    purgePending(m);

    // A person who was waiting is polling for the host's answer.
    if (typeof b.requestId === 'string' && b.requestId) {
      const p = m.rt.pending.get(b.requestId);
      if (!p) throw new HttpError(404, 'request_gone', 'Your request expired. Please try joining again.');
      p.lastPoll = Date.now();
      if (p.status === 'waiting') return res.json({ status: 'waiting' });
      m.rt.pending.delete(b.requestId);
      if (p.status === 'denied') throw new HttpError(403, 'denied', 'The host did not let you in.');
      return res.json(await joinResult(m, { identity: p.identity, name: p.name, lang: p.lang, role: 'guest', invite: p.invite }));
    }

    const name = cleanText(b.name, 40);
    if (!name) throw new HttpError(400, 'name_required', 'Please enter your name.');
    const lang = cleanLang(b.lang);
    let isHost = isHostKey(m, typeof b.hostKey === 'string' ? b.hostKey : '');
    // only when the page asks to host: the owner can also join their own meeting as a guest
    const newDevice = !isHost && b.asOwner === true && await isOwner(req, m);
    if (newDevice) isHost = true;

    if (!isHost) {
      if (m.locked) throw new HttpError(423, 'locked', 'The host has locked this meeting.');
      if (m.passHash) {
        const pw = typeof b.password === 'string' ? b.password : '';
        if (!pw) throw new HttpError(401, 'password_required', 'This meeting needs a password.');
        if (pw.length > 64 || !(await verifyPassword(pw, m.passSalt, m.passHash))) {
          throw new HttpError(401, 'password_wrong', 'That password is not correct.');
        }
      }
    }

    const count = await adapter.count(m.id);
    if (count >= adapter.capacity) {
      throw new HttpError(409, 'full', `This meeting is full (${adapter.capacity} people).`);
    }

    if (!isHost && m.waitingRoom) {
      if (m.rt.pending.size >= PENDING_MAX) throw new HttpError(429, 'waiting_full', 'Too many people are waiting. Try again soon.');
      const requestId = newToken(12);
      m.rt.pending.set(requestId, {
        requestId, identity: newIdentity('guest'), name, lang, since: Date.now(), lastPoll: Date.now(), status: 'waiting', invite: inviteOf(b.invite),
      });
      return res.json({ status: 'waiting', requestId });
    }

    const out = await joinResult(m, { identity: newIdentity(isHost ? 'host' : 'guest'), name, lang, role: isHost ? 'host' : 'guest', invite: inviteOf(b.invite) });
    res.json(newDevice ? { ...out, hostKey: ownerKey(m) } : out);
  });

  // A fresh room token for the main room or an assigned group (needs a session).
  app.post('/api/meetings/:id/token', limit('token', 60), async (req, res) => {
    const m = await meetingOf(req);
    if (m.ended) throw new HttpError(410, 'ended', 'This meeting has ended.');
    const claims = sessionOf(req, m);
    const gid = cleanId(bodyOf(req).group);
    let room = m.id;
    let group = null;
    if (gid) {
      group = m.rt.groups.find((g) => g.id === gid);
      if (!group) throw new HttpError(404, 'no_group', 'That group does not exist.');
      const allowed = claims.r === 'host' || (m.rt.breakoutOpen && m.rt.assigned.get(claims.id) === gid);
      if (!allowed) throw new HttpError(403, 'not_assigned', 'You are not in that group.');
      room = groupRoom(m.id, gid);
    }
    const cred = await adapter.issue({ meeting: m, identity: claims.id, name: claims.n, role: claims.r, lang: claims.l, room });
    res.json({ room, group: group ? { id: group.id, name: group.name } : null, ...rtcFor(cred) });
  });

  // The meeting record. People report their own actions; the server fixes WHO did it from their signed session,
  // so nobody can write a line in someone else's name. Private message text is never accepted or stored.
  app.post('/api/meetings/:id/log', limit('log', 300), async (req, res) => {
    const m = await meetingOf(req);
    const claims = sessionOf(req, m, { allowBody: true });
    const b = bodyOf(req);
    const base = { id: claims.id, n: claims.n };
    const lastOf = () => { for (let i = m.rt.log.length - 1; i >= 0; i--) if (m.rt.log[i].id === claims.id) return m.rt.log[i]; return null; };
    let kept = false;
    if (b.type === 'chat') {
      const text = cleanText(b.text, 500);
      if (text) kept = store.addLog(m, { ...base, k: 'chat', text, g: m.rt.breakoutOpen ? m.rt.assigned.get(claims.id) || null : null });
    } else if (b.type === 'dm') {
      const to = cleanId(b.to);
      if (to && to !== claims.id) {
        const len = Math.max(0, Math.min(2000, Math.floor(Number(b.len)) || 0));
        kept = store.addLog(m, { ...base, k: 'dm', to, tn: m.rt.names.get(to) || '', len });
      }
    } else if (b.type === 'leave') {
      const last = lastOf();
      if (!last || last.k !== 'leave') kept = store.addLog(m, { ...base, k: 'leave' });
    } else {
      throw new HttpError(400, 'bad_request', 'Unknown record type.');
    }
    res.json({ ok: true, kept });
  });

  /* ---------- voice messages and shared files (memory only, gone when the meeting ends) ---------- */
  const rawFile = express.raw({ type: 'application/octet-stream', limit: files.limits.maxFile });
  // who is sending is checked before a single byte of the file is read
  app.post('/api/meetings/:id/files', limit('file', 60), async (req, res, next) => {
    const m = await meetingOf(req);
    if (m.ended) throw new HttpError(410, 'ended', 'This meeting has ended.');
    req.claims = sessionOf(req, m);
    req.meeting = m;
    hit(res, `file:${m.id}:${req.claims.id}`, 20, 60_000, 'Too many files at once. Try again in a minute.');
    next();
  }, rawFile, (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'empty', 'That file is empty.');
    let name = '';
    try { name = decodeURIComponent(String(req.get('x-file-name') || '')); } catch { /* unreadable name */ }
    name = cleanText(name.replace(/[\\/]+/g, '_'), 80) || 'file';
    const to = cleanId(req.get('x-file-to'));
    const file = files.add(req.meeting.id, { name, from: req.claims.id, to, data: req.body });
    if (!file) throw new HttpError(503, 'busy', 'The server has no room for more files right now. Try a smaller one later.');
    res.json({ id: file.id, name: file.name, size: file.data.length });
  });

  app.get('/api/meetings/:id/files/:fid', limit('file-get', 300), async (req, res) => {
    const m = await meetingOf(req);
    const claims = sessionOf(req, m);
    const f = files.get(m.id, String(req.params.fid));
    // a private file is only for the two people it is between
    if (!f || (f.to && claims.id !== f.to && claims.id !== f.from)) throw new HttpError(404, 'file_gone', 'This file is no longer available.');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(f.name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16)));
    res.send(f.data);
  });

  /* ---------- host API ---------- */
  const host = express.Router({ mergeParams: true });
  app.use('/api/meetings/:id/host', limit('host', 180), async (req, res, next) => {
    try {
      req.meeting = await meetingOf(req);
      requireHost(req, req.meeting);
      next();
    } catch (e) {
      next(e);
    }
  }, host);

  async function everyone(m) {
    const rooms = [{ gid: null, room: m.id }, ...m.rt.groups.map((g) => ({ gid: g.id, room: groupRoom(m.id, g.id) }))];
    const results = await Promise.all(rooms.map(async (r) => ({ ...r, ...(await safeList(r.room)) })));
    const people = [];
    let ok = true;
    for (const r of results) {
      if (!r.ok) ok = false;
      for (const p of r.list) people.push({ ...p, where: r.gid, group: m.rt.assigned.get(p.identity) || null });
    }
    return { people, ok };
  }

  async function stateOf(m) {
    purgePending(m);
    const { people, ok } = await everyone(m);
    return {
      meeting: publicInfo(m, cfg),
      pending: [...m.rt.pending.values()].filter((p) => p.status === 'waiting').map((p) => ({
        requestId: p.requestId, name: p.name, lang: p.lang, since: p.since,
      })),
      participants: people,
      groups: m.rt.groups.map((g) => ({
        id: g.id,
        name: g.name,
        members: [...m.rt.assigned.entries()].filter(([, v]) => v === g.id).map(([k]) => k),
      })),
      breakoutOpen: m.rt.breakoutOpen,
      mediaOk: ok,
    };
  }

  async function pushToGroup(m, person, gid) {
    const g = m.rt.groups.find((x) => x.id === gid);
    if (!g) return;
    const room = groupRoom(m.id, g.id);
    const cred = await adapter.issue({
      meeting: m, identity: person.identity, name: person.name, role: person.role, lang: person.lang, room,
    });
    await adapter.sendCtl(person.where ? groupRoom(m.id, person.where) : m.id, person.identity, {
      type: 'breakout', group: { id: g.id, name: g.name }, room, ...rtcFor(cred),
    });
  }

  async function recall(m) {
    if (m.rt.breakoutOpen) store.addLog(m, { k: 'note', text: 'Everyone was brought back to the main room.' });
    if (m.rt.breakoutTimer) clearTimeout(m.rt.breakoutTimer);
    m.rt.breakoutTimer = null;
    m.rt.breakoutOpen = false;
    await Promise.allSettled(m.rt.groups.map((g) => adapter.sendCtl(groupRoom(m.id, g.id), null, { type: 'recall' })));
  }

  host.get('/state', async (req, res) => {
    res.json(await stateOf(req.meeting));
  });

  host.post('/admit', (req, res) => {
    const m = req.meeting;
    const b = bodyOf(req);
    const p = m.rt.pending.get(String(b.requestId || ''));
    if (!p) throw new HttpError(404, 'request_gone', 'That request is no longer waiting.');
    p.status = b.allow === false ? 'denied' : 'admitted';
    res.json({ ok: true });
  });

  host.get('/log', (req, res) => {
    const m = req.meeting;
    res.json({ meeting: publicInfo(m, cfg), startedAt: m.createdAt, now: Date.now(), events: m.rt.log });
  });

  host.post('/settings', async (req, res) => {
    const m = req.meeting;
    const b = bodyOf(req);
    if (typeof b.locked === 'boolean') m.locked = b.locked;
    if (typeof b.waitingRoom === 'boolean') m.waitingRoom = b.waitingRoom;
    let policyChanged = false;
    if (b.recordPolicy === 'host' || b.recordPolicy === 'everyone') { policyChanged ||= m.recordPolicy !== b.recordPolicy; m.recordPolicy = b.recordPolicy; }
    if (typeof b.keepLog === 'boolean') { policyChanged ||= (m.keepLog !== false) !== b.keepLog; m.keepLog = b.keepLog; }
    store.save();
    keepRoom(m);
    if (policyChanged) {
      const info = publicInfo(m, cfg);
      const rooms = [m.id, ...m.rt.groups.map((g) => groupRoom(m.id, g.id))];
      await Promise.allSettled(rooms.map((r) => adapter.sendCtl(r, null, { type: 'policy', recordPolicy: info.recordPolicy, keepLog: info.keepLog })));
    }
    res.json({ ok: true, locked: m.locked, waitingRoom: m.waitingRoom, recordPolicy: m.recordPolicy === 'everyone' ? 'everyone' : 'host', keepLog: m.keepLog !== false });
  });

  host.post('/mute', async (req, res) => {
    const m = req.meeting;
    const b = bodyOf(req);
    const { people } = await everyone(m);
    let targets;
    if (b.all) targets = people.filter((p) => p.role !== 'host');
    else {
      const id = cleanId(b.identity);
      targets = people.filter((p) => p.identity === id);
      if (!targets.length) throw new HttpError(404, 'not_here', 'That person is not in the meeting.');
    }
    const roomOf = (p) => (p.where ? groupRoom(m.id, p.where) : m.id);
    const results = await Promise.allSettled(targets.map((p) => adapter.mute(roomOf(p), p.identity)));
    res.json({ ok: true, muted: results.filter((r) => r.status === 'fulfilled').length });
  });

  host.post('/remove', async (req, res) => {
    const m = req.meeting;
    const id = cleanId(bodyOf(req).identity);
    if (!id) throw new HttpError(400, 'bad_request', 'Who should be removed?');
    if (isHostIdentity(id)) throw new HttpError(400, 'cannot_remove_host', 'You cannot remove a host.');
    m.rt.banned.add(id);
    m.rt.assigned.delete(id);
    store.addLog(m, { k: 'leave', id, n: m.rt.names.get(id) || '' });
    const rooms = [m.id, ...m.rt.groups.map((g) => groupRoom(m.id, g.id))];
    await Promise.allSettled(rooms.map((r) => adapter.remove(r, id)));
    res.json({ ok: true });
  });

  host.post('/end', async (req, res) => {
    const m = req.meeting;
    m.ended = true;
    m.endedAt = Date.now();
    files.removeMeeting(m.id);
    if (m.rt.breakoutTimer) clearTimeout(m.rt.breakoutTimer);
    store.addLog(m, { k: 'note', text: 'The host ended the meeting for everyone.' });
    store.save();
    keepRoom(m);
    if (m.owner && data?.enabled) note('meeting.end', { owner: m.owner, id: m.id, at: m.endedAt });
    const rooms = [m.id, ...m.rt.groups.map((g) => groupRoom(m.id, g.id))];
    await Promise.allSettled(rooms.map((r) => adapter.endRoom(r)));
    res.json({ ok: true });
  });

  host.post('/groups', async (req, res) => {
    const m = req.meeting;
    const b = bodyOf(req);
    if (m.rt.breakoutOpen) throw new HttpError(409, 'breakout_open', 'Bring everyone back to the main room before changing groups.');
    const n = Math.floor(Number(b.count));
    if (!Number.isFinite(n) || n < 1 || n > 10) throw new HttpError(400, 'bad_count', 'Choose between 1 and 10 groups.');
    const names = Array.isArray(b.names) ? b.names : [];
    m.rt.groups = Array.from({ length: n }, (_, i) => ({
      id: `g${i + 1}`,
      name: cleanText(names[i], 30) || `Group ${i + 1}`,
    }));
    m.rt.assigned.clear();
    if (b.assign !== 'none') {
      const { people } = await everyone(m);
      const guests = people.filter((p) => p.role !== 'host').sort((a, c) => a.name.localeCompare(c.name) || a.identity.localeCompare(c.identity));
      guests.forEach((p, i) => m.rt.assigned.set(p.identity, m.rt.groups[i % n].id));
    }
    res.json(await stateOf(m));
  });

  host.post('/assign', async (req, res) => {
    const m = req.meeting;
    const b = bodyOf(req);
    const id = cleanId(b.identity);
    const gid = b.group ? cleanId(b.group) : null;
    if (!id) throw new HttpError(400, 'bad_request', 'Who should be moved?');
    if (isHostIdentity(id)) throw new HttpError(400, 'cannot_assign_host', 'Hosts stay free to visit any group.');
    if (gid && !m.rt.groups.some((g) => g.id === gid)) throw new HttpError(404, 'no_group', 'That group does not exist.');
    if (gid) m.rt.assigned.set(id, gid);
    else m.rt.assigned.delete(id);
    if (m.rt.breakoutOpen) {
      const { people } = await everyone(m);
      const p = people.find((x) => x.identity === id);
      if (p) {
        if (gid && p.where !== gid) await pushToGroup(m, p, gid).catch(() => {});
        if (!gid && p.where) await adapter.sendCtl(groupRoom(m.id, p.where), id, { type: 'recall' }).catch(() => {});
      }
    }
    res.json(await stateOf(m));
  });

  host.post('/clear-groups', (req, res) => {
    const m = req.meeting;
    if (m.rt.breakoutOpen) throw new HttpError(409, 'breakout_open', 'Bring everyone back to the main room first.');
    m.rt.groups = [];
    m.rt.assigned.clear();
    res.json({ ok: true });
  });

  host.post('/breakout/open', async (req, res) => {
    const m = req.meeting;
    const b = bodyOf(req);
    if (!m.rt.groups.length) throw new HttpError(400, 'no_groups', 'Create groups first.');
    const { people } = await everyone(m);
    const movers = people.filter((p) => p.role !== 'host' && m.rt.assigned.get(p.identity));
    m.rt.breakoutOpen = true;
    for (const p of movers) {
      const g = m.rt.groups.find((x) => x.id === m.rt.assigned.get(p.identity));
      store.addLog(m, { k: 'move', id: p.identity, n: p.name, text: g ? g.name : '' });
    }
    const results = await Promise.allSettled(movers.map((p) => pushToGroup(m, p, m.rt.assigned.get(p.identity))));
    const mins = Math.floor(Number(b.minutes));
    if (m.rt.breakoutTimer) clearTimeout(m.rt.breakoutTimer);
    m.rt.breakoutTimer = null;
    if (Number.isFinite(mins) && mins >= 1 && mins <= 180) {
      m.rt.breakoutTimer = setTimeout(() => {
        recall(m).catch(() => {});
      }, mins * 60_000);
      m.rt.breakoutTimer.unref?.();
    }
    res.json({ ok: true, moved: results.filter((r) => r.status === 'fulfilled').length });
  });

  host.post('/breakout/recall', async (req, res) => {
    await recall(req.meeting);
    res.json({ ok: true });
  });

  host.post('/broadcast', async (req, res) => {
    const m = req.meeting;
    const text = cleanText(bodyOf(req).text, 300);
    if (!text) throw new HttpError(400, 'empty', 'Write a message first.');
    const msg = { type: 'broadcast', text, from: m.hostName };
    const rooms = [m.id, ...m.rt.groups.map((g) => groupRoom(m.id, g.id))];
    await Promise.allSettled(rooms.map((r) => adapter.sendCtl(r, null, msg)));
    res.json({ ok: true });
  });

  /* ---------- static pages ---------- */
  const vendor = (route, file) => {
    app.get(route, (req, res, next) => {
      const f = path.join(ROOT, 'node_modules', file);
      if (!fs.existsSync(f)) return next();
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.type('js').sendFile(f);
    });
  };
  vendor('/vendor/livekit-client.umd.js', 'livekit-client/dist/livekit-client.umd.js');
  vendor('/vendor/qrcode.js', 'qrcode-generator/dist/qrcode.js');

  // Lets the Android app open our own links full screen (Digital Asset Links).
  app.get('/.well-known/assetlinks.json', (req, res) => res.sendFile(path.join(publicDir, 'assetlinks.json')));
  app.use(express.static(publicDir, { index: false, maxAge: '10m', etag: true }));
  app.get('/', (req, res) => res.sendFile(path.join(publicDir, 'index.html')));
  app.get(['/meet', '/m/:id'], (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(publicDir, 'meet.html'));
  });

  app.use('/api', (req, res, next) => next(new HttpError(404, 'not_found', 'Unknown API route.')));
  app.use((req, res) => res.status(404).type('text').send('Not found'));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, ...err.extra } });
    }
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'bad_json', message: 'Request was not valid JSON.' } });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: { code: 'too_large', message: 'Request is too large.' } });
    console.error('[server error]', err);
    res.status(500).json({ error: { code: 'server_error', message: 'Something went wrong on our side. Please try again.' } });
  });

  return app;
}
