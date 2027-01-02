// The Android app: the download, the link between app and site, and the installable-web-app icons.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { boot } from './helpers.mjs';

let t;
test.before(async () => { t = await boot(); });
test.after(async () => { await t.close(); });

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('the site names the Android app so its links can open full screen', async () => {
  const res = await fetch(t.base + '/.well-known/assetlinks.json');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/json/);
  const [entry] = await res.json();
  assert.deepEqual(entry.relation, ['delegate_permission/common.handle_all_urls']);
  assert.equal(entry.target.package_name, /package="([^"]+)"/.exec(read('android/AndroidManifest.xml'))[1]);
  assert.match(entry.target.sha256_cert_fingerprints[0], /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
});

test('the app, the manifest and the Java code agree on the live host', () => {
  const host = /HOST = "([^"]+)"/.exec(read('android/src/com/talkworld/ai/LauncherActivity.java'))[1];
  assert.ok(read('android/AndroidManifest.xml').includes(`android:host="${host}"`));
  assert.ok(read('android/res/values/values.xml').includes(`https://${host}`));
});

test('the APK is offered for download only when it is really there', async () => {
  const cfg = (await t.api('GET', '/api/config')).body;
  assert.equal(cfg.apk, true);
  const res = await fetch(t.base + '/talkworld.apk');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/vnd.android.package-archive');
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.equal(bytes.subarray(0, 2).toString(), 'PK');
});

test('every icon named by the web app manifest exists', async () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'));
  for (const icon of manifest.icons) {
    const res = await fetch(t.base + icon.src);
    assert.equal(res.status, 200, icon.src);
    assert.ok(res.headers.get('content-type').startsWith('image/'), icon.src);
    await res.arrayBuffer();
  }
});
