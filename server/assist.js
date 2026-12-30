import { cleanText } from './security.js';
import { normLang } from './translate.js';

/**
 * The AI helper: "explain this simply" and "summarize the meeting".
 *
 * The models and the prompts live in the relay Worker (cloudflare/translate-relay/worker.js). This server only sends it
 * the text, with the same shared key as translation. Nothing is stored or logged: not the text, not the answer, not the key.
 */
export class AssistError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const ROUTE = '@talkworld/ai/assist';
export const MAX_EXPLAIN = 1000;
export const MAX_TRANSCRIPT = 8000;

/** Cuts to `max` UTF-16 units (what the Worker counts) without splitting an emoji in half. */
export function fit(s, max) {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** One line per thing said or typed; when it is too long, the oldest lines go first. */
export function cleanTranscript(raw, max = MAX_TRANSCRIPT) {
  const lines = String(raw ?? '').split(/\r?\n/).map((l) => fit(cleanText(l, 400), 400)).filter(Boolean);
  let size = -1; // no newline before the first line
  let from = lines.length;
  while (from > 0 && size + lines[from - 1].length + 1 <= max) size += lines[--from].length + 1;
  return lines.slice(from).join('\n');
}

const secondsToUtcMidnight = (t) => {
  const d = new Date(t);
  return Math.max(60, Math.ceil((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - t) / 1000));
};

/** A cleaned, capped string, or '' for anything that is not a string. */
const str = (v, max) => (typeof v === 'string' ? cleanText(v, max) : '');

/** Only the fields we expect, cleaned and capped; null when the answer is not usable. */
function shape(task, r) {
  if (!r || typeof r !== 'object') return null;
  const lang = normLang(r.lang) || 'en';
  if (task === 'explain') {
    const explanation = str(r.explanation, 900);
    if (!explanation) return null;
    const words = (Array.isArray(r.words) ? r.words : []).slice(0, 3)
      .map((w) => ({ word: str(w?.word, 60), meaning: str(w?.meaning, 300) }))
      .filter((w) => w.word && w.meaning);
    return { lang, explanation, words };
  }
  const list = (v) => (Array.isArray(v) ? v : []).slice(0, 8).map((x) => str(x, 400)).filter(Boolean);
  const out = { lang, topics: list(r.topics), decisions: list(r.decisions), next: list(r.next) };
  return out.topics.length + out.decisions.length + out.next.length ? out : null;
}

export function createAssist(ac, { fetchImpl = globalThis.fetch, now = Date.now, log = null } = {}) {
  const enabled = Boolean(ac?.enabled);
  const state = { day: '', explain: 0, summary: 0, quotaUntil: 0 };
  let lastLogged = { key: '', at: 0 };

  function rollDay() {
    const day = new Date(now()).toISOString().slice(0, 10);
    if (day !== state.day) Object.assign(state, { day, explain: 0, summary: 0, quotaUntil: 0 });
  }

  /** `note` is always one of our own fixed words, so it is safe in a log. */
  function problem(status, code, message, note, extra = {}) {
    const e = new AssistError(status, code, message, extra);
    e.note = note;
    return e;
  }
  const busy = (note) => problem(503, 'unavailable', 'The AI is not answering right now. Please try again.', note);
  const usedUp = (note) => problem(429, 'quota', 'The free AI limit for today is used up. It resets at 00:00 UTC.', note, { retryAfter: Math.min(900, secondsToUtcMidnight(now())) });

  function logProblem(e) {
    if (!log) return;
    const key = `${e.code}|${e.note || ''}`;
    if (key === lastLogged.key && now() - lastLogged.at < 10 * 60_000) return;
    lastLogged = { key, at: now() };
    log({ level: 'warn', msg: 'assist_error', code: e.code, ...(e.note ? { note: e.note } : {}) });
  }

  async function post(body, timeoutMs) {
    const url = `${ac.url}/accounts/${encodeURIComponent(ac.account)}/ai/run/${ROUTE}`;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let res;
    let data = null;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${ac.token}` },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
      data = await res.json().catch(() => null);
    } catch {
      throw busy(ctl.signal.aborted ? 'no answer in time' : 'could not connect');
    } finally {
      clearTimeout(timer);
    }
    if (res.ok && data?.success === true) return data.result;
    const code = data?.errors?.[0]?.code;
    if (res.status === 429 || code === 4006) throw usedUp('the daily free allowance is used up');
    if (res.status === 401 || res.status === 403) throw busy('the key was refused');
    if (res.status === 404) throw busy('the relay Worker has no assistant route (deploy the new Worker)');
    throw problem(502, 'upstream', 'The AI did not give an answer. Please try again.', `the relay answered HTTP ${res.status}`);
  }

  /** run({ task: 'explain' | 'summary', text, to }) with already cleaned text. */
  async function run({ task, text, to }) {
    if (!enabled) throw new AssistError(503, 'disabled', 'AI help is not switched on for this server.');
    rollDay();
    if (state.quotaUntil > now()) throw usedUp('the daily free allowance is used up');
    const daily = task === 'summary' ? ac.dailySummary : ac.dailyExplain;
    if (daily > 0 && state[task] >= daily) {
      throw new AssistError(429, 'quota', 'Today’s AI limit on this server is used up. It resets at 00:00 UTC.', { retryAfter: secondsToUtcMidnight(now()) });
    }
    state[task] += 1;
    try {
      const out = shape(task, await post({ task, text, to }, ac.timeoutMs));
      if (!out) throw problem(502, 'upstream', 'The AI did not give an answer. Please try again.', 'the answer had an unexpected shape');
      return out;
    } catch (e) {
      state[task] = Math.max(0, state[task] - 1); // a failed call does not use up the day
      if (e.code === 'quota') state.quotaUntil = now() + (e.extra?.retryAfter || 900) * 1000;
      logProblem(e);
      throw e;
    }
  }

  /** A free check that the Worker has the assistant route and accepts our key (no model is used). */
  async function ping() {
    if (!enabled) return { ok: false, code: 'disabled' };
    try {
      await post({ task: 'ping' }, 8000);
      return { ok: true, code: 'ok' };
    } catch (e) {
      return { ok: false, code: e.code || 'error', ...(e.note ? { note: e.note } : {}) };
    }
  }

  return { enabled, run, ping, stats: () => ({ ...state }) };
}
