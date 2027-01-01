/* TalkWorld AI - backends.
 * ApiBackend  : talks to the TalkWorld server (normal use).
 * LocalBackend: a tiny "server in the browser" for the standalone demo file.
 *               The host's tab acts as the server; other tabs of the same
 *               browser reach it over BroadcastChannel.
 * Both expose exactly the same methods.
 */
(function (global) {
  'use strict';
  const TW = global.TW;

  class ApiError extends Error {
    constructor(code, message, status = 0, extra = {}) {
      super(message);
      this.name = 'ApiError';
      this.code = code;
      this.status = status;
      this.extra = extra;
    }
  }
  TW.ApiError = ApiError;

  const HOST_ROUTES = {
    state: ['GET', 'state'],
    admit: ['POST', 'admit'],
    settings: ['POST', 'settings'],
    mute: ['POST', 'mute'],
    remove: ['POST', 'remove'],
    end: ['POST', 'end'],
    groups: ['POST', 'groups'],
    assign: ['POST', 'assign'],
    clearGroups: ['POST', 'clear-groups'],
    breakoutOpen: ['POST', 'breakout/open'],
    breakoutRecall: ['POST', 'breakout/recall'],
    broadcast: ['POST', 'broadcast'],
    log: ['GET', 'log'],
  };

  /* ====================================================================== */
  class ApiBackend {
    constructor(base = '') {
      this.base = base;
      this.mode = 'server';
    }

    async request(method, path, { body, headers = {}, timeout = 12000 } = {}) {
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), timeout) : null;
      let res;
      try {
        res = await fetch(this.base + path, {
          method,
          headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: ctl ? ctl.signal : undefined,
          credentials: 'omit',
          cache: 'no-store',
        });
      } catch (e) {
        throw new ApiError('network', e && e.name === 'AbortError'
          ? 'The server took too long to answer. Please try again.'
          : 'Cannot reach the server. Check your internet connection.', 0);
      } finally {
        if (timer) clearTimeout(timer);
      }
      let data = null;
      try { data = await res.json(); } catch { /* not JSON (for example a proxy error page) */ }
      if (!res.ok) {
        const err = (data && data.error) || {};
        throw new ApiError(
          err.code || 'http_' + res.status,
          err.message || (res.status >= 500 ? 'The server had a problem. Please try again in a moment.' : 'The request failed (' + res.status + ').'),
          res.status,
          err,
        );
      }
      return data;
    }

    config() { return this.request('GET', '/api/config'); }
    // a signed-in person is told apart by the account header (history, invitations, hosting from another device)
    account() { return TW.account ? TW.account.headers() : {}; }
    create(opts) { return this.request('POST', '/api/meetings', { body: opts, headers: this.account() }); }
    info(id, invite) {
      return this.request('GET', '/api/meetings/' + encodeURIComponent(id) + (invite ? '?i=' + encodeURIComponent(invite) : ''), { headers: this.account() });
    }
    join(id, body) { return this.request('POST', '/api/meetings/' + encodeURIComponent(id) + '/join', { body, headers: this.account() }); }
    token(id, session, group) {
      return this.request('POST', '/api/meetings/' + encodeURIComponent(id) + '/token', {
        body: group ? { group } : {},
        headers: { authorization: 'Bearer ' + session },
      });
    }

    /** Send one voice message or file to the meeting. Resolves with { id, name, size }. */
    async upload(id, session, blob, { name, to }) {
      let res;
      try {
        res = await fetch(this.base + '/api/meetings/' + encodeURIComponent(id) + '/files', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + session, 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), ...(to ? { 'x-file-to': to } : {}) },
          body: blob, credentials: 'omit', cache: 'no-store',
        });
      } catch {
        throw new ApiError('network', 'Cannot reach the server. Check your internet connection.', 0);
      }
      let data = null;
      try { data = await res.json(); } catch { /* not JSON */ }
      if (!res.ok || !data) {
        const err = (data && data.error) || {};
        throw new ApiError(err.code || 'http_' + res.status, err.message || 'The request failed (' + res.status + ').', res.status, err);
      }
      return data;
    }

    /** The bytes of a voice message or file, typed as what the caller expects it to be. */
    async download(id, session, fileId, type) {
      let res;
      try {
        res = await fetch(this.base + '/api/meetings/' + encodeURIComponent(id) + '/files/' + encodeURIComponent(fileId), { headers: { authorization: 'Bearer ' + session }, credentials: 'omit', cache: 'no-store' });
      } catch {
        throw new ApiError('network', 'Cannot reach the server. Check your internet connection.', 0);
      }
      if (!res.ok) throw new ApiError('file_gone', 'This file is no longer available.', res.status);
      return new Blob([await res.arrayBuffer()], { type });
    }

    /** Translate one short text for me (text only). The server knows who I am from my session. */
    translate(id, session, body) {
      return this.request('POST', '/api/translate', { body, headers: { authorization: 'Bearer ' + session }, timeout: 12000 });
    }

    // The AI helper (explain, summary). The session says which meeting.
    assist(id, session, body) {
      return this.request('POST', '/api/assist', { body, headers: { authorization: 'Bearer ' + session }, timeout: 30000 });
    }

    /** Tell the meeting record what I just did (my own actions only; the server knows who I am from my session). */
    log(id, session, body) {
      return this.request('POST', '/api/meetings/' + encodeURIComponent(id) + '/log', { body, headers: { authorization: 'Bearer ' + session }, timeout: 8000 });
    }

    /** Same, for a page that is closing: a beacon survives the tab being closed. Returns false if it could not be queued. */
    beacon(id, session, body) {
      try {
        if (typeof navigator.sendBeacon !== 'function') return false;
        const blob = new Blob([JSON.stringify({ ...body, session })], { type: 'application/json' });
        return navigator.sendBeacon(this.base + '/api/meetings/' + encodeURIComponent(id) + '/log', blob);
      } catch { return false; }
    }

    host(id, hostKey) {
      const api = {};
      for (const [name, [method, path]] of Object.entries(HOST_ROUTES)) {
        api[name] = (body) => this.request(method, '/api/meetings/' + encodeURIComponent(id) + '/host/' + path, {
          body: method === 'GET' ? undefined : body || {},
          headers: { 'x-host-key': hostKey },
        });
      }
      return api;
    }
  }

  /* ====================================================================== */
  const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const MEETING_TTL = 48 * 3600 * 1000;
  const MESH_MAX = 6;
  const LOG_MAX = 3000;

  async function sha(text) {
    try {
      if (global.crypto && global.crypto.subtle) {
        const buf = await global.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
      }
    } catch { /* fall back below */ }
    let a = 0x811c9dc5;
    let b = 0x1b873593;
    for (const ch of text) { a = Math.imul(a ^ ch.codePointAt(0), 16777619) >>> 0; b = Math.imul(b + ch.codePointAt(0), 2246822519) >>> 0; }
    return 'x' + a.toString(16) + b.toString(16);
  }

  function randomCode() {
    const buf = new Uint8Array(6);
    global.crypto.getRandomValues(buf);
    return 'TW-' + [...buf].map((b) => ALPHA[b % ALPHA.length]).join('');
  }

  const cleanText = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, '').trim().slice(0, max);
  const cleanId = (v) => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(v) ? v : '');
  const groupRoom = (id, gid) => id + '__' + gid;

  class LocalBackend {
    constructor() {
      if (!TW.env.bc) throw new ApiError('no_bc', 'This window cannot run the demo. Open the file in a normal browser tab (double-click it).');
      this.mode = 'local';
      this.owned = new Map(); // id -> { rec, rt }
      this.observers = new Map();
      this.sessions = new Map();
      this.calls = new Map();
      this.rpc = new BroadcastChannel('tw-local-rpc');
      this.rpc.onmessage = (ev) => this._onRpc(ev.data);
    }

    /* ---- storage of meeting records (shared by tabs of this browser) ---- */
    _records() {
      const all = TW.store.get('local.meetings', {}) || {};
      const now = Date.now();
      for (const [k, v] of Object.entries(all)) if (!v || now - v.createdAt > MEETING_TTL) delete all[k];
      return all;
    }
    _record(id) { return this._records()[id] || null; }
    _saveRecord(rec) { const all = this._records(); all[rec.id] = rec; TW.store.set('local.meetings', all); }

    /* the meeting record of the demo lives in this browser, next to the meeting itself */
    _loadLog(id) { const v = TW.store.get('local.log.' + id, []); return Array.isArray(v) ? v : []; }
    _addLog(o, ev) {
      if (o.rec.keepLog === false) return false;
      const log = o.rt.log;
      log.push({ t: Date.now(), ...ev });
      if (log.length > LOG_MAX) log.splice(0, log.length - LOG_MAX);
      clearTimeout(o.rt.logTimer);
      o.rt.logTimer = setTimeout(() => TW.store.set('local.log.' + o.rec.id, log), 1500);
      return true;
    }

    _claim(rec) {
      const owned = {
        rec,
        rt: { pending: new Map(), banned: new Set(), groups: [], assigned: new Map(), breakoutOpen: false, breakoutTimer: null, locked: false, ended: false, log: this._loadLog(rec.id), names: new Map() },
      };
      this.owned.set(rec.id, owned);
      return owned;
    }

    _obs(room) {
      let o = this.observers.get(room);
      if (!o) { o = new TW.BcObserver(room); this.observers.set(room, o); }
      return o;
    }

    _publicInfo(o) {
      const { rec, rt } = o;
      return {
        id: rec.id, title: rec.title, hostName: rec.hostName, hasPassword: Boolean(rec.passHash), waitingRoom: Boolean(rec.waitingRoom),
        locked: rt.locked, ended: rt.ended, scheduledFor: rec.scheduledFor || null, mode: 'local',
        recordPolicy: rec.recordPolicy === 'everyone' ? 'everyone' : 'host', keepLog: rec.keepLog !== false,
      };
    }

    /* ---- RPC between tabs ---- */
    _onRpc(m) {
      if (!m) return;
      if (m.t === 'req' && this.owned.has(m.meeting)) {
        this._handle(m.method, m.meeting, m.args || {}).then(
          (data) => this.rpc.postMessage({ t: 'res', id: m.id, ok: true, data }),
          (e) => this.rpc.postMessage({ t: 'res', id: m.id, ok: false, error: { code: e.code || 'error', message: e.message, status: e.status || 400 } }),
        );
      } else if (m.t === 'res') {
        const c = this.calls.get(m.id);
        if (!c) return;
        this.calls.delete(m.id);
        clearTimeout(c.timer);
        if (m.ok) c.resolve(m.data); else c.reject(new ApiError(m.error.code, m.error.message, m.error.status));
      }
    }

    _remote(method, meeting, args, timeoutMs = 1200) {
      return new Promise((resolve, reject) => {
        const id = TW.uid(10);
        const timer = setTimeout(() => { this.calls.delete(id); reject(Object.assign(new Error('timeout'), { timeout: true })); }, timeoutMs);
        this.calls.set(id, { resolve, reject, timer });
        this.rpc.postMessage({ t: 'req', id, meeting, method, args });
      });
    }

    async _route(method, id, args = {}) {
      id = cleanId(id);
      if (!id) throw new ApiError('not_found', 'Meeting not found. Check the link.', 404);
      if (this.owned.has(id)) return this._handle(method, id, args);
      try {
        return await this._remote(method, id, args);
      } catch (e) {
        if (!e.timeout) throw e;
      }
      // Nobody answered. The host may be reloading: let the host's own browser take over.
      const rec = this._record(id);
      if (rec && args.hostKey && (await sha(args.hostKey)) === rec.hostKeyHash) {
        this._claim(rec);
        return this._handle(method, id, args);
      }
      if (rec) throw new ApiError('host_offline', 'The host’s tab is not open. In this demo the host must keep their tab open.', 404);
      throw new ApiError('not_found', 'Meeting not found. In the demo, links only work in the same browser as the host.', 404);
    }

    /* ---- public API (same shape as ApiBackend) ---- */
    async config() {
      return { version: 'demo', mode: 'local', provider: null, capacity: MESH_MAX, features: {}, translate: { enabled: false, provider: null, maxChars: 0 } };
    }

    async create(opts = {}) {
      const title = cleanText(opts.title, 80) || 'TalkWorld meeting';
      const hostName = cleanText(opts.hostName, 40) || 'Host';
      const pw = typeof opts.password === 'string' ? opts.password.trim() : '';
      if (pw.length > 64) throw new ApiError('bad_password', 'Password can be up to 64 characters.', 400);
      let scheduledFor = null;
      if (opts.scheduledFor) {
        const t = Date.parse(String(opts.scheduledFor));
        if (!Number.isFinite(t)) throw new ApiError('bad_date', 'Pick a valid date and time.', 400);
        scheduledFor = t;
      }
      const hostKey = TW.uid(24);
      const salt = TW.uid(10);
      const rec = {
        id: randomCode(), title, hostName, hostKeyHash: await sha(hostKey),
        passSalt: pw ? salt : '', passHash: pw ? await sha(salt + pw) : '',
        waitingRoom: Boolean(opts.waitingRoom), scheduledFor, createdAt: Date.now(),
      };
      this._saveRecord(rec);
      const o = this._claim(rec);
      return { ...this._publicInfo(o), hostKey, link: '#/m/' + rec.id };
    }

    info(id) { return this._route('info', id); }
    join(id, body) { return this._route('join', id, { body: body || {}, hostKey: body && body.hostKey }); }
    token(id, session, group) { return this._route('token', id, { session, group }); }

    translate() { return Promise.reject(new ApiError('unavailable', 'Translation needs the TalkWorld server. It is not part of the offline demo.', 503)); }

    log(id, session, body) { return this._route('log', id, { session, body: body || {} }); }
    beacon(id, session, body) {
      // BroadcastChannel posts at once, so this still gets out while the page is closing
      this.log(id, session, body).catch(() => {});
      return true;
    }

    host(id, hostKey) {
      const api = {};
      for (const name of Object.keys(HOST_ROUTES)) {
        api[name] = (body) => this._route('host.' + name, id, { hostKey, body: body || {} });
      }
      return api;
    }

    /* ---- the "server" (runs in the host's tab) ---- */
    _people(o) {
      const { rec, rt } = o;
      const rooms = [{ gid: null, room: rec.id }, ...rt.groups.map((g) => ({ gid: g.id, room: groupRoom(rec.id, g.id) }))];
      const people = [];
      for (const r of rooms) {
        for (const p of this._obs(r.room).list()) {
          people.push({
            identity: p.id, name: p.name, role: p.role, lang: p.lang, mic: Boolean(p.state.mic), cam: Boolean(p.state.cam), hand: Boolean(p.state.hand),
            where: r.gid, group: rt.assigned.get(p.id) || null,
          });
        }
      }
      return people;
    }

    _ctl(o, room, identity, msg) { this._obs(room).send({ t: 'ctl', to: identity || null, d: msg }); }
    _allRooms(o) { return [o.rec.id, ...o.rt.groups.map((g) => groupRoom(o.rec.id, g.id))]; }

    _joinResult(o, { identity, name, lang, role }) {
      const { rec, rt } = o;
      const session = TW.uid(32);
      this.sessions.set(session, { id: identity, n: name, r: role, l: lang, m: rec.id, exp: Date.now() + 12 * 3600 * 1000 });
      rt.names.set(identity, name);
      this._addLog(o, { k: 'join', id: identity, n: name, role });
      let assigned = null;
      const gid = rt.assigned.get(identity);
      if (rt.breakoutOpen && gid) { const g = rt.groups.find((x) => x.id === gid); if (g) assigned = { id: g.id, name: g.name }; }
      return {
        status: 'ok', identity, role, name, lang, session, room: rec.id, mode: 'local', assigned,
        token: '', url: '', rtc: { iceServers: [] }, meeting: this._publicInfo(o),
      };
    }

    _hostOnly(o, hostKeyHash) {
      if (hostKeyHash !== o.rec.hostKeyHash) throw new ApiError('host_only', 'Only the host can do this.', 403);
    }

    _state(o) {
      const { rt } = o;
      const now = Date.now();
      for (const [k, p] of rt.pending) if (now - p.since > 15 * 60000 || (p.status === 'waiting' && now - p.lastPoll > 60000)) rt.pending.delete(k);
      return {
        meeting: this._publicInfo(o),
        pending: [...rt.pending.values()].filter((p) => p.status === 'waiting').map((p) => ({ requestId: p.requestId, name: p.name, lang: p.lang, since: p.since })),
        participants: this._people(o),
        groups: rt.groups.map((g) => ({ id: g.id, name: g.name, members: [...rt.assigned.entries()].filter(([, v]) => v === g.id).map(([k]) => k) })),
        breakoutOpen: rt.breakoutOpen,
        mediaOk: true,
      };
    }

    async _handle(method, id, args) {
      const o = this.owned.get(id);
      if (!o) throw new ApiError('not_found', 'Meeting not found.', 404);
      const { rec, rt } = o;
      const b = args.body || {};

      if (method === 'info') return this._publicInfo(o);

      if (method === 'join') {
        if (rt.ended) throw new ApiError('ended', 'This meeting has ended.', 410);
        const now = Date.now();
        for (const [k, p] of rt.pending) if (now - p.since > 15 * 60000 || (p.status === 'waiting' && now - p.lastPoll > 60000)) rt.pending.delete(k);
        if (typeof b.requestId === 'string' && b.requestId) {
          const p = rt.pending.get(b.requestId);
          if (!p) throw new ApiError('request_gone', 'Your request expired. Please try joining again.', 404);
          p.lastPoll = now;
          if (p.status === 'waiting') return { status: 'waiting' };
          rt.pending.delete(b.requestId);
          if (p.status === 'denied') throw new ApiError('denied', 'The host did not let you in.', 403);
          return this._joinResult(o, { identity: p.identity, name: p.name, lang: p.lang, role: 'guest' });
        }
        const name = cleanText(b.name, 40);
        if (!name) throw new ApiError('name_required', 'Please enter your name.', 400);
        const lang = cleanText(b.lang, 12) || 'en';
        const isHost = Boolean(b.hostKey) && (await sha(String(b.hostKey))) === rec.hostKeyHash;
        if (!isHost) {
          if (rt.locked) throw new ApiError('locked', 'The host has locked this meeting.', 423);
          if (rec.passHash) {
            const pw = typeof b.password === 'string' ? b.password : '';
            if (!pw) throw new ApiError('password_required', 'This meeting needs a password.', 401);
            if ((await sha(rec.passSalt + pw)) !== rec.passHash) throw new ApiError('password_wrong', 'That password is not correct.', 401);
          }
        }
        if (this._obs(rec.id).list().length >= MESH_MAX) throw new ApiError('full', 'This meeting is full (' + MESH_MAX + ' people).', 409);
        if (!isHost && rec.waitingRoom) {
          const requestId = TW.uid(12);
          rt.pending.set(requestId, { requestId, identity: 'u_' + TW.uid(12), name, lang, since: now, lastPoll: now, status: 'waiting' });
          return { status: 'waiting', requestId };
        }
        return this._joinResult(o, { identity: (isHost ? 'h_' : 'u_') + TW.uid(12), name, lang, role: isHost ? 'host' : 'guest' });
      }

      if (method === 'token') {
        const claims = this.sessions.get(String(args.session || ''));
        if (!claims || claims.m !== id || claims.exp < Date.now()) throw new ApiError('bad_session', 'Your session expired. Please join again.', 401);
        if (rt.banned.has(claims.id)) throw new ApiError('removed', 'You were removed from this meeting.', 403);
        if (rt.ended) throw new ApiError('ended', 'This meeting has ended.', 410);
        const gid = cleanId(args.group);
        let room = id;
        let group = null;
        if (gid) {
          group = rt.groups.find((g) => g.id === gid);
          if (!group) throw new ApiError('no_group', 'That group does not exist.', 404);
          if (!(claims.r === 'host' || (rt.breakoutOpen && rt.assigned.get(claims.id) === gid))) throw new ApiError('not_assigned', 'You are not in that group.', 403);
          room = groupRoom(id, gid);
        }
        return { room, group: group ? { id: group.id, name: group.name } : null, token: '', url: '', rtc: { iceServers: [] } };
      }

      if (method === 'log') {
        const claims = this.sessions.get(String(args.session || ''));
        if (!claims || claims.m !== id || claims.exp < Date.now()) throw new ApiError('bad_session', 'Your session expired. Please join again.', 401);
        if (rt.banned.has(claims.id)) throw new ApiError('removed', 'You were removed from this meeting.', 403);
        const base = { id: claims.id, n: claims.n };
        let kept = false;
        if (b.type === 'chat') {
          const text = cleanText(b.text, 500);
          if (text) kept = this._addLog(o, { ...base, k: 'chat', text, g: rt.breakoutOpen ? rt.assigned.get(claims.id) || null : null });
        } else if (b.type === 'dm') {
          const to = cleanId(b.to);
          if (to && to !== claims.id) kept = this._addLog(o, { ...base, k: 'dm', to, tn: rt.names.get(to) || '', len: Math.max(0, Math.min(2000, Math.floor(Number(b.len)) || 0)) });
        } else if (b.type === 'leave') {
          let last = null;
          for (let i = rt.log.length - 1; i >= 0 && !last; i--) if (rt.log[i].id === claims.id) last = rt.log[i];
          if (!last || last.k !== 'leave') kept = this._addLog(o, { ...base, k: 'leave' });
        } else {
          throw new ApiError('bad_request', 'Unknown record type.', 400);
        }
        return { ok: true, kept };
      }

      if (method.startsWith('host.')) {
        this._hostOnly(o, await sha(String(args.hostKey || '')));
        const name = method.slice(5);
        const me = this;

        switch (name) {
          case 'state': return this._state(o);
          case 'admit': {
            const p = rt.pending.get(String(b.requestId || ''));
            if (!p) throw new ApiError('request_gone', 'That request is no longer waiting.', 404);
            p.status = b.allow === false ? 'denied' : 'admitted';
            return { ok: true };
          }
          case 'settings': {
            if (typeof b.locked === 'boolean') rt.locked = b.locked;
            let changed = false;
            if (typeof b.waitingRoom === 'boolean') { rec.waitingRoom = b.waitingRoom; changed = true; }
            const before = this._publicInfo(o);
            if (b.recordPolicy === 'host' || b.recordPolicy === 'everyone') { rec.recordPolicy = b.recordPolicy; changed = true; }
            if (typeof b.keepLog === 'boolean') { rec.keepLog = b.keepLog; changed = true; }
            if (changed) this._saveRecord(rec);
            const after = this._publicInfo(o);
            if (before.recordPolicy !== after.recordPolicy || before.keepLog !== after.keepLog) {
              for (const r of this._allRooms(o)) this._ctl(o, r, null, { type: 'policy', recordPolicy: after.recordPolicy, keepLog: after.keepLog });
            }
            return { ok: true, locked: rt.locked, waitingRoom: rec.waitingRoom, recordPolicy: after.recordPolicy, keepLog: after.keepLog };
          }
          case 'log': return { meeting: this._publicInfo(o), startedAt: rec.createdAt, now: Date.now(), events: rt.log };
          case 'mute': {
            const people = this._people(o);
            const targets = b.all ? people.filter((p) => p.role !== 'host') : people.filter((p) => p.identity === cleanId(b.identity));
            if (!targets.length && !b.all) throw new ApiError('not_here', 'That person is not in the meeting.', 404);
            for (const p of targets) this._ctl(o, p.where ? groupRoom(id, p.where) : id, p.identity, { type: 'mute' });
            return { ok: true, muted: targets.length };
          }
          case 'remove': {
            const who = cleanId(b.identity);
            if (!who) throw new ApiError('bad_request', 'Who should be removed?', 400);
            if (who.startsWith('h_')) throw new ApiError('cannot_remove_host', 'You cannot remove a host.', 400);
            rt.banned.add(who);
            rt.assigned.delete(who);
            for (const r of this._allRooms(o)) this._ctl(o, r, who, { type: 'removed' });
            return { ok: true };
          }
          case 'end': {
            rt.ended = true;
            this._addLog(o, { k: 'note', text: 'The host ended the meeting for everyone.' });
            if (rt.breakoutTimer) clearTimeout(rt.breakoutTimer);
            for (const r of this._allRooms(o)) this._ctl(o, r, null, { type: 'ended' });
            return { ok: true };
          }
          case 'groups': {
            if (rt.breakoutOpen) throw new ApiError('breakout_open', 'Bring everyone back to the main room before changing groups.', 409);
            const n = Math.floor(Number(b.count));
            if (!Number.isFinite(n) || n < 1 || n > 10) throw new ApiError('bad_count', 'Choose between 1 and 10 groups.', 400);
            const names = Array.isArray(b.names) ? b.names : [];
            rt.groups = Array.from({ length: n }, (_, i) => ({ id: 'g' + (i + 1), name: cleanText(names[i], 30) || 'Group ' + (i + 1) }));
            rt.assigned.clear();
            if (b.assign !== 'none') {
              const guests = this._people(o).filter((p) => p.role !== 'host').sort((a, c) => a.name.localeCompare(c.name) || a.identity.localeCompare(c.identity));
              guests.forEach((p, i) => rt.assigned.set(p.identity, rt.groups[i % n].id));
            }
            return this._state(o);
          }
          case 'assign': {
            const who = cleanId(b.identity);
            const gid = b.group ? cleanId(b.group) : null;
            if (!who) throw new ApiError('bad_request', 'Who should be moved?', 400);
            if (who.startsWith('h_')) throw new ApiError('cannot_assign_host', 'Hosts stay free to visit any group.', 400);
            if (gid && !rt.groups.some((g) => g.id === gid)) throw new ApiError('no_group', 'That group does not exist.', 404);
            if (gid) rt.assigned.set(who, gid); else rt.assigned.delete(who);
            if (rt.breakoutOpen) {
              const p = this._people(o).find((x) => x.identity === who);
              if (p && gid && p.where !== gid) me._push(o, p, gid);
              if (p && !gid && p.where) this._ctl(o, groupRoom(id, p.where), who, { type: 'recall' });
            }
            return this._state(o);
          }
          case 'clearGroups':
            if (rt.breakoutOpen) throw new ApiError('breakout_open', 'Bring everyone back to the main room first.', 409);
            rt.groups = [];
            rt.assigned.clear();
            return { ok: true };
          case 'breakoutOpen': {
            if (!rt.groups.length) throw new ApiError('no_groups', 'Create groups first.', 400);
            const movers = this._people(o).filter((p) => p.role !== 'host' && rt.assigned.get(p.identity));
            rt.breakoutOpen = true;
            for (const p of movers) {
              const g = rt.groups.find((x) => x.id === rt.assigned.get(p.identity));
              this._addLog(o, { k: 'move', id: p.identity, n: p.name, text: g ? g.name : '' });
              this._push(o, p, rt.assigned.get(p.identity));
            }
            const mins = Math.floor(Number(b.minutes));
            if (rt.breakoutTimer) clearTimeout(rt.breakoutTimer);
            rt.breakoutTimer = null;
            if (Number.isFinite(mins) && mins >= 1 && mins <= 180) rt.breakoutTimer = setTimeout(() => this._recall(o), mins * 60000);
            return { ok: true, moved: movers.length };
          }
          case 'breakoutRecall': this._recall(o); return { ok: true };
          case 'broadcast': {
            const text = cleanText(b.text, 300);
            if (!text) throw new ApiError('empty', 'Write a message first.', 400);
            for (const r of this._allRooms(o)) this._ctl(o, r, null, { type: 'broadcast', text, from: rec.hostName });
            return { ok: true };
          }
          default:
        }
      }
      throw new ApiError('not_found', 'Unknown action.', 404);
    }

    _push(o, person, gid) {
      const g = o.rt.groups.find((x) => x.id === gid);
      if (!g) return;
      this._ctl(o, person.where ? groupRoom(o.rec.id, person.where) : o.rec.id, person.identity, {
        type: 'breakout', group: { id: g.id, name: g.name }, room: groupRoom(o.rec.id, g.id), token: '', url: '', rtc: { iceServers: [] },
      });
    }

    _recall(o) {
      if (o.rt.breakoutOpen) this._addLog(o, { k: 'note', text: 'Everyone was brought back to the main room.' });
      if (o.rt.breakoutTimer) clearTimeout(o.rt.breakoutTimer);
      o.rt.breakoutTimer = null;
      o.rt.breakoutOpen = false;
      for (const g of o.rt.groups) this._ctl(o, groupRoom(o.rec.id, g.id), null, { type: 'recall' });
    }
  }

  TW.ApiBackend = ApiBackend;
  TW.LocalBackend = LocalBackend;
})(window);
