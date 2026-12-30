import path from 'node:path';
import fs from 'node:fs';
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

export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const groupRoom = (meetingId, gid) => `${meetingId}__${gid}`;
const PENDING_MAX = 50;
const PENDING_TTL_MS = 15 * 60_000;
const PENDING_STALE_MS = 60_000;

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
  };
}

export function createApp({
  cfg, store, adapter, limiter, translator = null, assist = null, publicDir = path.join(ROOT, 'public'),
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
  function meetingOf(req) {
    const id = cleanId(req.params.id);
    const m = id ? store.get(id) : null;
    if (!m) throw new HttpError(404, 'not_found', 'Meeting not found. Check the link or ask the host for a new one.');
    return m;
  }

  function requireHost(req, m) {
    const key = String(req.get('x-host-key') || '');
    if (!key || key.length > 128 || !safeEqual(sha256(key), m.hostKeyHash)) {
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
  function sessionAnywhere(req) {
    const h = String(req.get('authorization') || '');
    const claims = h.startsWith('Bearer ') ? verifyJwt(h.slice(7), cfg.appSecret) : null;
    const m = claims && claims.k === 'sess' ? store.get(claims.m) : null;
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

  async function joinResult(m, { identity, name, lang, role }) {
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
    });
  });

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
    const { claims } = sessionAnywhere(req);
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
    const { claims, m } = sessionAnywhere(req);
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
    });
    res.status(201).json({ ...publicInfo(m, cfg), hostKey, link: `/m/${id}` });
  });

  app.get('/api/meetings/:id', limit('info', 120), (req, res) => {
    res.json(publicInfo(meetingOf(req), cfg));
  });

  app.post('/api/meetings/:id/join', limit('join', 40), async (req, res) => {
    const m = meetingOf(req);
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
      return res.json(await joinResult(m, { identity: p.identity, name: p.name, lang: p.lang, role: 'guest' }));
    }

    const name = cleanText(b.name, 40);
    if (!name) throw new HttpError(400, 'name_required', 'Please enter your name.');
    const lang = cleanLang(b.lang);
    const key = typeof b.hostKey === 'string' ? b.hostKey : '';
    const isHost = Boolean(key) && key.length <= 128 && safeEqual(sha256(key), m.hostKeyHash);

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
        requestId, identity: newIdentity('guest'), name, lang, since: Date.now(), lastPoll: Date.now(), status: 'waiting',
      });
      return res.json({ status: 'waiting', requestId });
    }

    res.json(await joinResult(m, { identity: newIdentity(isHost ? 'host' : 'guest'), name, lang, role: isHost ? 'host' : 'guest' }));
  });

  // A fresh room token for the main room or an assigned group (needs a session).
  app.post('/api/meetings/:id/token', limit('token', 60), async (req, res) => {
    const m = meetingOf(req);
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
  app.post('/api/meetings/:id/log', limit('log', 300), (req, res) => {
    const m = meetingOf(req);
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

  /* ---------- host API ---------- */
  const host = express.Router({ mergeParams: true });
  app.use('/api/meetings/:id/host', limit('host', 180), (req, res, next) => {
    try {
      req.meeting = meetingOf(req);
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
    if (m.rt.breakoutTimer) clearTimeout(m.rt.breakoutTimer);
    store.addLog(m, { k: 'note', text: 'The host ended the meeting for everyone.' });
    store.save();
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
