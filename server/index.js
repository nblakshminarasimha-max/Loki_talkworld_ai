import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { MeetingStore } from './store.js';
import { RateLimiter } from './security.js';
import { Hub } from './hub.js';
import { DirectAdapter } from './adapters/direct.js';
import { LiveKitAdapter } from './adapters/livekit.js';
import { createTranslator } from './translate.js';
import { createAssist } from './assist.js';
import { createData } from './data.js';
import { createApp } from './app.js';

/** Builds and starts the server. Used by `npm start` and by the tests. */
export async function startServer(cfg = loadConfig(), { adapter: customAdapter = null, persist = true, fetchImpl, log } = {}) {
  const emit = log ?? ((line) => console.log(line));
  const store = new MeetingStore({ file: persist ? path.join(cfg.dataDir, 'meetings.json') : null, ttlMs: cfg.meetingTtlMs });
  store.load();
  const limiter = new RateLimiter();

  let hub = null;
  let adapter = customAdapter;
  if (!adapter) {
    if (cfg.mediaMode === 'livekit') adapter = new LiveKitAdapter({ cfg });
    else {
      hub = new Hub({ cfg, store });
      adapter = new DirectAdapter({ cfg, hub });
    }
  }

  const translator = createTranslator(cfg.translate, {
    ...(fetchImpl ? { fetchImpl } : {}),
    log: (o) => emit(JSON.stringify({ t: new Date().toISOString(), ...o })),
  });
  const assist = createAssist(cfg.assist, {
    ...(fetchImpl ? { fetchImpl } : {}),
    log: (o) => emit(JSON.stringify({ t: new Date().toISOString(), ...o })),
  });
  const data = createData(cfg.data, {
    ...(fetchImpl ? { fetchImpl } : {}),
    log: (o) => emit(JSON.stringify({ t: new Date().toISOString(), ...o })),
  });
  const app = createApp({ cfg, store, adapter, limiter, translator, assist, data, log: emit });
  const server = http.createServer(app);
  server.requestTimeout = 30_000;
  server.headersTimeout = 20_000;
  hub?.attach(server);

  const sweep = setInterval(() => {
    store.cleanup();
    if (data.enabled) data.call('room.sweep').catch(() => {}); // saved links that have expired
  }, 10 * 60_000);
  sweep.unref?.();

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.port, cfg.host, resolve);
  });
  const port = server.address().port;

  async function close() {
    clearInterval(sweep);
    limiter.close();
    store.close();
    await adapter.close?.();
    await new Promise((r) => {
      server.close(() => r());
      server.closeAllConnections?.();
    });
  }

  return { server, app, store, adapter, hub, translator, assist, data, cfg, port, close };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const cfg = loadConfig();
  const s = await startServer(cfg).catch((e) => {
    if (e?.code === 'EADDRINUSE') console.error(`\nPort ${cfg.port} is already in use. Set PORT=3001 (for example) and try again.\n`);
    else console.error(e);
    process.exit(1);
  });
  const where = cfg.mediaMode === 'livekit'
    ? `LiveKit ${cfg.provider === 'cloud' ? 'Cloud' : 'self-hosted'} (${cfg.livekit.url})`
    : 'Direct peer-to-peer (no media server)';
  console.log(`\n🌍 TalkWorld AI ${cfg.version} is running`);
  console.log(`   Open:   http://localhost:${s.port}`);
  console.log(`   Media:  ${where}`);
  for (const w of cfg.warnings) console.log(`   ⚠️  ${w}`);
  if (cfg.mediaMode === 'direct') {
    console.log(`   Note:   direct mode suits up to ${cfg.meshMax} people. Add LiveKit for bigger meetings.`);
  }
  console.log(cfg.translate.enabled
    ? `   Translate: ${cfg.translate.provider}${cfg.translate.dailyChars ? ` (limit ${cfg.translate.dailyChars} characters per day)` : ''}`
    : '   Translate: off');
  console.log('   Phones need HTTPS for camera/mic (use your deployed https:// link).\n');

  const hasTurn = cfg.iceServers.some((srv) => [].concat(srv.urls).some((u) => /^turns?:/i.test(u)));
  const line = (o) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }));
  // One machine-readable line saying what is switched on. Only on/off and names: never a key, a password or a person's data.
  line({
    level: 'info', msg: 'startup', version: cfg.version, node: process.version, env: process.env.NODE_ENV || 'development',
    port: s.port, media: cfg.mediaMode, livekit: cfg.livekit.configured, turn: hasTurn,
    translate: cfg.translate.enabled ? cfg.translate.provider : null, translateDailyChars: cfg.translate.dailyChars,
    assist: cfg.assist.enabled, accounts: cfg.data.enabled,
    appSecret: cfg.appSecretSource, trustProxy: cfg.trustProxy, warnings: cfg.warnings,
  });
  // The data Worker is given only this SHA-256 of its key (the secret DATA_KEY_SHA256). The key itself is never printed;
  // a SHA-256 of a long random key cannot be turned back into it.
  if (cfg.appSecretSource === 'env' && cfg.data.keyHash) line({ level: 'info', msg: 'data_key', sha256: cfg.data.keyHash });
  if (cfg.data.enabled) {
    s.data.ping().then((p) => line({ level: p.ok ? 'info' : 'warn', msg: 'data_probe', ...p })).catch(() => {});
  }
  // One tiny test translation, so a wrong or missing translation key shows up in the log right after a deploy.
  if (cfg.translate.enabled) {
    s.translator.probe().then(() => {
      const p = s.translator.status({ includeProbe: true }).probe;
      line({ level: p?.ok ? 'info' : 'warn', msg: 'translate_probe', provider: cfg.translate.provider, ok: Boolean(p?.ok), code: p?.code, ...(p?.note ? { note: p.note } : {}) });
    }).catch(() => {});
    // Telugu is the app's main language, and Cloudflare's own model does not know it (the relay Worker handles it),
    // so with the Cloudflare provider one Telugu test translation is made too, there and back again (the two directions
    // use different models). The log says only yes or no: never the text.
    if (cfg.translate.provider === 'cloudflare') {
      const isTelugu = (r) => /[\u0C00-\u0C7F]/.test(String(r?.text || ''));
      const isEnglish = (r) => /[A-Za-z]/.test(String(r?.text || ''));
      (async () => {
        const forth = await s.translator.translate({ text: 'Hello', from: 'en', to: 'te' });
        const ok = isTelugu(forth);
        let back = false;
        let backCode;
        if (ok) {
          try { back = isEnglish(await s.translator.translate({ text: forth.text, from: 'te', to: 'en' })); } catch (e) { backCode = e?.code || 'error'; }
        }
        line({ level: ok && back ? 'info' : 'warn', msg: 'translate_probe_te', provider: 'cloudflare', ok, back, ...(backCode ? { backCode } : {}) });
      })().catch((e) => line({ level: 'warn', msg: 'translate_probe_te', provider: 'cloudflare', ok: false, code: e?.code || 'error', ...(e?.note ? { note: e.note } : {}) }));
    }
  }
  // The AI helper: a free check that the relay Worker has it. ASSIST_PROBE=full also makes one real tiny request.
  if (cfg.assist.enabled) {
    s.assist.ping().then(async (p) => {
      line({ level: p.ok ? 'info' : 'warn', msg: 'assist_probe', ...p });
      if (!p.ok || process.env.ASSIST_PROBE !== 'full') return;
      try {
        const r = await s.assist.run({ task: 'explain', text: 'We will ship the release on Friday.', to: 'te' });
        line({ level: 'info', msg: 'assist_check', ok: true, lang: r.lang, words: r.words.length });
      } catch (e) {
        line({ level: 'warn', msg: 'assist_check', ok: false, code: e.code || 'error', ...(e.note ? { note: e.note } : {}) });
      }
    }).catch(() => {});
  }
  const stop = async () => {
    await s.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
