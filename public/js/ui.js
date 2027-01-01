/* TalkWorld AI - small UI building blocks: modal, popup menu, reaction bar, QR, share helpers. */
(function (global) {
  'use strict';
  const TW = global.TW;
  const { h } = TW;

  /** Modal dialog. actions: [{label, kind: 'primary'|'danger'|'ghost', onClick, keepOpen}]. sticky: only a button closes it. */
  TW.modal = ({ title, body, actions = [], onClose, sticky = false }) => {
    const prevFocus = document.activeElement;
    const close = () => {
      scrim.remove();
      document.removeEventListener('keydown', onKey, true);
      if (prevFocus && prevFocus.focus) { try { prevFocus.focus(); } catch { /* ignore */ } }
      if (onClose) onClose();
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); if (!sticky) close(); } };
    const acts = h('div', { class: 'acts' }, actions.map((a) => h('button', {
      type: 'button', class: 'btn ' + (a.kind || ''),
      onclick: async () => { if (!a.keepOpen) close(); if (a.onClick) await a.onClick(); },
    }, a.label)));
    const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, h('h3', null, title), body, acts);
    const scrim = h('div', { class: 'scrim', onclick: (e) => { if (e.target === scrim && !sticky) close(); } }, box);
    document.body.append(scrim);
    document.addEventListener('keydown', onKey, true);
    const first = box.querySelector('input,select,textarea,button');
    if (first) first.focus();
    return { close, box };
  };

  /** Small popup menu next to an element. items: [{label, onClick, danger}] or 'hr'. */
  TW.menu = (anchor, items) => {
    document.querySelectorAll('.menu').forEach((m) => m.remove());
    const m = h('div', { class: 'menu', role: 'menu' });
    const close = () => { m.remove(); document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', esc, true); };
    const away = (e) => { if (!m.contains(e.target)) close(); };
    const esc = (e) => { if (e.key === 'Escape') close(); };
    for (const it of items) {
      if (it === 'hr') { m.append(h('hr')); continue; }
      m.append(h('button', { type: 'button', role: 'menuitem', class: it.danger ? 'danger' : '', onclick: () => { close(); it.onClick(); } }, it.label));
    }
    document.body.append(m);
    const r = anchor.getBoundingClientRect();
    const mw = m.offsetWidth;
    const mh = m.offsetHeight;
    let left = Math.min(Math.max(8, r.right - mw), innerWidth - mw - 8);
    let top = r.bottom + 6;
    if (top + mh > innerHeight - 8) {
      // a long menu scrolls in the larger space instead of covering the button that opened it
      const below = innerHeight - r.bottom - 14;
      const above = r.top - 14;
      if (above >= below) {
        if (mh > above) m.style.maxHeight = above + 'px';
        top = Math.max(8, r.top - Math.min(mh, above) - 6);
      } else m.style.maxHeight = below + 'px';
    }
    m.style.left = left + 'px';
    m.style.top = top + 'px';
    setTimeout(() => { document.addEventListener('pointerdown', away, true); document.addEventListener('keydown', esc, true); }, 0);
    return close;
  };

  /** Row of reaction emojis above an element. */
  TW.reactBar = (anchor, onPick, onMore, onFx) => {
    document.querySelectorAll('.react-bar').forEach((m) => m.remove());
    const bar = h('div', { class: 'react-bar', role: 'menu', 'aria-label': 'Reactions' });
    const close = () => { bar.remove(); document.removeEventListener('pointerdown', away, true); };
    const away = (e) => { if (!bar.contains(e.target)) close(); };
    for (const e of TW.REACTIONS) bar.append(h('button', { type: 'button', 'aria-label': 'React ' + e, onclick: () => { onPick(e); close(); } }, e));
    if (onMore) bar.append(h('button', { type: 'button', 'aria-label': 'More emojis', onclick: () => { close(); onMore(); } }, '➕'));
    if (onFx) bar.append(h('button', { type: 'button', 'aria-label': 'Effects and stickers', onclick: () => { close(); onFx(); } }, '✨'));
    document.body.append(bar);
    const r = anchor.getBoundingClientRect();
    const w = bar.offsetWidth;
    bar.style.left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8) + 'px';
    bar.style.top = Math.max(8, r.top - bar.offsetHeight - 10) + 'px';
    setTimeout(() => document.addEventListener('pointerdown', away, true), 0);
    return close;
  };

  /** QR code image (data URL) for a link; null if the library is not available. */
  TW.qrDataUrl = (text) => {
    try {
      if (typeof global.qrcode !== 'function') return null;
      const qr = global.qrcode(0, 'M');
      qr.addData(text);
      qr.make();
      return qr.createDataURL(6, 2);
    } catch {
      return null;
    }
  };

  /** Open an external link without ever throwing (popup blockers, sandboxes). */
  TW.openExternal = (url) => {
    try {
      const w = global.open(url, '_blank', 'noopener,noreferrer');
      return Boolean(w);
    } catch {
      return false;
    }
  };

  /** Build a downloadable .ics calendar file for a meeting. */
  TW.makeIcs = ({ title, link, start }) => {
    const fmt = (d) => d.getUTCFullYear() + TW.pad(d.getUTCMonth() + 1) + TW.pad(d.getUTCDate()) + 'T' + TW.pad(d.getUTCHours()) + TW.pad(d.getUTCMinutes()) + '00Z';
    const s = new Date(start || Date.now());
    const e = new Date(s.getTime() + 3600 * 1000);
    const esc = (t) => String(t).replace(/([,;\\])/g, '\\$1').replace(/\n/g, '\\n');
    return [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//TalkWorld AI//EN', 'BEGIN:VEVENT',
      'UID:' + TW.uid(12) + '@talkworld.ai', 'DTSTAMP:' + fmt(new Date()), 'DTSTART:' + fmt(s), 'DTEND:' + fmt(e),
      'SUMMARY:' + esc(title), 'DESCRIPTION:' + esc('Join the TalkWorld AI meeting: ' + link), 'URL:' + link, 'END:VEVENT', 'END:VCALENDAR',
    ].join('\r\n');
  };

  TW.download = (filename, text, mime = 'text/plain') => {
    try {
      const url = URL.createObjectURL(new Blob([text], { type: mime }));
      const a = h('a', { href: url, download: filename });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      return true;
    } catch {
      return false;
    }
  };

  /** Link-ify plain text safely (only http/https). */
  TW.linkify = (text) => {
    const out = [];
    const re = /https?:\/\/[^\s<>"']+/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) out.push(text.slice(last, m.index));
      let url = m[0];
      let tail = '';
      const t = url.match(/[.,;:!?)\]]+$/);
      if (t) { tail = t[0]; url = url.slice(0, -tail.length); }
      out.push(h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, url), tail);
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  };

  TW.avatar = (name, id, cls = '') => h('div', { class: 'avatar ' + cls, style: { '--h': TW.hue(id || name) }, 'aria-hidden': 'true' }, TW.initials(name));
})(window);
