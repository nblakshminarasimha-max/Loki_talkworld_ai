import crypto from 'node:crypto';

const ID_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L

export function randomString(alphabet, len) {
  let s = '';
  for (let i = 0; i < len; i++) s += alphabet[crypto.randomInt(alphabet.length)];
  return s;
}

export const newMeetingId = () => 'TW-' + randomString(ID_ALPHABET, 6);
export const newIdentity = (role) => (role === 'host' ? 'h_' : 'u_') + crypto.randomBytes(6).toString('hex');
export const newToken = (bytes = 16) => crypto.randomBytes(bytes).toString('hex');
export const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
export const isHostIdentity = (identity) => String(identity).startsWith('h_');

export function safeEqual(a, b) {
  const A = Buffer.from(String(a));
  const B = Buffer.from(String(b));
  if (A.length !== B.length) return false;
  return crypto.timingSafeEqual(A, B);
}

function scrypt(pw, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(pw), salt, 32, (err, key) => (err ? reject(err) : resolve(key.toString('hex'))));
  });
}

export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: await scrypt(pw, salt) };
}

export async function verifyPassword(pw, salt, hash) {
  return safeEqual(await scrypt(pw, salt), hash);
}

/**
 * Cleans user-provided text: removes control characters and bidi overrides,
 * collapses whitespace, and trims to `max` characters (counted by code point).
 */
export function cleanText(v, max) {
  let s = String(v ?? '').normalize('NFC');
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩​﻿]/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join('').trim() : s;
}

export function cleanLang(v) {
  const s = String(v ?? '').trim().toLowerCase();
  return /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(s) ? s : 'en';
}

export function cleanId(v) {
  const s = String(v ?? '');
  return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : '';
}

/** Tiny in-memory fixed-window rate limiter. */
export class RateLimiter {
  constructor() {
    this.m = new Map();
    this.timer = setInterval(() => this.sweep(), 60_000);
    this.timer.unref?.();
  }

  hit(key, limit, windowMs, now = Date.now()) {
    let e = this.m.get(key);
    if (!e || now - e.start >= e.windowMs) {
      e = { start: now, count: 0, windowMs };
      this.m.set(key, e);
    }
    e.count += 1;
    return {
      ok: e.count <= limit,
      retryAfter: Math.max(1, Math.ceil((e.start + e.windowMs - now) / 1000)),
      remaining: Math.max(0, limit - e.count),
    };
  }

  sweep(now = Date.now()) {
    for (const [k, e] of this.m) if (now - e.start >= e.windowMs) this.m.delete(k);
  }

  close() {
    clearInterval(this.timer);
  }
}

/* ---- minimal HS256 JWT (used for direct-mode room tickets) ---- */
const b64u = (v) => Buffer.from(v).toString('base64url');

export function signJwt(payload, secret) {
  const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const p = b64u(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${sig}`;
}

export function verifyJwt(token, secret, now = Date.now()) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  const expected = crypto.createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
  if (!safeEqual(s, expected)) return null;
  try {
    const header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    if (header.alg !== 'HS256') return null;
    if (typeof payload.exp !== 'number' || payload.exp * 1000 < now) return null;
    return payload;
  } catch {
    return null;
  }
}
