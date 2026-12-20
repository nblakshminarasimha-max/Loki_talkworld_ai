// TalkWorld AI - translation relay for Cloudflare Workers AI (free).
//
// Why it exists: calling Cloudflare's translation model from another host (Render) needs a Cloudflare API token.
// This tiny Worker runs INSIDE Cloudflare, where the "AI" binding is its own login, so the TalkWorld server needs
// no Cloudflare token at all - only the shared key RELAY_KEY. It answers in the same JSON shape as Cloudflare's
// REST API, so the server uses it unchanged:
//   CLOUDFLARE_AI_URL=https://<worker>.workers.dev/client/v4     CLOUDFLARE_API_TOKEN=<RELAY_KEY>
//
// Safe by design: one model only, short plain text only, the shared key is checked before anything else,
// nothing is stored, nothing is logged, and no message ever repeats the text it was given.
// Keep this file free of backticks, dollar-brace and backslashes: it is pasted into a deploy script as it is.

const MODEL = '@cf/meta/m2m100-1.2b';
const MAX_TEXT = 1000; // the TalkWorld server sends at most 500 characters at a time
const MAX_BODY = 8192;
const LANG = /^[a-z]{2,3}$/;

const HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' };
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: HEADERS });
const fail = (status, code, message) => reply(status, { success: false, errors: [{ code, message }], messages: [], result: null });

async function digest(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

// Both sides are hashed first, so the comparison always looks at 32 bytes and never stops early.
async function sameKey(given, wanted) {
  const [a, b] = await Promise.all([digest(given), digest(wanted)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// /client/v4/accounts/<32 hex>/ai/run/@cf/meta/m2m100-1.2b  (the /client/v4 part is optional)
function routeOk(pathname) {
  let path;
  try { path = decodeURIComponent(pathname); } catch { return false; }
  if (path.startsWith('/client/v4')) path = path.slice('/client/v4'.length);
  const parts = path.split('/');
  return parts.length === 8
    && parts[0] === '' && parts[1] === 'accounts' && /^[0-9a-fA-F]{32}$/.test(parts[2])
    && parts[3] === 'ai' && parts[4] === 'run' && parts.slice(5).join('/') === MODEL;
}

export default {
  async fetch(request, env) {
    // 1. The shared key comes first. Without it nothing else is looked at, and with no key configured everything is refused.
    const header = request.headers.get('authorization') || '';
    const given = header.slice(0, 7).toLowerCase() === 'bearer ' ? header.slice(7) : '';
    const wanted = typeof env.RELAY_KEY === 'string' ? env.RELAY_KEY : '';
    if (wanted.length < 24 || !(await sameKey(given, wanted))) return fail(401, 10000, 'Authentication error');

    // 2. Only the one translation route.
    if (request.method !== 'POST') return fail(405, 7003, 'Use POST');
    if (!routeOk(new URL(request.url).pathname)) return fail(404, 7000, 'No route for that URI');

    // 3. Short, plain input only.
    let input;
    try {
      const raw = await request.text();
      if (raw.length > MAX_BODY) return fail(413, 5006, 'The request is too large');
      input = JSON.parse(raw);
    } catch {
      return fail(400, 5006, 'The request body must be JSON');
    }
    const { text, source_lang: from, target_lang: to } = input && typeof input === 'object' ? input : {};
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT) return fail(422, 5006, 'text must be 1 to ' + MAX_TEXT + ' characters');
    if (typeof from !== 'string' || typeof to !== 'string' || !LANG.test(from) || !LANG.test(to)) return fail(422, 5006, 'source_lang and target_lang must be language codes');

    // 4. Translate. Fixed words only in every answer: the model's own message could repeat the text.
    try {
      const out = await env.AI.run(MODEL, { text, source_lang: from, target_lang: to });
      const translated = out && typeof out.translated_text === 'string' ? out.translated_text : '';
      if (!translated.trim()) return fail(502, 5000, 'The translation model did not answer.');
      return reply(200, { success: true, errors: [], messages: [], result: { translated_text: translated } });
    } catch (e) {
      const said = String(e && e.message ? e.message : e);
      if (/4006|neuron|allocation|quota/i.test(said)) return fail(429, 4006, 'The free daily Workers AI allowance is used up. It resets at 00:00 UTC.');
      return fail(502, 5000, 'The translation model did not answer.');
    }
  },
};
