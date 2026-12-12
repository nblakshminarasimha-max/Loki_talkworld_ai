#!/usr/bin/env node
// TalkWorld AI "doctor": checks your setup and tells you, in plain words, what to fix.
//   npm run doctor                        -> checks this folder's settings (.env / environment)
//   npm run doctor -- --url https://meet.example.com   -> also checks a server that is already running
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../server/config.js';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const args = process.argv.slice(2);
const urlArg = args.includes('--url') ? args[args.indexOf('--url') + 1] : '';

// Read a simple .env file if there is one (no extra package needed).
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const out = { ok: 0, warn: 0, bad: 0 };
const say = (icon, msg, hint = '') => {
  console.log(`${icon} ${msg}`);
  if (hint) console.log(`    ↳ ${hint}`);
};
const good = (m, h) => { out.ok++; say('✅', m, h); };
const warn = (m, h) => { out.warn++; say('⚠️ ', m, h); };
const bad = (m, h) => { out.bad++; say('❌', m, h); };

async function timed(promise, ms, label) {
  let t;
  try {
    return await Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(label + ' timed out after ' + ms / 1000 + 's')), ms); })]);
  } finally { clearTimeout(t); }
}

console.log('\nTalkWorld AI doctor\n');

/* ---- basics ---- */
const major = Number(process.versions.node.split('.')[0]);
if (major >= 20) good('Node.js ' + process.versions.node);
else bad('Node.js ' + process.versions.node + ' is too old', 'Install Node.js 20 or newer from nodejs.org.');

const cfg = loadConfig();
for (const w of cfg.warnings) warn(w);

try {
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  const probe = path.join(cfg.dataDir, '.doctor');
  fs.writeFileSync(probe, 'ok');
  fs.unlinkSync(probe);
  good('Data folder is writable: ' + cfg.dataDir, 'On Render free plan this folder is erased on every restart; meetings only live while the server is awake.');
} catch (e) {
  bad('Cannot write to the data folder ' + cfg.dataDir, String(e.message));
}

for (const f of ['public/index.html', 'public/meet.html', 'public/js/main.js', 'public/js/room.js', 'public/js/i18n.js', 'public/js/extras.js']) {
  if (!fs.existsSync(path.join(root, f))) bad('Missing file: ' + f, 'Re-download or re-extract the project.');
}
for (const f of ['livekit-client/dist/livekit-client.umd.js', 'qrcode-generator/dist/qrcode.js']) {
  if (!fs.existsSync(path.join(root, 'node_modules', f))) bad('Package file missing: ' + f, 'Run: npm install');
}
good('Project files are present');

/* ---- media mode ---- */
if (cfg.mediaMode === 'livekit') {
  good('Media mode: LiveKit (' + cfg.provider + ')', cfg.livekit.url);
  if (cfg.provider === 'self-hosted' && /localhost|127\.0\.0\.1|^wss?:\/\/10\.|192\.168\./.test(cfg.livekit.publicUrl)) {
    warn('The LiveKit address phones will use is a local address: ' + cfg.livekit.publicUrl,
      'Set PUBLIC_LIVEKIT_URL to a public wss:// address (for example wss://livekit.yourdomain.com). Phones cannot reach "localhost".');
  }
  if (cfg.provider === 'self-hosted' && cfg.livekit.publicUrl.startsWith('ws://')) {
    warn('LiveKit address is ws:// (not encrypted)', 'Phones on https:// pages can only use wss://. Put LiveKit behind HTTPS (see README).');
  }
  try {
    const { RoomServiceClient, AccessToken } = await import('livekit-server-sdk');
    const client = new RoomServiceClient(cfg.livekit.url.replace(/^ws/i, 'http'), cfg.livekit.apiKey, cfg.livekit.apiSecret, { requestTimeout: 6, failover: false });
    const rooms = await timed(client.listRooms(), 9000, 'LiveKit');
    good('LiveKit answered and accepted your API key', rooms.length + ' room(s) open right now');
    const jwt = await new AccessToken(cfg.livekit.apiKey, cfg.livekit.apiSecret, { identity: 'doctor', ttl: 60 }).toJwt();
    if (jwt.split('.').length === 3) good('Can sign join tokens');
  } catch (e) {
    const c0 = e && e.cause && (e.cause.code || (e.cause.errors && e.cause.errors[0] && e.cause.errors[0].code));
    const code = c0 ? ' (' + c0 + ')' : e && e.cause && e.cause.message ? ' (' + e.cause.message + ')' : '';
    const msg = String(e && e.message ? e.message : e) + code;
    let hint = 'Check LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET. In LiveKit Cloud: Settings → Keys.';
    if (/401|unauthor|invalid|signature|token/i.test(msg)) hint = 'LiveKit rejected the key/secret. Copy both again from your LiveKit project (no spaces).';
    else if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(msg)) hint = 'The LiveKit address could not be found. Check the spelling of LIVEKIT_URL.';
    else if (/ECONNREFUSED|bad port/i.test(msg)) hint = 'Nothing is listening at that address. Is your LiveKit server running? (docker compose up)';
    else if (/timed out|ETIMEDOUT/i.test(msg)) hint = 'No answer from LiveKit. A firewall may be blocking it, or the address is wrong.';
    bad('Could not talk to LiveKit: ' + msg, hint);
  }
} else {
  good('Media mode: direct peer-to-peer (no LiveKit needed)', 'Best for up to ' + cfg.meshMax + ' people per room. Add LiveKit later for bigger meetings.');
  const hasTurn = cfg.iceServers.some((s) => [].concat(s.urls).some((u) => /^turns?:/i.test(u)));
  if (hasTurn) good('A TURN relay is configured (helps people behind strict networks)');
  else warn('No TURN relay configured', 'Direct mode works for most people. On some office/mobile networks video may not connect without TURN. Set TURN_URL / TURN_USERNAME / TURN_CREDENTIAL, or use LiveKit.');
}

/* ---- translation ---- */
const tr = cfg.translate;
if (!tr.enabled) {
  warn('Translation is switched off (TRANSLATE_PROVIDER=none)', 'Captions and chat will stay in the speaker\'s language.');
} else if (tr.provider === 'mymemory') {
  warn('Translation uses MyMemory (free, no key). The daily limit is small (about ' + tr.dailyChars + ' characters per day on this server)',
    'Fine for trying it out. For real meetings add a free Google Translate key (GOOGLE_TRANSLATE_KEY), a Microsoft Translator key (AZURE_TRANSLATOR_KEY + AZURE_TRANSLATOR_REGION), Cloudflare Workers AI (CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN), or set MYMEMORY_EMAIL to raise the MyMemory limit about 10 times.');
} else {
  good('Translation uses ' + tr.provider, tr.dailyChars ? 'This server sends at most ' + tr.dailyChars + ' characters per day to protect the free quota.' : 'No daily limit of its own.');
}

if (!process.env.APP_SECRET) {
  warn('APP_SECRET is not set', 'A random secret is created and saved in the data folder. On hosts where files are erased on restart, set APP_SECRET to a long random text so links keep working after a restart.');
} else good('APP_SECRET is set');

/* ---- a running server (optional) ---- */
if (urlArg) {
  const base = urlArg.replace(/\/+$/, '');
  console.log('\nChecking the running server at ' + base + '\n');
  try {
    const res = await timed(fetch(base + '/api/config'), 10000, 'Server');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const c = await res.json();
    good('Server answered: mode ' + c.mode + (c.provider ? ' (' + c.provider + ')' : '') + ', version ' + c.version);
    if (/^http:\/\//i.test(base) && !/localhost|127\.0\.0\.1/.test(base)) {
      warn('This address is http:// (not secure)', 'Phones only allow camera and microphone on https:// pages (localhost is the only exception).');
    } else if (/^https:/i.test(base)) good('Address uses https:// (camera and microphone will work on phones)');
    const r2 = await timed(fetch(base + '/meet'), 10000, 'Meeting page');
    if (r2.ok) good('Meeting page loads');
    else bad('Meeting page returned HTTP ' + r2.status);
    const csp = res.headers.get('content-security-policy') || '';
    if (csp) good('Security headers are on');
    if (c.translate && c.translate.enabled) {
      try {
        const r3 = await timed(fetch(base + '/api/translate/status?probe=1'), 20000, 'Translation check');
        const s = await r3.json();
        if (s.probe && s.probe.ok) good('Translation works on the running server (' + s.provider + ')');
        else warn('Translation is on (' + s.provider + ') but a test request did not work: ' + ((s.probe && s.probe.code) || 'no answer'),
          s.probe && s.probe.code === 'quota' ? 'The free limit is used up for today. It resets later.' : 'Check the translation key/URL on the server. Meetings still work without translation.');
      } catch (e) {
        warn('Could not check translation: ' + (e.message || e));
      }
    } else if (c.translate) warn('Translation is switched off on the running server');
  } catch (e) {
    bad('Could not reach ' + base + ': ' + (e.message || e), 'Is the server running? On Render free plan the first request after sleep can take about a minute — try again.');
  }
}

console.log(`\n${out.ok} good, ${out.warn} to look at, ${out.bad} problem(s).`);
if (out.bad) console.log('Fix the ❌ items first, then run this again.');
else if (!out.warn) console.log('Everything looks ready. 🎉');
process.exit(out.bad ? 1 : 0);
