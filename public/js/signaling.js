/* TalkWorld AI - signaling.
 * Both classes emit the same events, so the rest of the app does not care
 * whether people are connected through the server (WsSignaling) or through
 * tabs of the same browser (BcSignaling, used by the standalone demo):
 *   hello {self, peers, again}   join peer   leave id   state {id,k,v}
 *   sig {from,d}   pub {topic,from,name,ts,d}   ctl d   status {state,code,reason}   rtt ms
 */
(function (global) {
  'use strict';
  const TW = global.TW;
  const { Emitter } = TW;

  const FATAL = {
    4000: 'replaced', 4001: 'removed', 4002: 'ended', 4403: 'origin', 4409: 'full', 4008: 'rate',
  };

  /* ============================================================ */
  class WsSignaling extends Emitter {
    /** getCred(): async () => ({ url, token }). Called again on every reconnect. */
    constructor({ getCred, selfId }) {
      super();
      this.getCred = getCred;
      this.self = selfId;
      this.ws = null;
      this.closed = false;
      this.attempt = 0;
      this.helloSeen = false;
      this.lastRx = 0;
      this.timers = new Set();
      this._firstHello = null;
      this._onOnline = () => {
        if (!this.closed && (!this.ws || this.ws.readyState > 1)) { this.attempt = 0; this._connect(); }
      };
    }

    start(timeoutMs = 15000) {
      global.addEventListener('online', this._onOnline);
      return new Promise((resolve, reject) => {
        this._firstHello = { resolve, reject };
        const t = setTimeout(() => this._failFirst(new Error('The meeting server did not answer in time.')), timeoutMs);
        this.timers.add(t);
        this._connect();
      });
    }

    _failFirst(err) {
      if (!this._firstHello) return;
      const f = this._firstHello;
      this._firstHello = null;
      f.reject(err);
    }

    _timer(fn, ms) {
      const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms);
      this.timers.add(t);
      return t;
    }

    async _connect() {
      if (this.closed) return;
      this.emit('status', { state: this.helloSeen ? 'reconnecting' : 'connecting' });
      let cred;
      try {
        cred = await this.getCred();
      } catch (e) {
        if (this.closed) return;
        const fatal = e && (e.status === 401 || e.status === 403 || e.status === 404 || e.status === 410);
        if (fatal) return this._fatal(e.status === 410 ? 'ended' : e.status === 403 ? 'removed' : 'auth', e.message);
        return this._retry(e);
      }
      if (this.closed) return;
      let url = String(cred.url || '/ws');
      if (url.startsWith('/')) url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + url;
      url += (url.includes('?') ? '&' : '?') + 't=' + encodeURIComponent(cred.token);
      let ws;
      try {
        ws = new WebSocket(url);
      } catch (e) {
        return this._fatal('blocked', 'This window blocks live connections. Open the page in a normal browser tab.');
      }
      this.ws = ws;
      ws.onmessage = (ev) => this._onMessage(ws, ev);
      ws.onerror = () => { /* onclose follows */ };
      ws.onclose = (ev) => this._onClose(ws, ev);
    }

    _onMessage(ws, ev) {
      if (ws !== this.ws) return;
      this.lastRx = Date.now();
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (!m || typeof m !== 'object') return;
      switch (m.t) {
        case 'hello': {
          const again = this.helloSeen;
          this.helloSeen = true;
          this.attempt = 0;
          this.emit('status', { state: 'open' });
          this.emit('hello', { self: m.self, peers: m.peers || [], again });
          this._startBeat(ws);
          if (this._firstHello) { const f = this._firstHello; this._firstHello = null; f.resolve(); }
          break;
        }
        case 'join': this.emit('join', m.peer); break;
        case 'leave': this.emit('leave', m.id); break;
        case 'state': this.emit('state', { id: m.id, k: m.k, v: m.v }); break;
        case 'sig': this.emit('sig', { from: m.from, d: m.d }); break;
        case 'pub': this.emit('pub', { topic: m.topic, from: m.from, name: m.name, ts: m.ts, d: m.d }); break;
        case 'ctl': this.emit('ctl', m.d); break;
        case 'pong': if (this._pingAt) { this.emit('rtt', Date.now() - this._pingAt); this._pingAt = 0; } break;
        default:
      }
    }

    _startBeat(ws) {
      clearInterval(this._beat);
      this._beat = setInterval(() => {
        if (ws !== this.ws || ws.readyState !== 1) return;
        if (Date.now() - this.lastRx > 42000) { try { ws.close(); } catch { /* ignore */ } return; }
        this._pingAt = Date.now();
        this._send({ t: 'ping' });
      }, 14000);
    }

    _onClose(ws, ev) {
      if (ws !== this.ws) return;
      clearInterval(this._beat);
      this.ws = null;
      if (this.closed) return;
      const code = ev && ev.code;
      if (FATAL[code]) return this._fatal(FATAL[code], ev.reason);
      if (code === 4401) {
        // ticket was rejected: try once more with a fresh one, then give up
        if (this._authRetried) return this._fatal('auth', ev.reason);
        this._authRetried = true;
        return this._retry(new Error('auth'), 200);
      }
      this._authRetried = false;
      this._retry(new Error('closed ' + code));
    }

    _retry(err, forceDelay) {
      if (this.closed) return;
      this.attempt += 1;
      if (this.attempt > 25) return this._fatal('lost', 'Could not reconnect to the meeting.');
      if (!this.helloSeen && this.attempt > 4) return this._fatal('unreachable', (err && err.message) || 'Could not reach the meeting server.');
      const delay = forceDelay ?? Math.min(5000, 400 * 2 ** (this.attempt - 1));
      this.emit('status', { state: 'reconnecting', attempt: this.attempt });
      this._timer(() => this._connect(), delay);
    }

    _fatal(reason, message) {
      if (this.closed) return;
      this.close();
      this.emit('status', { state: 'closed', reason, message });
      this._failFirst(Object.assign(new Error(message || reason), { reason }));
    }

    _send(obj) {
      const ws = this.ws;
      if (!ws || ws.readyState !== 1) return false;
      try { ws.send(JSON.stringify(obj)); return true; } catch { return false; }
    }

    sendSig(to, d) { return this._send({ t: 'sig', to, d }); }
    setState(k, v) { return this._send({ t: 'state', k, v }); }
    publish(topic, d, to) { return this._send({ t: 'pub', topic, d, to: to || undefined }); }

    close() {
      this.closed = true;
      clearInterval(this._beat);
      for (const t of this.timers) clearTimeout(t);
      this.timers.clear();
      global.removeEventListener('online', this._onOnline);
      const ws = this.ws;
      this.ws = null;
      if (ws) {
        ws.onmessage = ws.onclose = ws.onerror = null;
        try { ws.close(1000, 'bye'); } catch { /* ignore */ }
      }
    }
  }

  /* ============================================================ */
  /** Same-browser signaling over BroadcastChannel (standalone demo). */
  const BEAT_MS = 2000;
  const STALE_MS = 6500;

  class BcRoster {
    constructor(room, { selfId = null } = {}) {
      this.room = room;
      this.selfId = selfId;
      this.peers = new Map(); // id -> { peer, seen }
      this.ch = new BroadcastChannel('tw-room:' + room);
      this.listeners = new Set();
    }

    handle(m) {
      if (!m || typeof m !== 'object') return;
      if (m.t === 'beat' && m.peer && m.peer.id && m.peer.id !== this.selfId) {
        const prev = this.peers.get(m.peer.id);
        this.peers.set(m.peer.id, { peer: m.peer, seen: Date.now() });
        return { type: prev ? 'update' : 'join', peer: m.peer, prev: prev && prev.peer };
      }
      if (m.t === 'bye' && this.peers.delete(m.id)) return { type: 'leave', id: m.id };
      return null;
    }

    sweep() {
      const out = [];
      const now = Date.now();
      for (const [id, r] of this.peers) {
        if (now - r.seen > STALE_MS) { this.peers.delete(id); out.push(id); }
      }
      return out;
    }

    list() { return [...this.peers.values()].map((r) => r.peer); }
  }

  class BcSignaling extends Emitter {
    /** me: { id, name, role, lang } */
    constructor({ room, me }) {
      super();
      this.room = room;
      this.self = me.id;
      this.me = { id: me.id, name: me.name, role: me.role, lang: me.lang, state: { mic: false, cam: false, screen: false, hand: false, audioOnly: false, lang: me.lang, recv: 'auto' } };
      this.roster = new BcRoster(room, { selfId: me.id });
      this.ch = this.roster.ch;
      this.closed = false;
      this.helloSent = false;
      this.ch.onmessage = (ev) => this._onMessage(ev.data);
      this._unload = () => this._post({ t: 'bye', id: this.self });
    }

    start() {
      global.addEventListener('pagehide', this._unload);
      this._post({ t: 'hi' });
      this._post({ t: 'beat', peer: this.me });
      this._beat = setInterval(() => {
        this._post({ t: 'beat', peer: this.me });
        for (const id of this.roster.sweep()) this.emit('leave', id);
      }, BEAT_MS);
      return new Promise((resolve) => {
        setTimeout(() => {
          this.helloSent = true;
          this.emit('status', { state: 'open' });
          this.emit('hello', { self: this.self, peers: this.roster.list(), again: false });
          resolve();
        }, 450);
      });
    }

    _post(m) {
      if (this.closed) return;
      try { this.ch.postMessage(m); } catch { /* channel closing */ }
    }

    _onMessage(m) {
      if (this.closed || !m) return;
      if (m.t === 'hi') { this._post({ t: 'beat', peer: this.me }); return; }
      if (m.t === 'sig') {
        if (m.to === this.self) this.emit('sig', { from: m.from, d: m.d });
        return;
      }
      if (m.t === 'pub') {
        if (m.from === this.self) return;
        if (m.to && m.to !== this.self) return;
        this.emit('pub', { topic: m.topic, from: m.from, name: m.name, ts: m.ts, d: m.d });
        return;
      }
      if (m.t === 'ctl') {
        if (!m.to || m.to === this.self) this.emit('ctl', m.d);
        return;
      }
      const r = this.roster.handle(m);
      if (!r) return;
      if (r.type === 'leave') { if (this.helloSent) this.emit('leave', r.id); return; }
      if (r.type === 'join') { if (this.helloSent) this.emit('join', r.peer); return; }
      // update: diff the state keys
      const a = (r.prev && r.prev.state) || {};
      const b = r.peer.state || {};
      for (const k of Object.keys(b)) if (a[k] !== b[k]) this.emit('state', { id: r.peer.id, k, v: b[k] });
    }

    sendSig(to, d) { this._post({ t: 'sig', to, from: this.self, d }); return true; }
    setState(k, v) {
      this.me.state[k] = v;
      this._post({ t: 'beat', peer: this.me });
      return true;
    }
    publish(topic, d, to) {
      this._post({ t: 'pub', topic, from: this.self, name: this.me.name, to: to || undefined, ts: Date.now(), d });
      return true;
    }

    close() {
      if (this.closed) return;
      this._post({ t: 'bye', id: this.self });
      this.closed = true;
      clearInterval(this._beat);
      global.removeEventListener('pagehide', this._unload);
      try { this.ch.close(); } catch { /* ignore */ }
    }
  }

  /** Silent listener used by the standalone "server" to know who is in a room. */
  class BcObserver {
    constructor(room) {
      this.roster = new BcRoster(room);
      this.roster.ch.onmessage = (ev) => this.roster.handle(ev.data);
      this.roster.ch.postMessage({ t: 'hi' });
      this._t = setInterval(() => this.roster.sweep(), 1500);
    }
    list() { this.roster.sweep(); return this.roster.list(); }
    send(m) { try { this.roster.ch.postMessage(m); } catch { /* ignore */ } }
    close() { clearInterval(this._t); try { this.roster.ch.close(); } catch { /* ignore */ } }
  }

  TW.WsSignaling = WsSignaling;
  TW.BcSignaling = BcSignaling;
  TW.BcObserver = BcObserver;
})(window);
