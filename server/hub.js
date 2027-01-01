import { WebSocketServer } from 'ws';
import { verifyJwt, cleanText } from './security.js';

/** WebSocket close codes the browser app understands. */
export const CLOSE = {
  AUTH: 4401,
  ORIGIN: 4403,
  FULL: 4409,
  REPLACED: 4000,
  REMOVED: 4001,
  ENDED: 4002,
  RATE: 4008,
};

const TOPICS = new Set(['chat', 'react', 'cap']);
const BOOL_KEYS = new Set(['mic', 'cam', 'screen', 'hand', 'audioOnly']);
const STR_KEYS = { lang: 12, recv: 8, look: 10, frame: 10 };
const FILE_KINDS = new Set(['voice', 'image', 'file']);

/** The description of a voice message or file in chat (the bytes themselves go over HTTPS with a session check). */
function cleanFile(f) {
  if (!f || typeof f !== 'object' || typeof f.id !== 'string' || !/^[\w-]{16,40}$/.test(f.id)) return null;
  const num = (v, max) => Math.max(0, Math.min(max, Math.floor(Number(v)) || 0));
  return {
    id: f.id,
    name: cleanText(f.name, 80) || 'file',
    size: num(f.size, 5 * 1024 * 1024),
    kind: FILE_KINDS.has(f.kind) ? f.kind : 'file',
    mime: cleanText(f.mime, 60),
    dur: num(f.dur, 120),
    fx: /^[a-z]{1,8}$/.test(f.fx) ? f.fx : '',
  };
}

const effectId = (v) => (typeof v === 'string' && /^[a-z]{2,12}$/.test(v) ? v : '');

const MAX_PAYLOAD = 64 * 1024;

function safeSend(ws, obj) {
  if (ws.readyState !== 1) return;
  try {
    ws.send(JSON.stringify(obj));
  } catch {
    /* socket is closing */
  }
}

/** Simple token bucket: `burst` messages at once, refilled at `perSec`. */
class Bucket {
  constructor(burst = 240, perSec = 120) {
    this.burst = burst;
    this.perSec = perSec;
    this.tokens = burst;
    this.last = Date.now();
  }

  take(now = Date.now()) {
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.perSec);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

/**
 * Signaling hub for direct (peer-to-peer mesh) meetings.
 * It only relays small JSON messages between people in the same room.
 * Audio and video never pass through this server.
 */
export class Hub {
  constructor({ cfg, store }) {
    this.cfg = cfg;
    this.store = store;
    this.rooms = new Map(); // room -> Map(identity -> client)
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD, perMessageDeflate: false });
    this.wss.on('connection', (ws, req) => this.onConnection(ws, req));
    this.beat = setInterval(() => this.heartbeat(), 20_000);
    this.beat.unref?.();
  }

  attach(server) {
    this.server = server;
    this.upgradeHandler = (req, socket, head) => {
      let pathname = '';
      try {
        pathname = new URL(req.url, 'http://x').pathname;
      } catch {
        /* ignore */
      }
      if (pathname !== '/ws') {
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit('connection', ws, req));
    };
    server.on('upgrade', this.upgradeHandler);
  }

  originAllowed(req) {
    const origin = req.headers.origin;
    if (!origin) return true; // non-browser clients (tests, curl)
    let o;
    try {
      o = new URL(origin);
    } catch {
      return false;
    }
    if (o.host === req.headers.host) return true;
    if (this.cfg.allowedOrigins.includes(origin) || this.cfg.allowedOrigins.includes('*')) return true;
    return false;
  }

  onConnection(ws, req) {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
    ws.on('error', () => {});

    if (!this.originAllowed(req)) return ws.close(CLOSE.ORIGIN, 'origin');

    let ticket = null;
    try {
      ticket = new URL(req.url, 'http://x').searchParams.get('t');
    } catch {
      /* ignore */
    }
    const claims = verifyJwt(ticket, this.cfg.appSecret);
    if (!claims || claims.k !== 'ws' || !claims.room || !claims.id) return ws.close(CLOSE.AUTH, 'auth');

    const meeting = this.store.get(claims.m);
    if (!meeting) return ws.close(CLOSE.AUTH, 'no-meeting');
    if (meeting.ended) return ws.close(CLOSE.ENDED, 'ended');
    if (meeting.rt.banned.has(claims.id)) return ws.close(CLOSE.AUTH, 'removed');

    let room = this.rooms.get(claims.room);
    if (!room) {
      room = new Map();
      this.rooms.set(claims.room, room);
    }

    const old = room.get(claims.id);
    if (old) {
      room.delete(claims.id);
      old.replaced = true;
      old.ws.close(CLOSE.REPLACED, 'replaced');
    } else if (room.size >= this.cfg.meshMax) {
      if (room.size === 0) this.rooms.delete(claims.room);
      return ws.close(CLOSE.FULL, 'full');
    }

    const c = {
      id: claims.id,
      name: cleanText(claims.n, 40) || 'Guest',
      role: claims.r === 'host' ? 'host' : 'guest',
      lang: String(claims.l || 'en').slice(0, 12),
      state: { mic: false, cam: false, screen: false, hand: false, audioOnly: false, lang: String(claims.l || 'en').slice(0, 12), recv: 'auto', look: '', frame: '' },
      ws,
      room: claims.room,
      bucket: new Bucket(),
      strikes: 0,
    };
    room.set(c.id, c);

    safeSend(ws, {
      t: 'hello',
      self: c.id,
      peers: [...room.values()].filter((p) => p !== c).map((p) => this.pub(p)),
    });
    this.broadcast(room, c.id, { t: 'join', peer: this.pub(c) });

    ws.on('message', (data, isBinary) => this.onMessage(c, room, data, isBinary));
    ws.on('close', () => {
      if (c.replaced) return;
      if (room.get(c.id) === c) {
        room.delete(c.id);
        this.broadcast(room, c.id, { t: 'leave', id: c.id });
        if (room.size === 0) this.rooms.delete(c.room);
      }
    });
  }

  pub(c) {
    return { id: c.id, name: c.name, role: c.role, lang: c.lang, state: c.state };
  }

  broadcast(room, exceptId, msg) {
    for (const p of room.values()) if (p.id !== exceptId) safeSend(p.ws, msg);
  }

  onMessage(c, room, data, isBinary) {
    if (isBinary) return;
    if (!c.bucket.take()) {
      c.strikes += 1;
      if (c.strikes > 100) c.ws.close(CLOSE.RATE, 'rate');
      return;
    }
    let m;
    try {
      m = JSON.parse(data.toString('utf8'));
    } catch {
      return;
    }
    if (!m || typeof m !== 'object') return;

    switch (m.t) {
      case 'sig': {
        const peer = typeof m.to === 'string' ? room.get(m.to) : null;
        if (peer && m.d && typeof m.d === 'object') safeSend(peer.ws, { t: 'sig', from: c.id, d: m.d });
        break;
      }
      case 'state': {
        const k = m.k;
        let v = m.v;
        if (BOOL_KEYS.has(k)) v = Boolean(v);
        else if (STR_KEYS[k]) v = cleanText(v, STR_KEYS[k]);
        else return;
        c.state[k] = v;
        this.broadcast(room, c.id, { t: 'state', id: c.id, k, v });
        break;
      }
      case 'pub': {
        if (!TOPICS.has(m.topic) || !m.d || typeof m.d !== 'object') return;
        const d = this.cleanPub(m.topic, m.d);
        if (!d) return;
        const out = { t: 'pub', topic: m.topic, from: c.id, name: c.name, ts: Date.now(), d };
        if (typeof m.to === 'string' && m.to) {
          const peer = room.get(m.to);
          if (peer) safeSend(peer.ws, out);
        } else {
          this.broadcast(room, c.id, out);
        }
        break;
      }
      case 'ping':
        safeSend(c.ws, { t: 'pong' });
        break;
      default:
    }
  }

  cleanPub(topic, d) {
    if (topic === 'chat') {
      const text = cleanText(d.text, 1000);
      const file = cleanFile(d.file);
      if (!text && !file) return null;
      return { text, mid: cleanText(d.mid, 24), dm: Boolean(d.dm), ...(file ? { file } : {}) };
    }
    if (topic === 'react') {
      const emoji = Array.from(String(d.emoji ?? '')).slice(0, 8).join('');
      const fx = effectId(d.fx);
      const st = effectId(d.st);
      return emoji ? { emoji, ...(fx ? { fx } : {}), ...(st ? { st } : {}) } : null;
    }
    if (topic === 'cap') {
      const text = cleanText(d.text, 300);
      return text ? { text, final: Boolean(d.final) } : null;
    }
    return null;
  }

  heartbeat() {
    for (const room of this.rooms.values()) {
      for (const c of room.values()) {
        if (!c.ws.isAlive) {
          c.ws.terminate();
          continue;
        }
        c.ws.isAlive = false;
        try {
          c.ws.ping();
        } catch {
          /* ignore */
        }
      }
    }
  }

  /* ---- used by the server (host controls) ---- */

  count(room) {
    return this.rooms.get(room)?.size ?? 0;
  }

  list(room) {
    return [...(this.rooms.get(room)?.values() ?? [])].map((c) => ({
      identity: c.id,
      name: c.name,
      role: c.role,
      lang: c.lang,
      mic: Boolean(c.state.mic),
      cam: Boolean(c.state.cam),
      hand: Boolean(c.state.hand),
    }));
  }

  sendCtl(room, identity, msg) {
    const r = this.rooms.get(room);
    if (!r) return;
    if (identity) {
      const c = r.get(identity);
      if (c) safeSend(c.ws, { t: 'ctl', d: msg });
    } else {
      for (const c of r.values()) safeSend(c.ws, { t: 'ctl', d: msg });
    }
  }

  kick(room, identity) {
    const c = this.rooms.get(room)?.get(identity);
    if (!c) return;
    safeSend(c.ws, { t: 'ctl', d: { type: 'removed' } });
    c.ws.close(CLOSE.REMOVED, 'removed');
  }

  endRoom(room) {
    const r = this.rooms.get(room);
    if (!r) return;
    for (const c of [...r.values()]) {
      safeSend(c.ws, { t: 'ctl', d: { type: 'ended' } });
      c.ws.close(CLOSE.ENDED, 'ended');
    }
  }

  close() {
    clearInterval(this.beat);
    for (const r of this.rooms.values()) for (const c of r.values()) c.ws.terminate();
    this.rooms.clear();
    if (this.server && this.upgradeHandler) this.server.off('upgrade', this.upgradeHandler);
    this.wss.close();
  }
}
