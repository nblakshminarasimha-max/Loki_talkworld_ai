import fs from 'node:fs';
import path from 'node:path';

const PERSISTED = [
  'id', 'title', 'hostName', 'hostKeyHash', 'passSalt', 'passHash', 'waitingRoom',
  'scheduledFor', 'createdAt', 'locked', 'ended', 'endedAt', 'recordPolicy', 'keepLog', 'owner',
];

/** The settings of a meeting that are saved (never the chat, the record or who is waiting). */
export const pickPersisted = (m) => Object.fromEntries(PERSISTED.filter((k) => m[k] !== undefined).map((k) => [k, m[k]]));

export const LOG_MAX = 3000; // events kept per meeting

function runtime() {
  return {
    pending: new Map(), // requestId -> { name, lang, since, lastPoll, status }
    banned: new Set(), // identities removed by the host
    breakoutTimer: null,
    groups: [], // [{ id, name }]
    assigned: new Map(), // identity -> groupId
    breakoutOpen: false,
    listCache: new Map(), // room -> { at, list }
    log: [], // meeting record: joins, leaves, public chat, who-messaged-whom (never private text)
    names: new Map(), // identity -> display name (for the record)
  };
}

/**
 * Meetings live in memory and are saved to a JSON file when a data directory
 * is writable. Runtime-only state (waiting room, groups) is never saved.
 */
export class MeetingStore {
  constructor({ file = null, ttlMs = 48 * 3600 * 1000 } = {}) {
    this.file = file;
    this.ttlMs = ttlMs;
    this.map = new Map();
    this.timer = null;
    this.logTimer = null;
    this.logFile = file ? `${file}.log.json` : null;
    this.writable = Boolean(file);
  }

  load() {
    if (!this.file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const m of Array.isArray(raw) ? raw : []) {
        if (m && typeof m.id === 'string') this.map.set(m.id, { ...m, rt: runtime() });
      }
    } catch {
      /* no file yet, or unreadable: start empty */
    }
    try {
      const logs = this.logFile ? JSON.parse(fs.readFileSync(this.logFile, 'utf8')) : {};
      for (const [id, events] of Object.entries(logs || {})) {
        const m = this.map.get(id);
        if (m && Array.isArray(events)) m.rt.log = events.slice(-LOG_MAX);
      }
    } catch {
      /* no records yet */
    }
    this.cleanup();
  }

  /** Add one line to a meeting's record. Returns false when the host switched the record off. */
  addLog(m, ev) {
    if (m.keepLog === false) return false;
    const log = m.rt.log;
    log.push({ t: Date.now(), ...ev });
    if (log.length > LOG_MAX) log.splice(0, log.length - LOG_MAX);
    this.saveLog();
    return true;
  }

  saveLog() {
    if (!this.logFile || this.logTimer) return;
    this.logTimer = setTimeout(() => {
      this.logTimer = null;
      this.flushLog();
    }, 4000);
    this.logTimer.unref?.();
  }

  flushLog() {
    if (!this.logFile || !this.writable) return;
    try {
      const all = {};
      for (const m of this.map.values()) if (m.rt.log.length) all[m.id] = m.rt.log;
      fs.mkdirSync(path.dirname(this.logFile), { recursive: true });
      const tmp = `${this.logFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
      fs.renameSync(tmp, this.logFile);
    } catch {
      /* records stay in memory */
    }
  }

  create(data) {
    const m = { locked: false, ended: false, ...data, rt: runtime() };
    this.map.set(m.id, m);
    this.save();
    return m;
  }

  /** When a meeting stops existing: an hour after it ended, or `ttlMs` after it was made (or its scheduled time). */
  expiresAt(m) {
    if (m.ended) return (m.endedAt || m.createdAt) + 3600_000;
    return Math.max(m.createdAt, m.scheduledFor || 0) + this.ttlMs;
  }

  get(id) {
    const m = this.map.get(id);
    if (!m) return null;
    if (Date.now() > this.expiresAt(m)) {
      this.map.delete(id);
      return null;
    }
    return m;
  }

  /** Put back a meeting that was saved elsewhere (after a restart). Returns it, or null if it has expired. */
  restore(saved) {
    if (!saved || typeof saved.id !== 'string' || typeof saved.hostKeyHash !== 'string' || !Number.isFinite(saved.createdAt)) return null;
    if (!this.map.has(saved.id)) {
      this.map.set(saved.id, { locked: false, ended: false, ...pickPersisted(saved), rt: runtime() });
      this.save();
    }
    return this.get(saved.id);
  }

  save() {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, 400);
    this.timer.unref?.();
  }

  flush() {
    if (!this.file || !this.writable) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const list = [...this.map.values()].map(pickPersisted);
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(list), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch {
      this.writable = false; // read-only disk: keep serving from memory
    }
  }

  cleanup() {
    let changed = false;
    for (const id of [...this.map.keys()]) {
      if (!this.get(id)) changed = true;
    }
    if (changed) {
      this.save();
      this.saveLog(); // the records of meetings that expired are removed from the disk too
    }
  }

  close() {
    if (this.timer) clearTimeout(this.timer);
    if (this.logTimer) clearTimeout(this.logTimer);
    this.timer = null;
    this.logTimer = null;
    this.flush();
    this.flushLog();
  }
}
