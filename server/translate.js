import { cleanText } from './security.js';

/**
 * Text translation for live captions and chat. Only the TEXT goes to the translation provider (never audio or video),
 * and this module never logs the text or any key.
 *
 * Providers: mymemory (free, no key), google (Cloud Translation v2 key), azure (Translator v3 key + region),
 * cloudflare (Workers AI m2m100, free daily allowance), libretranslate (any LibreTranslate URL, including one you host yourself).
 */

const CACHE_MAX = 3000;
const CACHE_TTL_MS = 24 * 3600_000;
const BREAKER_FAILS = 5;
const BREAKER_OPEN_MS = 30_000;
const PROBE_TTL_MS = 30 * 60_000;
const OUT_MAX = 2000;
const MYMEMORY_BYTES = 450; // MyMemory accepts at most 500 bytes per request.

export class TranslateError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/** 'en', 'te', 'zh-CN' -> lowercase language code, or null when it does not look like one. */
export function normLang(v, { allowAuto = false } = {}) {
  const s = String(v ?? '').trim().toLowerCase();
  if (allowAuto && (s === 'auto' || s === '')) return 'auto';
  return /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(s) ? s : null;
}

const base = (c) => String(c).split('-')[0];

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Splits text into pieces of at most `maxBytes` UTF-8 bytes, preferring sentence and word boundaries. */
export function splitBytes(text, maxBytes = MYMEMORY_BYTES) {
  const size = (s) => Buffer.byteLength(s, 'utf8');
  if (size(text) <= maxBytes) return [text];
  const out = [];
  let cur = '';
  const push = (piece) => {
    const joined = cur ? `${cur} ${piece}` : piece;
    if (size(joined) <= maxBytes) cur = joined;
    else {
      if (cur) out.push(cur);
      cur = piece;
    }
  };
  const sentences = text.split(/(?<=[.!?।॥。！？])\s+/u);
  for (const sentence of sentences) {
    if (size(sentence) <= maxBytes) { push(sentence); continue; }
    for (const word of sentence.split(' ')) {
      if (size(word) <= maxBytes) { push(word); continue; }
      let piece = '';
      for (const ch of Array.from(word)) {
        if (size(piece + ch) > maxBytes) { push(piece); piece = ''; }
        piece += ch;
      }
      if (piece) push(piece);
    }
  }
  if (cur) out.push(cur);
  return out;
}

const secondsToUtcMidnight = (now) => {
  const d = new Date(now);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.max(60, Math.ceil((next - now) / 1000));
};

const dayKey = (now) => new Date(now).toISOString().slice(0, 10);

export function createTranslator(tc, { fetchImpl = globalThis.fetch, now = Date.now, log = null } = {}) {
  const provider = tc?.provider || 'none';
  const enabled = Boolean(tc?.enabled) && provider !== 'none';
  const maxChars = tc?.maxChars || 500;
  const timeoutMs = tc?.timeoutMs || 8000;
  const cache = new Map();
  const inflight = new Map();
  const state = { day: dayKey(now()), used: 0, fails: 0, openUntil: 0, quotaUntil: 0, probe: null, note: '', calls: 0, cacheHits: 0 };

  // Keys that must never appear in a note or a log line, even if a provider repeats them back in its error message.
  const secrets = [tc?.cfToken, tc?.googleKey, tc?.azureKey, tc?.libreKey, tc?.email].filter((v) => typeof v === 'string' && v.length >= 6);
  /**
   * The provider's own words, made safe to show: keys (and, when given, the text being translated) are removed FIRST,
   * so a cut can never leave half of one, and only then is the result shortened.
   */
  function safe(words, max = 160, text = '') {
    let t = String(words ?? '').replace(/\s+/g, ' ').trim();
    for (const k of secrets) t = t.split(k).join('***');
    if (text && text.length >= 4) t = t.split(text).join('…');
    return t.slice(0, max);
  }
  const cleanNote = (note) => safe(note, 160);
  const withNote = (err, note) => {
    const n = note ? cleanNote(note) : '';
    if (n) err.note = n;
    return err;
  };

  // One log line per kind of provider problem (and again after 10 minutes), so a wrong key shows in the server log without flooding it.
  let lastLogged = { key: '', at: 0 };
  function logProblem(e) {
    if (!log || !(e instanceof TranslateError) || !['quota', 'unavailable', 'upstream'].includes(e.code)) return;
    const key = `${e.code}|${e.note || ''}`;
    const t = now();
    if (key === lastLogged.key && t - lastLogged.at < 10 * 60_000) return;
    lastLogged = { key, at: t };
    log({ level: 'warn', msg: 'translate_provider_error', provider, code: e.code, ...(e.note ? { note: e.note } : {}) });
  }

  function rollDay() {
    const k = dayKey(now());
    if (k !== state.day) { state.day = k; state.used = 0; state.quotaUntil = 0; }
  }

  async function http(url, init) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      return await fetchImpl(url, { ...init, signal: ctl.signal });
    } catch (e) {
      // Say which of the two it was (a network error code such as ECONNREFUSED or ENOTFOUND is safe to show; nothing from the request is).
      const code = String(e?.cause?.code || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 30);
      const slow = e?.name === 'AbortError';
      throw withNote(
        new TranslateError(503, 'unavailable', slow ? 'The translation service took too long.' : 'The translation service could not be reached.'),
        slow ? `no answer within ${Math.round(timeoutMs / 1000)} seconds` : `could not connect${code ? ` (${code})` : ''}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async function json(res) {
    try { return await res.json(); } catch { return null; }
  }

  const keyRefused = (note) => withNote(new TranslateError(503, 'unavailable', 'The translation service refused the request. Check the translation key on the server.'), note);

  // Our own daily budget resets at UTC midnight. When the PROVIDER says "quota" (free tiers are often shared by IP address)
  // we look again after 15 minutes instead of giving up for the whole day.
  const quota = (own = false, note = '') => withNote(
    new TranslateError(429, 'quota', 'The free translation limit for today is used up. It resets later.', { retryAfter: own ? secondsToUtcMidnight(now()) : Math.min(900, secondsToUtcMidnight(now())) }),
    note, // the provider's own words, never user text; shown by the status probe and the server log
  );
  const upstreamBad = (note = '') => withNote(new TranslateError(502, 'upstream', 'The translation service gave an unexpected answer.'), note);

  // Some providers (Google) report a wrong key as HTTP 400, so look at the words as well as the number.
  const KEY_PROBLEM = /api key not valid|api_key_invalid|invalid api key|authenticat|unauthori[sz]ed|not authorized|permission denied|credentials/i;

  function statusError(res, body, detail = '') {
    const note = detail ? `${detail} (HTTP ${res.status})` : `provider answered HTTP ${res.status}${body ? '' : ' (not JSON)'}`;
    const words = body ? JSON.stringify(body) : '';
    if (res.status === 429 || (res.status === 403 && /quota|limit/i.test(words))) return quota(false, note);
    if (res.status === 401 || res.status === 403 || (res.status === 400 && KEY_PROBLEM.test(words))) return keyRefused(note);
    if (res.status === 400 || res.status === 404 || res.status === 422) return new TranslateError(422, 'unsupported', 'This language pair is not supported by the translation service.');
    // A server-side problem: show only the HTTP status here, never the provider's free text.
    return withNote(new TranslateError(502, 'upstream', 'The translation service had a problem. Please try again.'), `provider answered HTTP ${res.status}${body ? '' : ' (not JSON)'}`);
  }

  /* ---- providers: each returns the translated text for one already-cleaned string ---- */
  const mm = (c) => (c === 'auto' ? 'Autodetect' : c === 'zh' ? 'zh-CN' : c);

  async function viaMyMemory(text, from, to) {
    const parts = [];
    for (const piece of splitBytes(text, MYMEMORY_BYTES)) {
      const u = new URL(tc.urls.mymemory);
      u.searchParams.set('q', piece);
      u.searchParams.set('langpair', `${mm(from)}|${mm(to)}`);
      if (tc.email) u.searchParams.set('de', tc.email);
      const res = await http(u, { method: 'GET', headers: { accept: 'application/json' } });
      const b = await json(res);
      if (!b || typeof b !== 'object') throw res.ok ? upstreamBad() : statusError(res, b);
      const code = Number(b.responseStatus);
      const out = b.responseData?.translatedText;
      if (b.quotaFinished === true || code === 429 || /MYMEMORY WARNING/i.test(String(out || '')) || /MYMEMORY WARNING/i.test(String(b.responseDetails || ''))) {
        throw quota(false, /MYMEMORY WARNING/i.test(String(out || '')) ? out : (b.responseDetails || `provider answered ${code || res.status}`));
      }
      if (code === 403 || code === 400 || code === 404) throw new TranslateError(422, 'unsupported', 'This language pair is not supported by the translation service.');
      if (!res.ok || (Number.isFinite(code) && code !== 200) || typeof out !== 'string') throw upstreamBad();
      parts.push(decodeEntities(out));
    }
    return parts.join(' ');
  }

  async function viaGoogle(text, from, to) {
    const u = new URL(tc.urls.google);
    u.searchParams.set('key', tc.googleKey);
    const body = { q: text, target: to === 'zh' ? 'zh-CN' : to, format: 'text' };
    if (from !== 'auto') body.source = from === 'zh' ? 'zh-CN' : from;
    const res = await http(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const b = await json(res);
    if (!res.ok) throw statusError(res, b, b?.error?.message ? `Google error: ${safe(b.error.message, 100, text)}` : '');
    const out = b?.data?.translations?.[0]?.translatedText;
    if (typeof out !== 'string') throw upstreamBad();
    return out;
  }

  async function viaAzure(text, from, to) {
    const u = new URL(`${tc.urls.azure}/translate`);
    u.searchParams.set('api-version', '3.0');
    u.searchParams.set('to', to === 'zh' ? 'zh-Hans' : to);
    if (from !== 'auto') u.searchParams.set('from', from === 'zh' ? 'zh-Hans' : from);
    const res = await http(u, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'ocp-apim-subscription-key': tc.azureKey,
        'ocp-apim-subscription-region': tc.azureRegion,
      },
      body: JSON.stringify([{ Text: text }]),
    });
    const b = await json(res);
    if (!res.ok) throw statusError(res, b, b?.error?.message ? `Azure error ${b.error.code || ''}: ${safe(b.error.message, 100, text)}` : '');
    const out = b?.[0]?.translations?.[0]?.text;
    if (typeof out !== 'string') throw upstreamBad();
    return out;
  }

  const CF_MODEL = '@cf/meta/m2m100-1.2b';
  const cfCode = (c) => (c === 'fil' ? 'tl' : c);

  async function viaCloudflare(text, from, to) {
    // m2m100 needs to be told the source language; it cannot detect it.
    if (from === 'auto') throw new TranslateError(422, 'unsupported', 'This translation service needs to know the speaker’s language.');
    const url = `${tc.urls.cloudflare}/accounts/${encodeURIComponent(tc.cfAccount)}/ai/run/${CF_MODEL}`;
    const res = await http(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tc.cfToken}` },
      body: JSON.stringify({ text, source_lang: cfCode(from), target_lang: cfCode(to) }),
    });
    const b = await json(res);
    if (b && b.success === false) {
      const first = Array.isArray(b.errors) ? b.errors[0] : null;
      const msg = first ? `Cloudflare error ${first.code || ''}: ${safe(first.message, 100, text)}` : 'Cloudflare reported an error';
      if (res.status === 429 || /4006|neuron|allocation|quota|limit/i.test(msg)) throw quota(false, msg);
      if (res.status === 404) throw keyRefused(msg); // wrong account id or model route: a setup problem, not a language problem
      if (!res.ok) {
        const e = statusError(res, b, msg);
        if (e.code === 'unsupported') withNote(e, msg); // a request the model rejects: shown by the probe, never logged as a problem
        throw e;
      }
      throw upstreamBad(first ? `Cloudflare error ${first.code || ''}`.trim() : 'Cloudflare reported an error');
    }
    if (res.status === 404) throw keyRefused('provider answered HTTP 404'); // wrong account id or model route
    if (!res.ok) throw statusError(res, b);
    const out = b?.result?.translated_text ?? b?.translated_text;
    if (typeof out !== 'string') throw upstreamBad();
    return out;
  }

  async function viaLibre(text, from, to) {
    const body = { q: text, source: from, target: to, format: 'text' };
    if (tc.libreKey) body.api_key = tc.libreKey;
    const res = await http(`${tc.libreUrl}/translate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const b = await json(res);
    if (!res.ok) throw statusError(res, b, typeof b?.error === 'string' ? `LibreTranslate error: ${safe(b.error, 100, text)}` : '');
    const out = b?.translatedText;
    if (typeof out !== 'string') throw upstreamBad();
    return out;
  }

  const providers = { mymemory: viaMyMemory, google: viaGoogle, azure: viaAzure, cloudflare: viaCloudflare, libretranslate: viaLibre };

  /** One real call to the provider, with the daily budget, quota memory and circuit breaker around it. */
  async function upstream(text, from, to) {
    rollDay();
    const t = now();
    if (state.quotaUntil > t) throw new TranslateError(429, 'quota', 'The free translation limit for today is used up. It resets later.', { retryAfter: Math.max(60, Math.ceil((state.quotaUntil - t) / 1000)) });
    if (tc.dailyChars > 0 && state.used + text.length > tc.dailyChars) {
      state.quotaUntil = t + secondsToUtcMidnight(t) * 1000;
      throw quota(true);
    }
    if (state.openUntil > t) throw new TranslateError(503, 'unavailable', 'Translation is paused for a moment because the service is not answering.', { retryAfter: Math.ceil((state.openUntil - t) / 1000) });
    state.calls += 1;
    try {
      const out = await providers[provider](text, from, to);
      state.fails = 0;
      state.note = '';
      state.used += text.length;
      return out;
    } catch (e) {
      const known = e instanceof TranslateError;
      // If a provider ever repeats what we sent, the person's words must not reach the status page or the log.
      if (known && e.note && text.length >= 4) e.note = e.note.split(text).join('…');
      if (known && e.note) state.note = e.note; // an unrelated failure (say, an unsupported language pair) must not wipe the reason
      if (known && e.code === 'quota') {
        state.quotaUntil = now() + (e.extra?.retryAfter || secondsToUtcMidnight(now())) * 1000;
      } else if (known && (e.code === 'unavailable' || e.code === 'upstream')) {
        state.fails += 1;
        if (state.fails >= BREAKER_FAILS) { state.openUntil = now() + BREAKER_OPEN_MS; state.fails = 0; }
      }
      const failure = known ? e : upstreamBad();
      logProblem(failure);
      throw failure;
    }
  }

  function remember(key, value) {
    cache.set(key, { value, at: now() });
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  }

  /** translate({ text, from, to }) -> { text, from, to, provider, cached, same } */
  async function translate({ text, from = 'auto', to }) {
    if (!enabled) throw new TranslateError(503, 'disabled', 'Translation is switched off on this server.');
    const f = normLang(from, { allowAuto: true });
    const g = normLang(to);
    if (!f || !g) throw new TranslateError(400, 'bad_request', 'Language codes look wrong.');
    const clean = cleanText(text, maxChars);
    if (!clean) throw new TranslateError(400, 'bad_request', 'There is no text to translate.');
    if (f !== 'auto' && base(f) === base(g)) return { text: clean, from: f, to: g, provider, cached: false, same: true };

    const key = `${f}|${g}|${clean}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < CACHE_TTL_MS) {
      state.cacheHits += 1;
      cache.delete(key);
      cache.set(key, hit); // keep recently used entries at the end
      return { text: hit.value, from: f, to: g, provider, cached: true, same: false };
    }
    if (hit) cache.delete(key);

    let p = inflight.get(key);
    if (!p) {
      p = upstream(clean, f, g).finally(() => inflight.delete(key));
      inflight.set(key, p);
    }
    const out = cleanText(await p, OUT_MAX);
    if (!out) throw upstreamBad();
    remember(key, out);
    return { text: out, from: f, to: g, provider, cached: false, same: false };
  }

  /** Numbers only. Never any text. */
  function status({ includeProbe = false } = {}) {
    rollDay();
    const s = {
      enabled,
      provider,
      maxChars,
      dailyChars: tc?.dailyChars || 0,
      usedToday: state.used,
      paused: state.quotaUntil > now() ? 'quota' : state.openUntil > now() ? 'errors' : null,
    };
    if (includeProbe) s.probe = state.probe ? { ok: state.probe.ok, code: state.probe.code, at: state.probe.at, ...(state.note && !state.probe.ok ? { note: state.note } : {}) } : null;
    return s;
  }

  /** Tiny real request to check that the provider and key work. Cached for 30 minutes so it cannot burn the quota. */
  async function probe() {
    if (!enabled) return { ok: false, code: 'disabled', at: now() };
    if (state.probe && now() - state.probe.at < PROBE_TTL_MS) return state.probe;
    let r;
    try {
      const out = await upstream('Hello', 'en', 'hi');
      r = { ok: Boolean(cleanText(out, 100)), code: 'ok', at: now() };
    } catch (e) {
      r = { ok: false, code: e instanceof TranslateError ? e.code : 'error', at: now() };
    }
    state.probe = r;
    return r;
  }

  return { provider, enabled, maxChars, translate, status, probe, stats: () => ({ ...state, cache: cache.size }) };
}
