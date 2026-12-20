// Settings checks: common paste mistakes and unsafe production settings are called out in plain words,
// and a warning never repeats the value that was pasted (warnings end up in the server log).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, loadTranslateConfig } from '../server/config.js';

// Fake values, assembled at run time so no key-shaped text sits in the repository.
const ACCOUNT = '0123456789abcdef0123456789abcdef';
const body = (n = 40) => 'Qw3rTy'.repeat(10).slice(0, n);
const userToken = ['cf', 'ut_'].join('') + body();
const accountToken = ['cf', 'at_'].join('') + body();
const oldToken = body(40);
const globalKey = ['cf', 'k_'].join('') + body();
const dotted = ['AQ', 'Ab8' + body(36)].join('.');

const cf = (token, account = ACCOUNT) => ({ CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token });
const warningsFor = (env) => { const w = []; loadTranslateConfig(env, w); return w; };
const freshDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tw-cfg-'));

test('a correct Cloudflare account id and token (any of the three token shapes) give no warning', () => {
  for (const token of [userToken, accountToken, oldToken]) {
    assert.deepEqual(warningsFor(cf(token)), []);
    assert.equal(loadTranslateConfig(cf(token)).provider, 'cloudflare');
  }
});

test('a wrong Cloudflare account id is called out without repeating it', () => {
  const w = warningsFor(cf(userToken, 'not-a-real-account-id'));
  assert.equal(w.length, 1);
  assert.match(w[0], /CLOUDFLARE_ACCOUNT_ID/);
  assert.equal(w[0].includes('not-a-real-account-id'), false);
});

test('a Global API Key in the token box is explained, and not repeated', () => {
  const w = warningsFor(cf(globalKey));
  assert.equal(w.length, 1);
  assert.match(w[0], /Global API Key/);
  assert.match(w[0], /Workers AI/);
  assert.equal(w[0].includes(globalKey), false);
});

test('a value from another service (dotted key) is flagged as not a Cloudflare token', () => {
  const w = warningsFor(cf(dotted));
  assert.equal(w.length, 1);
  assert.match(w[0], /does not look like a Cloudflare API token/);
  assert.equal(w[0].includes(dotted), false);
});

test('a pasted "Bearer " prefix or a stray space is flagged', () => {
  for (const bad of [`Bearer ${userToken}`, `${userToken}  extra`]) {
    // the settings loader trims the ends, so only a space INSIDE the value (or a Bearer prefix) is left to flag
    const w = warningsFor(cf(bad));
    assert.equal(w.length, 1, bad.slice(0, 8));
    assert.match(w[0], /Bearer|space/);
    assert.equal(w[0].includes(userToken), false);
  }
});

test('half a Cloudflare setup is called out', () => {
  const w = warningsFor({ CLOUDFLARE_API_TOKEN: userToken });
  assert.ok(w.some((x) => /needs both CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN/.test(x)));
});

test('an unknown TRANSLATE_PROVIDER is named only when it looks like a plain word', () => {
  const plain = warningsFor({ TRANSLATE_PROVIDER: 'deepl' });
  assert.ok(plain.some((x) => /TRANSLATE_PROVIDER=deepl is not known/.test(x) && /cloudflare/.test(x)));
  const keyLike = 'sk-' + 'Q'.repeat(40);
  const hidden = warningsFor({ TRANSLATE_PROVIDER: keyLike });
  assert.equal(hidden.length, 1);
  assert.match(hidden[0], /\(unreadable\)/);
  assert.equal(hidden[0].includes(keyLike), false);
});

test('production: a missing APP_SECRET is flagged, a real one is not, and the value is never in a warning', () => {
  const without = loadConfig({ NODE_ENV: 'production', DATA_DIR: freshDir(), TRUST_PROXY: '1' });
  assert.equal(without.production, true);
  assert.equal(without.appSecretSource, 'file');
  assert.ok(without.warnings.some((x) => /APP_SECRET is not set/.test(x)));

  const value = 'a-long-test-signing-secret-' + 'f'.repeat(24);
  const withIt = loadConfig({ NODE_ENV: 'production', DATA_DIR: freshDir(), TRUST_PROXY: '1', APP_SECRET: value });
  assert.equal(withIt.appSecretSource, 'env');
  assert.equal(withIt.warnings.some((x) => /APP_SECRET/.test(x)), false);
  assert.equal(JSON.stringify(withIt.warnings).includes(value), false);

  const short = loadConfig({ NODE_ENV: 'production', DATA_DIR: freshDir(), APP_SECRET: 'tooshort' });
  assert.equal(short.appSecretSource, 'file', 'a too-short secret is ignored, as before');
  assert.equal(JSON.stringify(short.warnings).includes('tooshort'), false);
});

test('production: TRUST_PROXY=true is flagged (visitors could fake their address); a number is fine', () => {
  const secret = 's'.repeat(32);
  const flagged = loadConfig({ NODE_ENV: 'production', DATA_DIR: freshDir(), APP_SECRET: secret, TRUST_PROXY: 'true' });
  assert.equal(flagged.trustProxy, true);
  assert.ok(flagged.warnings.some((x) => /TRUST_PROXY=true/.test(x) && /TRUST_PROXY=1/.test(x)));

  const fine = loadConfig({ NODE_ENV: 'production', DATA_DIR: freshDir(), APP_SECRET: secret, TRUST_PROXY: '1' });
  assert.equal(fine.trustProxy, 1);
  assert.equal(fine.warnings.some((x) => /TRUST_PROXY/.test(x)), false);

  const dev = loadConfig({ DATA_DIR: freshDir(), APP_SECRET: secret, TRUST_PROXY: 'true' });
  assert.equal(dev.production, false);
  assert.equal(dev.warnings.some((x) => /TRUST_PROXY/.test(x)), false, 'local testing is left alone');
});
