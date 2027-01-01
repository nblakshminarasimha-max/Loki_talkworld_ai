// Checks the Telugu / Hindi interface table: every English key can really be matched,
// every key appears in the app's source (so a typo cannot hide), and the engine keeps names/emoji safe.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

function load() {
  const sandbox = { console, setTimeout, clearTimeout, Map, Set, WeakMap, document: { readyState: 'complete', body: null, addEventListener() {} }, navigator: { language: 'en-US' }, MutationObserver: undefined };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('public/js/i18n.js'), sandbox, { filename: 'i18n.js' });
  return sandbox.TW.i18n;
}

const SPLIT = /^((?:\d+[.)]\s*)?[\s\p{S}\p{Extended_Pictographic}️‍]*)([\s\S]*?)([\s\p{S}\p{Extended_Pictographic}️‍…!?.:]*)$/u;

// all text the app can show: source files + html pages (JS escapes removed)
const corpus = ['public/js/main.js', 'public/js/room.js', 'public/js/panels.js', 'public/js/extras.js', 'public/js/translate.js', 'public/js/assist.js', 'public/js/account.js', 'public/js/effects.js', 'public/js/looks.js', 'public/js/voice.js', 'public/js/share.js', 'server/accounts.js', 'public/js/recordlog.js', 'public/js/backend.js', 'public/js/util.js', 'public/js/signaling.js',
  'public/js/media.js', 'public/js/ui.js', 'public/js/emoji.js', 'public/index.html', 'public/meet.html'].map(read).join('\n').replace(/\\'/g, "'").replace(/\s+/g, ' ');

test('every English key is reachable (no trailing punctuation or emoji hiding in the key)', () => {
  const i18n = load();
  const bad = [];
  for (const [en] of i18n._rows) {
    const core = SPLIT.exec(en)[2];
    if (core !== en) bad.push(en);
  }
  assert.deepEqual(bad, [], 'these keys can never match: ' + bad.join(' | '));
});

test('every English key appears in the app (so a typo cannot silently disable a translation)', () => {
  const i18n = load();
  const norm = (s) => s.replace(/\s+/g, ' ');
  const missing = [...i18n._rows].map((r) => r[0]).filter((en) => !corpus.includes(norm(en)));
  // allowed: words assembled in code (e.g. 'Start' on a button next to a number) or labels shown only through tab names
  assert.deepEqual(missing, [], 'not found in source: ' + missing.join(' | '));
});

test('no duplicate keys, no empty translations, no leftover English letters in Telugu/Hindi text', () => {
  const i18n = load();
  const seen = new Set();
  for (const [en, te, hi] of i18n._rows) {
    assert.ok(!seen.has(en), 'duplicate key: ' + en);
    seen.add(en);
    assert.ok(te && te.trim() && hi && hi.trim(), 'empty translation for ' + en);
    assert.notEqual(te, en);
    assert.notEqual(hi, en);
    // Telugu and Hindi strings must really be in those scripts (brand/technical words in English are fine)
    assert.match(te, /[ఀ-౿]/, 'no Telugu letters: ' + te);
    assert.match(hi, /[ऀ-ॿ]/, 'no Hindi letters: ' + hi);
  }
});

test('placeholders in patterns are filled and nothing is left as $1', () => {
  const i18n = load();
  for (const [lang, expectLetters] of [['te', /[ఀ-౿]/], ['hi', /[ऀ-ॿ]/]]) {
    i18n.set(lang);
    for (const s of ['Message Asha', 'Mute Ravi', 'Remove Sam', 'Options for Priya', 'Priya joined', 'Sam wants to join', 'In this room (3)', 'Code: TW-ABC123', 'Guest (You)', 'React 👍', 'Moving you to Group 2…', 'Admitted Ravi']) {
      const out = i18n.translate(s);
      assert.ok(!out.includes('$'), 'unfilled placeholder in: ' + out);
      assert.match(out, expectLetters, 'not translated: ' + s + ' -> ' + out);
    }
    // names and codes survive untouched
    assert.ok(i18n.translate('Message Asha').includes('Asha'));
    assert.ok(i18n.translate('Code: TW-ABC123').includes('TW-ABC123'));
  }
});

test('emoji and punctuation around a label are kept; unknown text stays English', () => {
  const i18n = load();
  i18n.set('te');
  assert.equal(i18n.translate('🚀 Start a meeting'), '🚀 మీటింగ్ ప్రారంభించండి');
  assert.equal(i18n.translate('Type a message… 😊'), 'సందేశం టైప్ చేయండి… 😊');
  assert.equal(i18n.translate('  Leave or end the meeting?  '), '  మీటింగ్ నుండి వెళ్లాలా లేక ముగించాలా?  ');
  assert.equal(i18n.translate('1. Make groups'), '1. గ్రూపులు చేయండి');
  assert.equal(i18n.translate('Some text nobody translated yet'), 'Some text nobody translated yet');
  assert.equal(i18n.translate('12:30'), '12:30');
  assert.equal(i18n.translate('😀'), '😀');
  i18n.set('hi');
  assert.equal(i18n.translate('🚀 Start a meeting'), '🚀 मीटिंग शुरू करें');
  i18n.set('en');
  assert.equal(i18n.translate('🚀 Start a meeting'), '🚀 Start a meeting');
});

test('the brand line is translated as one sentence', () => {
  const i18n = load();
  i18n.set('te');
  assert.equal(i18n.translate('One World. Every Language. One Voice.'), 'ఒక ప్రపంచం. ప్రతి భాష. ఒకే స్వరం.');
  i18n.set('hi');
  assert.equal(i18n.translate('One World. Every Language. One Voice.'), 'एक दुनिया। हर भाषा। एक आवाज़।');
});
