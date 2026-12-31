// Optional accounts: register, sign in, a recovery code, meeting history, and a small admin view.
// Guests never need an account. Passwords and recovery codes are stored only as scrypt hashes, in the data Worker.
import { HttpError } from './errors.js';
import { DataError } from './data.js';
import {
  cleanText, cleanId, hashPassword, verifyPassword, signJwt, verifyJwt, newToken, randomString,
} from './security.js';

export const ACCOUNT_TTL_SEC = 30 * 86400;
export const MIN_PASSWORD = 8;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L: the code is written down by hand
const HOUR = 3600_000;

export function cleanEmail(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (s.length > 254) return '';
  return /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]{2,}$/.test(s) ? s : '';
}
export const cleanPassword = (v) => (typeof v === 'string' && v.length >= MIN_PASSWORD && v.length <= 128 ? v : null);
export const newRecoveryCode = () => [0, 1, 2, 3].map(() => randomString(CODE_ALPHABET, 5)).join('-');
export const plainCode = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 40);

/** A summary the host chose to keep: lines only, no control characters, not too long. */
export function cleanSummary(v, max = 4000) {
  return String(v ?? '').split('\n').map((l) => cleanText(l, 300)).filter(Boolean).slice(0, 60).join('\n').slice(0, max);
}

export const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, isAdmin: Boolean(u.is_admin) });

const bodyOf = (req) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});

function parseNames(v) {
  try {
    const list = JSON.parse(v);
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string').slice(0, 200) : [];
  } catch {
    return [];
  }
}

export function createAccounts({ cfg, data, hit, onRevoke = () => {} }) {
  let dummy = null; // checked when the email is unknown, so both cases take the same time
  const dummyHash = () => (dummy ||= hashPassword(newToken(16)));

  const issue = (u) => signJwt({ k: 'acct', u: u.id, v: u.token_version, exp: Math.floor(Date.now() / 1000) + ACCOUNT_TTL_SEC }, cfg.appSecret);

  async function call(op, args) {
    try {
      return await data.call(op, args);
    } catch (e) {
      if (e instanceof DataError) throw new HttpError(e.status, e.code, e.message);
      throw e;
    }
  }

  const off = () => new HttpError(503, 'accounts_off', 'Accounts are not switched on for this server.');

  /** Who is signed in, from the x-account-token header. null = nobody (or an old or turned-off account). */
  async function accountOf(req) {
    if (!data?.enabled) return null;
    const raw = String(req.get('x-account-token') || '');
    if (!raw || raw.length > 1000) return null;
    const c = verifyJwt(raw, cfg.appSecret);
    if (!c || c.k !== 'acct' || !cleanId(c.u)) return null;
    const { user } = await call('user.byId', { id: c.u });
    return user && !user.disabled && user.token_version === c.v ? user : null;
  }

  async function requireAccount(req) {
    if (!data?.enabled) throw off();
    const u = await accountOf(req);
    if (!u) throw new HttpError(401, 'signed_out', 'Please sign in again.');
    return u;
  }

  async function requireAdmin(req) {
    const u = await requireAccount(req);
    if (!u.is_admin) throw new HttpError(403, 'admin_only', 'Only an admin can do this.');
    return u;
  }

  /** The signed-in person must type their password again for changes that matter. */
  async function confirmPassword(req, res, user, password) {
    hit(res, `pw:${user.id}`, 8, 10 * 60_000, 'Too many tries. Wait a few minutes and try again.');
    const pw = typeof password === 'string' && password.length <= 128 ? password : '';
    if (!pw || !(await verifyPassword(pw, user.pass_salt, user.pass_hash))) {
      throw new HttpError(403, 'wrong_password', 'That password is not correct.');
    }
  }

  function mount(app, { limit }) {
    const guard = [limit('acct', 120), (req, res, next) => next(data?.enabled ? undefined : off())];

    app.post('/api/account/register', ...guard, async (req, res) => {
      const b = bodyOf(req);
      hit(res, `reg:${req.ip}`, 10, HOUR, 'Too many new accounts from here. Please try later.');
      const email = cleanEmail(b.email);
      if (!email) throw new HttpError(400, 'bad_email', 'Enter a real email address.');
      const name = cleanText(b.name, 40);
      if (!name) throw new HttpError(400, 'name_required', 'Please enter your name.');
      const pw = cleanPassword(b.password);
      if (!pw) throw new HttpError(400, 'weak_password', 'The password needs 8 to 128 characters.');
      const code = newRecoveryCode();
      const [pass, rec] = await Promise.all([hashPassword(pw), hashPassword(plainCode(code))]);
      const id = `a_${newToken(12)}`;
      try {
        await data.call('user.create', { id, email, name, passSalt: pass.salt, passHash: pass.hash, recSalt: rec.salt, recHash: rec.hash, at: Date.now() });
      } catch (e) {
        if (e.code === 'exists') throw new HttpError(409, 'email_taken', 'That email already has an account. Sign in instead.');
        if (e instanceof DataError) throw new HttpError(e.status, e.code, e.message);
        throw e;
      }
      const user = { id, email, name, token_version: 1, is_admin: 0 };
      res.status(201).json({ token: issue(user), user: publicUser(user), recoveryCode: code });
    });

    app.post('/api/account/login', ...guard, async (req, res) => {
      const b = bodyOf(req);
      const email = cleanEmail(b.email);
      const pw = typeof b.password === 'string' && b.password.length <= 128 ? b.password : '';
      if (!email || !pw) throw new HttpError(400, 'bad_request', 'Enter your email and password.');
      const wait = 'Too many tries. Wait a few minutes and try again.';
      hit(res, `login:${req.ip}:${email}`, 8, 10 * 60_000, wait);
      hit(res, `login-ip:${req.ip}`, 40, HOUR, wait);
      hit(res, `login-email:${email}`, 30, HOUR, wait);
      const { user } = await call('user.byEmail', { email });
      const d = user ? null : await dummyHash();
      const ok = await verifyPassword(pw, user ? user.pass_salt : d.salt, user ? user.pass_hash : d.hash);
      if (!user || !ok) throw new HttpError(401, 'wrong_login', 'That email or password is not correct.');
      if (user.disabled) throw new HttpError(403, 'account_off', 'This account is turned off.');
      await call('user.touchLogin', { id: user.id, at: Date.now() }).catch(() => {});
      res.json({ token: issue(user), user: publicUser(user) });
    });

    // Forgot password: the recovery code shown at sign-up sets a new one (and a new code).
    app.post('/api/account/recover', ...guard, async (req, res) => {
      const b = bodyOf(req);
      const email = cleanEmail(b.email);
      const code = plainCode(b.recoveryCode);
      if (!email || code.length !== 20) throw new HttpError(400, 'bad_request', 'Enter your email and the recovery code you saved.');
      const pw = cleanPassword(b.newPassword);
      if (!pw) throw new HttpError(400, 'weak_password', 'The password needs 8 to 128 characters.');
      const wait = 'Too many tries. Please try again later.';
      hit(res, `recover:${req.ip}`, 10, HOUR, wait);
      hit(res, `recover-email:${email}`, 10, HOUR, wait);
      const { user } = await call('user.byEmail', { email });
      const d = user ? null : await dummyHash();
      const ok = await verifyPassword(code, user ? user.recovery_salt : d.salt, user ? user.recovery_hash : d.hash);
      if (!user || !ok) throw new HttpError(401, 'wrong_code', 'That email and recovery code do not match.');
      if (user.disabled) throw new HttpError(403, 'account_off', 'This account is turned off.');
      const next = newRecoveryCode();
      const [pass, rec] = await Promise.all([hashPassword(pw), hashPassword(plainCode(next))]);
      await call('user.setRecovery', { id: user.id, recSalt: rec.salt, recHash: rec.hash });
      const { version } = await call('user.setPassword', { id: user.id, passSalt: pass.salt, passHash: pass.hash });
      const u = { ...user, token_version: version };
      res.json({ token: issue(u), user: publicUser(u), recoveryCode: next });
    });

    app.get('/api/account/me', ...guard, async (req, res) => {
      res.json({ user: publicUser(await requireAccount(req)) });
    });

    app.post('/api/account/password', ...guard, async (req, res) => {
      const u = await requireAccount(req);
      const b = bodyOf(req);
      await confirmPassword(req, res, u, b.current);
      const pw = cleanPassword(b.newPassword);
      if (!pw) throw new HttpError(400, 'weak_password', 'The password needs 8 to 128 characters.');
      const pass = await hashPassword(pw);
      const { version } = await call('user.setPassword', { id: u.id, passSalt: pass.salt, passHash: pass.hash });
      res.json({ token: issue({ ...u, token_version: version }) });
    });

    app.post('/api/account/recovery-code', ...guard, async (req, res) => {
      const u = await requireAccount(req);
      await confirmPassword(req, res, u, bodyOf(req).password);
      const code = newRecoveryCode();
      const rec = await hashPassword(plainCode(code));
      await call('user.setRecovery', { id: u.id, recSalt: rec.salt, recHash: rec.hash });
      res.json({ recoveryCode: code });
    });

    app.post('/api/account/logout-all', ...guard, async (req, res) => {
      const u = await requireAccount(req);
      await call('user.bumpVersion', { id: u.id });
      res.json({ ok: true });
    });

    app.post('/api/account/delete', ...guard, async (req, res) => {
      const u = await requireAccount(req);
      await confirmPassword(req, res, u, bodyOf(req).password);
      await call('user.delete', { id: u.id });
      onRevoke(u.id);
      res.json({ ok: true });
    });

    /* ---- meeting history ---- */
    app.get('/api/history', ...guard, async (req, res) => {
      const u = await requireAccount(req);
      const { meetings } = await call('meeting.list', { owner: u.id, limit: 50 });
      res.json({
        meetings: meetings.map((m) => ({
          id: m.id,
          title: m.title,
          createdAt: m.created_at,
          endedAt: m.ended_at,
          participants: parseNames(m.participants),
          summary: m.summary || '',
          invites: m.invites,
          joined: m.joined,
        })),
      });
    });

    app.delete('/api/history/:id', ...guard, async (req, res) => {
      const u = await requireAccount(req);
      const id = cleanId(req.params.id);
      if (!id) throw new HttpError(404, 'not_found', 'Meeting not found.');
      await call('meeting.delete', { owner: u.id, id });
      res.json({ ok: true });
    });

    app.post('/api/history/:id/summary', ...guard, async (req, res) => {
      const u = await requireAccount(req);
      const id = cleanId(req.params.id);
      const summary = cleanSummary(bodyOf(req).summary);
      if (!id || !summary) throw new HttpError(400, 'bad_request', 'There is nothing to save.');
      const { changed } = await call('meeting.setSummary', { owner: u.id, id, summary });
      if (!changed) throw new HttpError(404, 'not_in_history', 'This meeting is not in your history.');
      res.json({ ok: true });
    });

    /* ---- admin ---- */
    app.get('/api/admin/stats', ...guard, async (req, res) => {
      await requireAdmin(req);
      res.json(await call('admin.stats', {}));
    });

    app.get('/api/admin/users', ...guard, async (req, res) => {
      await requireAdmin(req);
      const { users } = await call('admin.users', { limit: 200, offset: 0 });
      res.json({
        users: users.map((u) => ({
          id: u.id, email: u.email, name: u.name, isAdmin: Boolean(u.is_admin), disabled: Boolean(u.disabled),
          createdAt: u.created_at, lastLoginAt: u.last_login_at, meetings: u.meetings,
        })),
      });
    });

    app.post('/api/admin/users/:id/disabled', ...guard, async (req, res) => {
      const admin = await requireAdmin(req);
      const id = cleanId(req.params.id);
      if (!id) throw new HttpError(404, 'not_found', 'No such account.');
      if (id === admin.id) throw new HttpError(400, 'not_yourself', 'You cannot turn off your own account.');
      const disabled = bodyOf(req).disabled === true;
      const { changed } = await call('admin.setDisabled', { id, disabled });
      if (!changed) throw new HttpError(404, 'not_found', 'No such account, or it is an admin.');
      if (disabled) onRevoke(id);
      res.json({ ok: true });
    });
  }

  return { accountOf, requireAccount, mount };
}
