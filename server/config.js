import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function int(v, def, min, max) {
  const n = Number.parseInt(String(v ?? ''), 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

function readVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** STUN/TURN servers handed to browsers in direct (mesh) mode. */
export function parseIceServers(env) {
  if (env.ICE_SERVERS_JSON) {
    try {
      const v = JSON.parse(env.ICE_SERVERS_JSON);
      if (Array.isArray(v)) return v;
    } catch {
      /* fall through to defaults */
    }
  }
  const list = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  if (env.TURN_URL) {
    list.push({
      urls: env.TURN_URL.split(',').map((s) => s.trim()).filter(Boolean),
      username: env.TURN_USERNAME || '',
      credential: env.TURN_CREDENTIAL || '',
    });
  }
  return list;
}

function loadSecret(env, dataDir, warnings) {
  if (env.APP_SECRET && env.APP_SECRET.length >= 16) return env.APP_SECRET;
  if (env.APP_SECRET) warnings.push('APP_SECRET is shorter than 16 characters, so it was ignored.');
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const file = path.join(dataDir, '.secret');
    if (fs.existsSync(file)) {
      const s = fs.readFileSync(file, 'utf8').trim();
      if (s.length >= 32) return s;
    }
    const s = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(file, s, { mode: 0o600 });
    return s;
  } catch {
    warnings.push('Could not store a signing secret on disk. Direct-mode sessions will reset when the server restarts. Set APP_SECRET to avoid this.');
    return crypto.randomBytes(32).toString('hex');
  }
}

function parseTrustProxy(v) {
  if (v == null || v === '') return false;
  if (/^(true|yes|on)$/i.test(v)) return true;
  if (/^(false|no|off|0)$/i.test(v)) return false;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : false;
}

export function loadConfig(env = process.env) {
  const warnings = [];
  const url = (env.LIVEKIT_URL || '').trim().replace(/\/+$/, '');
  const apiKey = (env.LIVEKIT_API_KEY || '').trim();
  const apiSecret = (env.LIVEKIT_API_SECRET || '').trim();
  const anyLk = Boolean(url || apiKey || apiSecret);
  const allLk = Boolean(url && apiKey && apiSecret);
  if (anyLk && !allLk) {
    warnings.push('LiveKit is only partly configured. Set LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET together. Using direct mode for now.');
  }

  let urlOk = true;
  if (url) {
    try {
      const p = new URL(url);
      if (!/^(wss?|https?):$/.test(p.protocol)) throw new Error('protocol');
    } catch {
      urlOk = false;
      warnings.push('LIVEKIT_URL must look like wss://your-project.livekit.cloud (or ws://localhost:7880 for self-hosting).');
    }
  }

  const lkConfigured = allLk && urlOk;
  const forced = String(env.MEDIA_MODE || 'auto').toLowerCase();
  const mediaMode = forced === 'direct' ? 'direct' : lkConfigured ? 'livekit' : 'direct';
  if (forced === 'livekit' && !lkConfigured) {
    warnings.push('MEDIA_MODE=livekit was requested but LiveKit is not fully configured. Using direct mode.');
  }

  let provider = null;
  if (mediaMode === 'livekit') {
    provider = new URL(url).hostname.endsWith('.livekit.cloud') ? 'cloud' : 'self-hosted';
  }

  const publicRaw = (env.PUBLIC_LIVEKIT_URL || '').trim().replace(/\/+$/, '') || url;
  const toWs = (u) => u.replace(/^http/i, 'ws');

  const dataDir = path.resolve(env.DATA_DIR || path.join(ROOT, 'data'));

  return {
    version: readVersion(),
    port: int(env.PORT, 3000, 0, 65535),
    host: env.HOST || '0.0.0.0',
    dataDir,
    mediaMode,
    provider,
    livekit: {
      configured: lkConfigured,
      url,
      publicUrl: publicRaw ? toWs(publicRaw) : '',
      apiKey,
      apiSecret,
    },
    meshMax: int(env.MESH_MAX, 6, 2, 12),
    lkMaxParticipants: int(env.LK_MAX_PARTICIPANTS, 50, 2, 500),
    iceServers: parseIceServers(env),
    appSecret: loadSecret(env, dataDir, warnings),
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    tokenTtlSec: int(env.TOKEN_TTL_SEC, 900, 120, 6 * 3600),
    sessionTtlSec: 12 * 3600,
    createPerMin: int(env.RATE_CREATE_PER_MIN, 12, 1, 100000),
    allowEmbed: /^(1|true|yes|on)$/i.test(env.ALLOW_EMBED || ''),
    allowedOrigins: String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
    meetingTtlMs: int(env.MEETING_TTL_HOURS, 48, 1, 24 * 30) * 3600 * 1000,
    warnings,
  };
}
