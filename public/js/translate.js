/* TalkWorld AI - live translation of captions and chat (TEXT only).
 *
 * What it does: when a person speaks with captions on, their browser turns the voice into text. Everyone who has
 * translation on gets that text translated into their own language (through this server, which asks a translation
 * provider), and can optionally hear it read aloud by their own device's voice.
 * What it does NOT do: it does not translate voice to voice, and it does not copy anyone's voice.
 *
 * Nothing is sent until the person agrees once (a pop-up that names the translation service). Private messages are
 * only translated when the person taps Translate on that message, never automatically.
 */
(function (global) {
  'use strict';
  const TW = global.TW;
  const { h } = TW;

  const base = (c) => String(c || '').toLowerCase().split('-')[0];

  /* ---------------------------------------------------------------------------------------------
   * The client: remembers answers, shares one request between identical asks, and backs off politely
   * when the server says "slow down" or "the free limit is used up".
   * call({ text, from, to }) must return a promise of { text, same }.
   * ------------------------------------------------------------------------------------------- */
  function makeTranslateClient({ call, now = Date.now, max = 400 }) {
    const cache = new Map();
    const inflight = new Map();
    const unsupported = new Set();
    let pausedUntil = 0;
    let pausedFor = '';
    let off = false;

    const fail = (code, retryAfter) => Object.assign(new Error(code), { code, retryAfter: retryAfter || 0 });

    function pause(code, seconds) {
      pausedFor = code;
      pausedUntil = Math.max(pausedUntil, now() + Math.max(1, seconds) * 1000);
    }

    async function translate(text, from, to) {
      const clean = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
      if (!clean) return { text: '', same: true };
      const f = String(from || 'auto').toLowerCase();
      const g = String(to || 'en').toLowerCase();
      if (f !== 'auto' && base(f) === base(g)) return { text: clean, same: true };
      const key = f + '|' + g + '|' + clean;
      const hit = cache.get(key);
      if (hit !== undefined) {
        cache.delete(key);
        cache.set(key, hit);
        return { text: hit, same: hit === clean, cached: true };
      }
      if (off) throw fail('disabled');
      if (unsupported.has(f + '|' + g)) throw fail('unsupported');
      if (now() < pausedUntil) throw fail(pausedFor, Math.ceil((pausedUntil - now()) / 1000));
      let p = inflight.get(key);
      if (!p) {
        p = (async () => {
          try {
            const r = await call({ text: clean, from: f, to: g });
            const out = String((r && r.text) || '').trim();
            if (!out) throw fail('upstream');
            cache.set(key, out);
            if (cache.size > max) cache.delete(cache.keys().next().value);
            return out;
          } catch (e) {
            const code = (e && e.code) || 'unavailable';
            const wait = Number(e && e.extra && e.extra.retryAfter) || 0;
            if (code === 'quota') pause('quota', Math.max(60, wait || 3600));
            else if (code === 'rate_limited') pause('rate_limited', wait || 10);
            else if (code === 'disabled') off = true;
            else if (code === 'unsupported') unsupported.add(f + '|' + g);
            else if (code === 'bad_session' || code === 'removed') pause(code, 120);
            else if (code !== 'bad_request') pause('unavailable', 15);
            throw Object.assign(new Error(code), { code, retryAfter: wait });
          } finally {
            inflight.delete(key);
          }
        })();
        inflight.set(key, p);
      }
      const out = await p;
      return { text: out, same: out === clean };
    }

    return {
      translate,
      status: () => ({ paused: now() < pausedUntil ? pausedFor : null, off, cached: cache.size }),
      reset() { pausedUntil = 0; pausedFor = ''; off = false; unsupported.clear(); },
    };
  }
  TW.makeTranslateClient = makeTranslateClient;

  const Room = TW.Room;
  if (!Room) return; // (unit tests load only the part above)

  const PROVIDER_NAMES = { mymemory: 'MyMemory (free)', google: 'Google Translate', azure: 'Microsoft Translator', cloudflare: 'Cloudflare Workers AI', libretranslate: 'LibreTranslate' };
  const ERR_TEXT = {
    quota: '🌐 Today’s free translation limit is used up. It resets later',
    rate_limited: '🌐 Too many translations at once. Please wait a moment',
    unsupported: '🌐 This language pair is not supported',
    disabled: '🌐 Translation is switched off on this server',
    bad_session: '🌐 Your session expired. Please join again',
    removed: '🌐 Your session expired. Please join again',
    unavailable: '🌐 Translation is not answering right now. Please try again',
  };

  const X = {
    /* ================= state ================= */
    trInit() {
      if (this.tr) return this.tr;
      const cfg = this.cfgTranslate || {};
      const t = {
        server: Boolean(cfg.enabled) && typeof this.backend.translate === 'function' && this.j.mode !== 'local',
        provider: String(cfg.provider || ''),
        ok: TW.store.get('tr.ok', false) === true,
        chat: TW.store.get('tr.chat', false) === true,
        speak: TW.store.get('tr.speak', false) === true,
        orig: TW.store.get('tr.orig', true) !== false,
        client: null,
        queue: 0,
        endedAt: 0,
        noVoice: false,
        errAt: {},
      };
      t.client = makeTranslateClient({ call: (body) => this.backend.translate(this.meetingId, this.j.session, body) });
      this.tr = t;
      return t;
    },

    trAvailable() { return this.trInit().server; },
    trActive() { const t = this.trInit(); return t.server && t.ok; },

    peerLang(id) {
      if (id === this.self.id) return String(this.self.lang || 'en').toLowerCase();
      const p = this.getPeer(id);
      const l = p && ((p.state && p.state.lang) || p.lang);
      return l ? String(l).toLowerCase() : 'auto';
    },

    /** true when words from this person need translating for me (their language is known and different from mine) */
    trNeeds(from) {
      const f = this.peerLang(from);
      return f !== 'auto' && base(f) !== base(this.self.lang);
    },

    translateText(text, from) { return this.trInit().client.translate(text, from, this.self.lang); },

    /** one friendly message per kind of problem every 30 seconds, never the text itself */
    trNoteError(e) {
      const t = this.trInit();
      const code = (e && e.code) || 'unavailable';
      const msg = ERR_TEXT[code] || ERR_TEXT.unavailable;
      const now = Date.now();
      if (now - (t.errAt[code] || 0) < 30000) return;
      t.errAt[code] = now;
      this.toast(msg, 'warn');
    },

    /* ================= the agreement pop-up ================= */
    trConsent() {
      const t = this.trInit();
      if (t.ok) return Promise.resolve(true);
      return new Promise((resolve) => {
        let answered = false;
        const answer = (v) => { if (answered) return; answered = true; resolve(v); };
        TW.modal({
          title: '🌐 Turn on translation?',
          body: h('div', { class: 'tr-consent' },
            h('p', null, 'TalkWorld will translate other people’s live captions, and chat messages you tap Translate on, into your language.'),
            h('p', null, 'Only text is sent to the translation service, through this TalkWorld server. Your voice and video are never sent to it.'),
            TW.env.speech ? h('p', null, 'Your own captions use your browser’s speech service, which may send your voice to its provider.') : null,
            h('p', { class: 'muted' }, 'Translation service: ', h('b', { class: 'name' }, PROVIDER_NAMES[t.provider] || t.provider || '—')),
            h('p', { class: 'muted' }, 'Translations can be wrong. For important things, ask the person again.')),
          actions: [
            { label: 'Not now', kind: 'ghost', onClick: () => answer(false) },
            { label: 'Turn on', kind: 'primary', onClick: () => { this.trSet(true); answer(true); } },
          ],
          onClose: () => setTimeout(() => answer(false), 0), // runs after a button's own handler, so Turn on wins
        });
      });
    },

    trSet(on) {
      const t = this.trInit();
      t.ok = Boolean(on);
      TW.store.set('tr.ok', t.ok);
      if (!t.ok) { try { global.speechSynthesis && global.speechSynthesis.cancel(); } catch { /* ignore */ } t.queue = 0; }
      if (this._trRender) this._trRender();
      this.updateControls();
    },

    /** One tap: agree (first time), translate what I receive, and caption my own voice so others can translate it. */
    /** One tap: translate what others say and read it aloud in my language (this device's own voice). */
    async voiceTranslate() {
      TW.store.set('tr.speak', true);
      if (this.tr) this.tr.speak = true;
      await this.toggleTranslate(true);
      if (this.trActive()) this.toast('🗣️ Translations will be read aloud. Headphones work best.', 'good', 5000);
    },

    async toggleTranslate(forceOn) {
      const t = this.trInit();
      if (!t.server) { this.toast('🌐 Translation is not available here', 'warn'); return; }
      if (this.trActive() && !forceOn) { this.trSet(false); this.toast('🌐 Translation is off'); return; }
      if (!(await this.trConsent())) { if (this._trRender) this._trRender(); return; }
      t.client.reset();
      this.toast('🌐 Translation is on');
      if (TW.env.speech) {
        if (!this.my.captions) this.setCaptions(true);
      } else {
        this.toast('📝 This browser cannot caption your own voice (try Chrome). You can still read translations of others.', 'info', 6000);
      }
    },

    /* ================= captions of other people ================= */
    /** onCaption hook: returns true when it handled a caption from someone else */
    trCaption(m) {
      if (!this.trActive() || !this.trNeeds(m.from)) return false;
      const t = this.tr;
      const prev = this.caps.get(m.from);
      const e = prev && prev.tl ? prev : { tl: true, name: m.name, done: [], text: '', ts: 0 };
      e.name = m.name;
      e.ts = Date.now();
      if (m.final) {
        e.text = '';
        const item = { orig: m.text, tr: null, same: false, bad: false };
        e.done.push(item);
        if (e.done.length > 2) e.done.shift();
        this.caps.set(m.from, e);
        this.renderCaptions();
        this.translateText(m.text, this.peerLang(m.from)).then((r) => {
          item.tr = r.text;
          item.same = Boolean(r.same);
          e.ts = Date.now();
          this.renderCaptions();
          if (t.speak && !r.same) this.speak(r.text, this.self.lang);
        }).catch((err) => {
          item.bad = true;
          this.trNoteError(err);
          this.renderCaptions();
        });
      } else {
        e.text = m.text;
        this.caps.set(m.from, e);
        this.renderCaptions();
      }
      return true;
    },

    /** one caption row (called by renderCaptions) */
    capEl(l) {
      if (!l.tl) return h('div', null, h('b', null, l.name), l.text);
      const t = this.trInit();
      const main = [];
      const orig = [];
      for (const d of l.done) {
        if (d.tr && !d.same) { main.push(d.tr); orig.push(d.orig); } else main.push(d.orig);
      }
      const row = h('div', { class: 'cap-tl' }, h('b', null, l.name), h('span', { class: 'cap-main' }, main.join(' ')));
      if (l.text) row.append(' ', h('span', { class: 'cap-interim' }, l.text));
      if (l.done.some((d) => !d.tr && !d.bad)) row.append(' ', h('span', { class: 'cap-wait', 'aria-hidden': 'true' }, '🌐…'));
      if (t.orig && orig.length) row.append(h('small', { class: 'cap-orig' }, orig.join(' ')));
      return row;
    },

    /* ================= read aloud (this device's own voice; it is not the speaker's voice) ================= */
    speak(text, lang) {
      const t = this.trInit();
      if (!TW.env.tts || !text) return false;
      const ss = global.speechSynthesis;
      const want = base(lang);
      let voices = [];
      try { voices = ss.getVoices() || []; } catch { /* ignore */ }
      if (voices.length && !voices.some((v) => base(v.lang) === want)) {
        if (!t.noVoice) { t.noVoice = true; this.toast('🔊 No voice for your language on this device. You can add one in your device’s speech settings', 'warn', 6000); }
        return false;
      }
      try {
        if (t.queue >= 2) { ss.cancel(); t.queue = 0; }
        const u = new global.SpeechSynthesisUtterance(text);
        u.lang = TW.langTag(lang);
        t.queue += 1;
        const done = () => { t.queue = Math.max(0, t.queue - 1); t.endedAt = Date.now(); };
        u.onend = done;
        u.onerror = done;
        ss.speak(u);
        return true;
      } catch {
        return false;
      }
    },

    /** true while this device is talking (and just after): my own speech recognition ignores that so it cannot caption the voice it hears */
    ttsQuiet() {
      const t = this.tr;
      return Boolean(t && (t.queue > 0 || Date.now() - t.endedAt < 900));
    },

    /* ================= chat ================= */
    /** adds the Translate button / translated text to a message bubble (called by msgEl) */
    trMsgExtras(el, m) {
      if (m.sys || m.self || !this.trAvailable()) return;
      const slot = h('div', { class: 'msg-tr-slot' });
      el.append(slot);
      m.el = el;
      this.trPaint(m);
    },

    trPaint(m) {
      const el = m.el;
      const slot = el && el.querySelector('.msg-tr-slot');
      if (!slot) return;
      slot.replaceChildren();
      if (m.tr) {
        slot.append(h('div', { class: 'msg-tr' }, m.tr),
          h('div', { class: 'msg-acts' },
            TW.env.tts ? h('button', { type: 'button', class: 'linkbtn', onclick: () => this.speak(m.tr, this.self.lang) }, '🔊 ' + TW.t('Listen')) : null,
            h('button', { type: 'button', class: 'linkbtn', onclick: () => { m.tr = ''; this.trPaint(m); } }, '✖ ' + TW.t('Hide translation'))));
      } else if (m.trBusy) {
        slot.append(h('div', { class: 'msg-acts muted' }, '🌐 ' + TW.t('Translating') + '…'));
      } else {
        const f = this.peerLang(m.from);
        if (f === 'auto' || base(f) !== base(this.self.lang)) {
          slot.append(h('div', { class: 'msg-acts' }, h('button', { type: 'button', class: 'linkbtn', onclick: () => this.trChat(m) }, '🌐 ' + TW.t('Translate'))));
        }
      }
    },

    async trChat(m, { auto = false } = {}) {
      if (!auto && !(await this.trConsent())) return;
      m.trBusy = true;
      this.trPaint(m);
      try {
        const r = await this.translateText(m.text, this.peerLang(m.from));
        m.tr = r.same ? '' : r.text;
        if (r.same && !auto) this.toast('🌐 That message is already in your language');
      } catch (e) {
        if (!auto || (e && e.code === 'quota')) this.trNoteError(e);
      }
      m.trBusy = false;
      this.trPaint(m);
    },

    /** onChat hook: new public messages from others are translated at once when the person chose that */
    trAutoChat(msg) {
      const t = this.trInit();
      if (!t.chat || !this.trActive() || msg.dm || msg.self || msg.sys || !this.trNeeds(msg.from)) return;
      this.trChat(msg, { auto: true });
    },

    /* ================= settings ================= */
    trSettings() {
      const t = this.trInit();
      if (!t.server) return [];
      const box = h('div', { class: 'tr-settings' });
      const row = (label, checked, onchange, disabled) => {
        const i = h('input', { type: 'checkbox', checked, disabled, onchange: () => onchange(i.checked) });
        return h('label', { class: 'check' }, i, h('span', null, label));
      };
      const save = (k, v) => { t[k] = v; TW.store.set('tr.' + k, v); };
      const render = () => {
        const on = this.trActive();
        box.replaceChildren(
          row('🌐 Translate what others say and write into my language', on, async (v) => { if (v) await this.toggleTranslate(true); else this.trSet(false); render(); }),
          row('💬 Translate new chat messages automatically', t.chat, (v) => save('chat', v), !on),
          TW.env.tts ? row('🔊 Read translations aloud', t.speak, (v) => save('speak', v), !on) : null,
          row('🔤 Show the original words too', t.orig, (v) => { save('orig', v); this.renderCaptions(); }, !on),
          h('div', { class: 'note' }, '🌐 Only text is translated, through this server and the translation service named when you turn it on. Private messages are translated only when you tap Translate on them. Reading aloud uses this device’s own voice, not the speaker’s. Translations can be wrong.'));
      };
      this._trRender = render;
      render();
      return [h('div', { class: 'section-title' }, '🌐 Live translation'), box];
    },
  };

  for (const k of Object.getOwnPropertyNames(X)) Object.defineProperty(Room.prototype, k, Object.getOwnPropertyDescriptor(X, k));
})(window);
