import crypto from 'node:crypto';

/**
 * Voice messages and shared files, kept in memory only for as long as the meeting needs them.
 * Nothing is written to disk. Limits keep a small free server safe.
 */
export const FILE_LIMITS = {
  maxFile: 5 * 1024 * 1024,
  maxRoomBytes: 30 * 1024 * 1024,
  maxRoomFiles: 60,
  maxTotalBytes: 100 * 1024 * 1024,
  ttlMs: 6 * 3600 * 1000,
};

export class FileStore {
  constructor(limits = {}) {
    this.limits = { ...FILE_LIMITS, ...limits };
    this.rooms = new Map(); // meetingId -> Map(fileId -> file), oldest first
    this.total = 0;
    this.timer = setInterval(() => this.sweep(), 10 * 60_000);
    this.timer.unref?.();
  }

  /** Returns the saved file, or null when the server has no room for it. */
  add(meetingId, { name, from, to = '', data }) {
    const { maxFile, maxRoomBytes, maxRoomFiles, maxTotalBytes } = this.limits;
    if (!data?.length || data.length > maxFile) return null;
    this.sweep();
    const room = this.rooms.get(meetingId) || new Map();
    // one busy meeting drops its own oldest files; it can never push out another meeting's
    let roomBytes = 0;
    for (const f of room.values()) roomBytes += f.data.length;
    for (const [id, f] of room) {
      if (room.size < maxRoomFiles && roomBytes + data.length <= maxRoomBytes) break;
      room.delete(id);
      roomBytes -= f.data.length;
      this.total -= f.data.length;
    }
    if (this.total + data.length > maxTotalBytes) return null;
    const file = { id: crypto.randomBytes(18).toString('base64url'), name, from, to, data, at: Date.now() };
    room.set(file.id, file);
    this.rooms.set(meetingId, room);
    this.total += data.length;
    return file;
  }

  get(meetingId, fileId) {
    const f = this.rooms.get(meetingId)?.get(fileId);
    return f && Date.now() - f.at <= this.limits.ttlMs ? f : null;
  }

  removeMeeting(meetingId) {
    for (const f of this.rooms.get(meetingId)?.values() ?? []) this.total -= f.data.length;
    this.rooms.delete(meetingId);
  }

  sweep(now = Date.now()) {
    for (const [meetingId, room] of this.rooms) {
      for (const [id, f] of room) {
        if (now - f.at <= this.limits.ttlMs) continue;
        room.delete(id);
        this.total -= f.data.length;
      }
      if (!room.size) this.rooms.delete(meetingId);
    }
  }
}
