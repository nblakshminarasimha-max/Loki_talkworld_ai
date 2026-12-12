/* TalkWorld AI - shared helpers.
 * Everything is written defensively: it must keep working inside sandboxed
 * iframes (no storage, no clipboard, no history API) without throwing. */
(function (global) {
  'use strict';
  const TW = (global.TW = global.TW || {});

  /* ---------- environment ---------- */
  const safe = (fn, def) => { try { return fn(); } catch { return def; } };
  TW.env = {
    secure: safe(() => global.isSecureContext !== false, true),
    media: safe(() => Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia), false),
    display: safe(() => Boolean(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia), false),
    rtc: safe(() => typeof RTCPeerConnection === 'function', false),
    bc: safe(() => { if (typeof BroadcastChannel !== 'function') return false; const c = new BroadcastChannel('tw-probe'); c.close(); return true; }, false),
    framed: safe(() => global.top !== global.self, true),
    opaque: safe(() => location.origin === 'null' || location.protocol === 'about:', false),
    touch: safe(() => matchMedia('(pointer:coarse)').matches, false),
    mobile: safe(() => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent), false),
    speech: safe(() => Boolean(global.SpeechRecognition || global.webkitSpeechRecognition), false),
    tts: safe(() => Boolean(global.speechSynthesis && global.SpeechSynthesisUtterance), false),
    share: safe(() => typeof navigator.share === 'function', false),
    fullscreen: safe(() => Boolean(document.documentElement.requestFullscreen), false),
  };

  /* ---------- storage that never throws ---------- */
  const mem = new Map();
  const ls = safe(() => {
    const s = global.localStorage;
    s.setItem('__tw', '1');
    s.removeItem('__tw');
    return s;
  }, null);
  TW.store = {
    persistent: Boolean(ls),
    get(key, def = null) {
      try {
        if (ls) {
          const v = ls.getItem('tw.' + key);
          if (v !== null) return JSON.parse(v);
        }
      } catch { /* fall through */ }
      return mem.has(key) ? mem.get(key) : def;
    },
    set(key, val) {
      mem.set(key, val);
      try { if (ls) ls.setItem('tw.' + key, JSON.stringify(val)); } catch { /* ignore */ }
    },
    del(key) {
      mem.delete(key);
      try { if (ls) ls.removeItem('tw.' + key); } catch { /* ignore */ }
    },
  };

  /* per-tab storage (survives a reload of this tab only) */
  const smem = new Map();
  const ss = safe(() => {
    const s = global.sessionStorage;
    s.setItem('__tw', '1');
    s.removeItem('__tw');
    return s;
  }, null);
  TW.sstore = {
    get(key, def = null) {
      try {
        if (ss) { const v = ss.getItem('tw.' + key); if (v !== null) return JSON.parse(v); }
      } catch { /* fall through */ }
      return smem.has(key) ? smem.get(key) : def;
    },
    set(key, val) {
      smem.set(key, val);
      try { if (ss) ss.setItem('tw.' + key, JSON.stringify(val)); } catch { /* ignore */ }
    },
  };

  /* ---------- tiny event emitter ---------- */
  class Emitter {
    constructor() { this._h = new Map(); }
    on(name, fn) {
      if (!this._h.has(name)) this._h.set(name, new Set());
      this._h.get(name).add(fn);
      return () => this.off(name, fn);
    }
    off(name, fn) { const s = this._h.get(name); if (s) s.delete(fn); }
    emit(name, ...args) {
      const s = this._h.get(name);
      if (!s) return;
      for (const fn of [...s]) {
        try { fn(...args); } catch (e) { console.error('[TW] handler for', name, 'failed:', e); }
      }
    }
    removeAll() { this._h.clear(); }
  }
  TW.Emitter = Emitter;

  /* ---------- DOM ---------- */
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k === 'text') el.textContent = v;
        else if (['value', 'checked', 'disabled', 'selected', 'muted', 'autoplay', 'playsInline', 'srcObject', 'hidden', 'readOnly'].includes(k)) {
          try { el[k] = v; } catch { /* ignore */ }
        } else el.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  TW.h = h;
  TW.$ = (sel, root = document) => root.querySelector(sel);
  TW.$$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  TW.clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };

  /* ---------- misc ---------- */
  TW.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  TW.clamp = (n, a, b) => Math.min(b, Math.max(a, n));
  TW.uid = (n = 8) => {
    const a = 'abcdefghjkmnpqrstuvwxyz23456789';
    let s = '';
    const buf = new Uint8Array(n);
    (global.crypto || {}).getRandomValues ? global.crypto.getRandomValues(buf) : buf.forEach((_, i) => { buf[i] = Math.random() * 256; });
    for (const b of buf) s += a[b % a.length];
    return s;
  };
  TW.debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  TW.initials = (name) => {
    const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
    const first = Array.from(parts[0] || '?')[0] || '?';
    const second = parts.length > 1 ? Array.from(parts[parts.length - 1])[0] : '';
    return (first + second).toUpperCase();
  };
  TW.hue = (id) => {
    let x = 0;
    for (const ch of String(id)) x = (x * 31 + ch.codePointAt(0)) >>> 0;
    return x % 360;
  };
  TW.pad = (n) => String(n).padStart(2, '0');
  TW.fmtClock = (ms) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    const hh = Math.floor(s / 3600);
    const mm = Math.floor((s % 3600) / 60);
    return (hh ? hh + ':' + TW.pad(mm) : mm) + ':' + TW.pad(s % 60);
  };
  TW.fmtTime = (ts) => {
    const d = new Date(ts || Date.now());
    return TW.pad(d.getHours()) + ':' + TW.pad(d.getMinutes());
  };

  /* ---------- language list (used for the "I speak" setting and captions) ---------- */
  TW.LANGS = [
    ['en', 'English', 'en-US'], ['te', 'తెలుగు (Telugu)', 'te-IN'], ['hi', 'हिन्दी (Hindi)', 'hi-IN'],
    ['ta', 'தமிழ் (Tamil)', 'ta-IN'], ['kn', 'ಕನ್ನಡ (Kannada)', 'kn-IN'], ['ml', 'മലയാളം (Malayalam)', 'ml-IN'],
    ['mr', 'मराठी (Marathi)', 'mr-IN'], ['bn', 'বাংলা (Bengali)', 'bn-IN'], ['gu', 'ગુજરાતી (Gujarati)', 'gu-IN'],
    ['pa', 'ਪੰਜਾਬੀ (Punjabi)', 'pa-IN'], ['ur', 'اردو (Urdu)', 'ur-PK'], ['ar', 'العربية (Arabic)', 'ar-SA'],
    ['es', 'Español', 'es-ES'], ['fr', 'Français', 'fr-FR'], ['de', 'Deutsch', 'de-DE'], ['pt', 'Português', 'pt-BR'],
    ['ru', 'Русский', 'ru-RU'], ['ja', '日本語', 'ja-JP'], ['ko', '한국어', 'ko-KR'], ['zh', '中文', 'zh-CN'],
    ['id', 'Bahasa Indonesia', 'id-ID'], ['tr', 'Türkçe', 'tr-TR'], ['it', 'Italiano', 'it-IT'], ['sw', 'Kiswahili', 'sw-KE'],
  ];
  TW.langName = (code) => (TW.LANGS.find((l) => l[0] === code) || [code, code])[1];
  TW.langTag = (code) => (TW.LANGS.find((l) => l[0] === code) || [0, 0, 'en-US'])[2];

  /* ---------- clipboard that works (almost) everywhere ---------- */
  TW.copyText = async (text) => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch { /* try the fallback */ }
    try {
      const ta = h('textarea', { value: text, readOnly: true, style: { position: 'fixed', top: '0', left: '0', opacity: '0' } });
      document.body.append(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return Boolean(ok);
    } catch {
      return false;
    }
  };

  /* ---------- toasts ---------- */
  let toastHost = null;
  TW.toast = (msg, kind = 'info', ms = 3600) => {
    try {
      if (!toastHost || !toastHost.isConnected) {
        toastHost = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
        document.body.append(toastHost);
      }
      const t = h('div', { class: 'toast ' + kind }, msg);
      toastHost.append(t);
      while (toastHost.children.length > 4) toastHost.firstChild.remove();
      setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms);
    } catch { /* never throw from a toast */ }
  };

  /* ---------- friendly errors ---------- */
  TW.mediaErrorMessage = (e) => {
    const n = e && e.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') {
      return TW.env.framed
        ? 'Camera/mic is blocked in this window. Open the page in a normal browser tab, or allow access in the browser address bar.'
        : 'Camera/mic permission was denied. Click the 🔒 icon in the address bar and allow access.';
    }
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No camera or microphone was found on this device.';
    if (n === 'NotReadableError' || n === 'AbortError') return 'Your camera/mic is being used by another app. Close it and try again.';
    if (n === 'TypeError' || !TW.env.media) return 'Camera/mic need a secure page (https://). You can still join and chat.';
    return 'Could not start the camera/mic (' + (n || 'unknown error') + ').';
  };

  /* ---------- last-resort error nets: never show a blank page ---------- */
  TW.errors = [];
  global.addEventListener('error', (ev) => {
    TW.errors.push(String(ev.message || ev.error));
    console.error('[TW] error:', ev.error || ev.message);
  });
  global.addEventListener('unhandledrejection', (ev) => {
    const r = ev.reason;
    TW.errors.push(String((r && r.message) || r));
    console.error('[TW] unhandled rejection:', r);
    ev.preventDefault();
  });
})(window);
