// The server's side of the data Worker (cloudflare/data-worker): accounts, history, invitations, saved links.
// It sends a named operation and the key; nothing here is logged except the operation name and a short code.

export class DataError extends Error {
  constructor(code, message, status = 503) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const UNAVAILABLE = 'The account service is not answering. Please try again in a moment.';

export function createData(cfg = {}, { fetchImpl = fetch, log = () => {} } = {}) {
  const enabled = Boolean(cfg.enabled);

  async function call(op, args = {}) {
    if (!enabled) throw new DataError('accounts_off', 'Accounts are not switched on for this server.');
    let res;
    let body;
    try {
      res = await fetchImpl(cfg.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.key}` },
        body: JSON.stringify({ op, args }),
        signal: AbortSignal.timeout(cfg.timeoutMs || 8000),
        redirect: 'error', // the key must never follow a redirect
      });
      body = await res.json();
    } catch {
      log({ level: 'warn', msg: 'data_error', op, code: res ? 'bad_answer' : 'network' });
      throw new DataError('unavailable', UNAVAILABLE);
    }
    if (res.ok && body?.ok === true) return body.data || {};
    const code = typeof body?.code === 'string' && /^[a-z_]{1,30}$/.test(body.code) ? body.code : `http_${res.status}`;
    if (code === 'exists') throw new DataError('exists', 'That already exists.', 409);
    if (code === 'limit') throw new DataError('limit', 'That is the most this meeting can have.', 409);
    log({ level: 'warn', msg: 'data_error', op, code, status: res.status });
    throw new DataError('unavailable', UNAVAILABLE);
  }

  async function ping() {
    try {
      await call('ping');
      return { ok: true, code: 'ok' };
    } catch (e) {
      return { ok: false, code: e.code || 'error' };
    }
  }

  return { enabled, call, ping };
}
