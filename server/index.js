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
import { createApp } from './app.js';

/** Builds and starts the server. Used by `npm start` and by the tests. */
export async function startServer(cfg = loadConfig(), { adapter: customAdapter = null, persist = true, fetchImpl, log } = {}) {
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

  const translator = createTranslator(cfg.translate, fetchImpl ? { fetchImpl } : {});
  const app = createApp({ cfg, store, adapter, limiter, translator, log });
  const server = http.createServer(app);
  server.requestTimeout = 30_000;
  server.headersTimeout = 20_000;
  hub?.attach(server);

  const sweep = setInterval(() => store.cleanup(), 10 * 60_000);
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

  return { server, app, store, adapter, hub, translator, cfg, port, close };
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
  const stop = async () => {
    await s.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
