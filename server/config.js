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

/** The key that signs sessions. `source` says where it came from: 'env' (APP_SECRET), 'file' (made once and kept in the data folder) or 'temporary'. */
function loadSecret(env, dataDir, warnings) {
  if (env.APP_SECRET && env.APP_SECRET.length >= 16) return { value: env.APP_SECRET, source: 'env' };
  if (env.APP_SECRET) warnings.push('APP_SECRET is shorter than 16 characters, so it was ignored.');
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const file = path.join(dataDir, '.secret');
    if (fs.existsSync(file)) {
      const s = fs.readFileSync(file, 'utf8').trim();
      if (s.length >= 32) return { value: s, source: 'file' };
    }
    const s = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(file, s, { mode: 0o600 });
    return { value: s, source: 'file' };
  } catch {
    warnings.push('Could not store a signing secret on disk. Direct-mode sessions will reset when the server restarts. Set APP_SECRET to avoid this.');
    return { value: crypto.randomBytes(32).toString('hex'), source: 'temporary' };
  }
}

function parseTrustProxy(v) {
  if (v == null || v === '') return false;
  if (/^(true|yes|on)$/i.test(v)) return true;
  if (/^(false|no|off|0)$/i.test(v)) return false;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : false;
}

const TRANSLATE_PROVIDERS = ['mymemory', 'google', 'azure', 'cloudflare', 'libretranslate', 'none'];

/**
 * Live-translation settings. Free-first: with no keys at all it uses MyMemory (anonymous, small shared daily quota).
 * A free Google/Azure key or a LibreTranslate URL is picked automatically when present.
 */
export function loadTranslateConfig(env, warnings = []) {
  const t = (v) => String(v ?? '').trim();
  const googleKey = t(env.GOOGLE_TRANSLATE_KEY);
  const azureKey = t(env.AZURE_TRANSLATOR_KEY);
  const azureRegion = t(env.AZURE_TRANSLATOR_REGION);
  const cfAccount = t(env.CLOUDFLARE_ACCOUNT_ID);
  const cfToken = t(env.CLOUDFLARE_API_TOKEN);
  const libreUrl = t(env.LIBRETRANSLATE_URL).replace(/\/+$/, '');
  const libreKey = t(env.LIBRETRANSLATE_KEY);
  const email = t(env.MYMEMORY_EMAIL);
  const have = {
    google: Boolean(googleKey),
    azure: Boolean(azureKey && azureRegion),
    cloudflare: Boolean(cfAccount && cfToken),
    libretranslate: Boolean(libreUrl),
    mymemory: true,
  };
  if (azureKey && !azureRegion) warnings.push('AZURE_TRANSLATOR_KEY needs AZURE_TRANSLATOR_REGION too (for example centralindia). Azure translation was not used.');
  if (Boolean(cfAccount) !== Boolean(cfToken)) warnings.push('Cloudflare translation needs both CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN. Cloudflare translation was not used.');
  // Paste mistakes are common, so say what looks wrong. These warnings never repeat the value itself.
  if (cfAccount && !/^[0-9a-f]{32}$/i.test(cfAccount)) warnings.push('CLOUDFLARE_ACCOUNT_ID should be 32 letters and digits (copy it from the Cloudflare dashboard).');
  if (cfToken) {
    if (/^cfk_/i.test(cfToken)) warnings.push('CLOUDFLARE_API_TOKEN looks like a Cloudflare Global API Key. That kind of key does not work here. Create an API token that has the Workers AI permission and use that.');
    else if (/\s/.test(cfToken) || /^bearer/i.test(cfToken)) warnings.push('CLOUDFLARE_API_TOKEN has a space in it or starts with "Bearer". Paste only the token itself.');
    else if (!/^(cfut_|cfat_)?[A-Za-z0-9_-]{30,}$/.test(cfToken)) warnings.push('CLOUDFLARE_API_TOKEN does not look like a Cloudflare API token (they start with cfut_ or cfat_, or are about 40 letters, digits, - and _). Check that you copied the right one.');
  }
  const asked = t(env.TRANSLATE_PROVIDER || 'auto').toLowerCase();
  let provider;
  if (asked === 'none' || asked === 'off' || asked === 'false') provider = 'none';
  else if (TRANSLATE_PROVIDERS.includes(asked) && have[asked]) provider = asked;
  else {
    if (asked !== 'auto' && asked !== '') {
      // Warnings go into the startup log, so a wrong paste (a key put in this box by mistake) must never be repeated back.
      const shown = /^[a-z0-9_-]{1,20}$/.test(asked) ? asked : '(unreadable)';
      warnings.push(TRANSLATE_PROVIDERS.includes(asked)
        ? `TRANSLATE_PROVIDER=${asked} needs its key or URL. Picking another provider automatically.`
        : `TRANSLATE_PROVIDER=${shown} is not known (use auto, mymemory, google, azure, cloudflare, libretranslate or none). Picking one automatically.`);
    }
    provider = have.google ? 'google' : have.azure ? 'azure' : have.cloudflare ? 'cloudflare' : have.libretranslate ? 'libretranslate' : 'mymemory';
  }
  // Characters per day this server will send to the provider. Protects the free quota. 0 = no limit of our own.
  const defaults = { mymemory: email ? 45000 : 4500, google: 15000, azure: 60000, cloudflare: 40000, libretranslate: 0, none: 0 };
  return {
    provider,
    enabled: provider !== 'none',
    googleKey,
    azureKey,
    azureRegion,
    cfAccount,
    cfToken,
    libreUrl,
    libreKey,
    email,
    urls: {
      mymemory: t(env.MYMEMORY_URL) || 'https://api.mymemory.translated.net/get',
      google: t(env.GOOGLE_TRANSLATE_URL) || 'https://translation.googleapis.com/language/translate/v2',
      cloudflare: (t(env.CLOUDFLARE_AI_URL) || 'https://api.cloudflare.com/client/v4').replace(/\/+$/, ''),
      azure: (t(env.AZURE_TRANSLATOR_URL) || 'https://api.cognitive.microsofttranslator.com').replace(/\/+$/, ''),
    },
    dailyChars: int(env.TRANSLATE_DAILY_CHARS, defaults[provider], 0, 100_000_000),
    maxChars: 500,
    timeoutMs: 8000,
  };
}

/**
 * The AI helper (explain simply, meeting summary). It runs inside the relay Worker, so it is on only when the Cloudflare
 * address points at that Worker (not at Cloudflare's own API) and ASSIST is not "off".
 */
export function loadAssistConfig(env, translate) {
  const off = /^(0|off|false|no|none)$/i.test(String(env.ASSIST || '').trim());
  const url = translate.urls.cloudflare;
  const relay = url !== 'https://api.cloudflare.com/client/v4';
  return {
    enabled: !off && relay && Boolean(translate.cfAccount && translate.cfToken),
    url,
    account: translate.cfAccount,
    token: translate.cfToken,
    dailyExplain: int(env.ASSIST_DAILY_EXPLAIN, 200, 0, 100_000),
    dailySummary: int(env.ASSIST_DAILY_SUMMARY, 30, 0, 100_000),
    timeoutMs: 25_000,
  };
}

/**
 * Accounts, meeting history and invitations, kept by the data Worker (cloudflare/data-worker, a D1 database).
 * The key for it is made from the signing secret, so there is nothing extra to set: the Worker is given only its SHA-256.
 */
export function loadDataConfig(env, secret, warnings = []) {
  const off = /^(0|off|false|no|none)$/i.test(String(env.ACCOUNTS || '').trim());
  const url = String(env.DATA_URL || '').trim().replace(/\/+$/, '');
  let urlOk = false;
  if (url) {
    try {
      const u = new URL(url);
      urlOk = u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname));
    } catch {
      urlOk = false;
    }
    if (!urlOk) warnings.push('DATA_URL must be an https:// address. Accounts are switched off.');
    else if (secret.source === 'temporary') warnings.push('Accounts need APP_SECRET. Accounts are switched off.');
  }
  const key = secret.source === 'temporary' ? '' : crypto.scryptSync(secret.value, 'talkworld-data-v1', 32).toString('base64url');
  return {
    enabled: !off && urlOk && Boolean(key),
    url,
    key,
    keyHash: key ? crypto.createHash('sha256').update(key).digest('hex') : '',
    timeoutMs: 8000,
  };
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

  const secret = loadSecret(env, dataDir, warnings);
  const trustProxy = parseTrustProxy(env.TRUST_PROXY);
  const translate = loadTranslateConfig(env, warnings);
  const production = String(env.NODE_ENV || '').toLowerCase() === 'production';
  if (production && secret.source !== 'env') warnings.push('APP_SECRET is not set, so a temporary signing secret is in use. Everyone is signed out each time the server restarts. Set APP_SECRET in the host settings.');
  if (production && trustProxy === true) warnings.push('TRUST_PROXY=true believes any X-Forwarded-For a visitor sends, so people can fake their IP address and skip the per-IP limits. Use a number instead (TRUST_PROXY=1 when one proxy is in front).');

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
    appSecret: secret.value,
    appSecretSource: secret.source,
    production,
    trustProxy,
    tokenTtlSec: int(env.TOKEN_TTL_SEC, 900, 120, 6 * 3600),
    sessionTtlSec: 12 * 3600,
    createPerMin: int(env.RATE_CREATE_PER_MIN, 12, 1, 100000),
    allowEmbed: /^(1|true|yes|on)$/i.test(env.ALLOW_EMBED || ''),
    allowedOrigins: String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
    meetingTtlMs: int(env.MEETING_TTL_HOURS, 48, 1, 24 * 30) * 3600 * 1000,
    translate,
    assist: loadAssistConfig(env, translate),
    data: loadDataConfig(env, secret, warnings),
    warnings,
  };
}
