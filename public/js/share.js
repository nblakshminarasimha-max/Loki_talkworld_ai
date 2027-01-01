/* TalkWorld AI - share a meeting or call link: WhatsApp, SMS, a phone number, a voice note or a QR code.
 * Links are opened in the phone's own apps. TalkWorld never sends messages or makes phone calls itself. */
(function (global) {
  'use strict';
  const TW = global.TW;
  const { h } = TW;

  const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };
  const isApple = () => /iPhone|iPad|iPod/i.test(navigator.userAgent);

  /** A typed phone number as +countrycode digits, or '' if it does not look like a number. */
  function phoneNumber(raw) {
    const text = String(raw || '').trim();
    let digits = text.replace(/\D/g, '');
    if (digits.startsWith('00') && !text.startsWith('+')) digits = digits.slice(2);
    else if (!text.startsWith('+') && /^Asia\/(Kolkata|Calcutta)$/.test(zone())) {
      // a bare 10-digit number typed in India gets the India code; the person sees the result before sending
      const local = digits.replace(/^0/, '');
      if (/^[6-9]\d{9}$/.test(local)) digits = '91' + local;
    }
    return digits.length >= 8 && digits.length <= 15 ? '+' + digits : '';
  }

  const smsUrl = (number, text) => 'sms:' + number + (isApple() ? '&' : '?') + 'body=' + encodeURIComponent(text);
  const waUrl = (number, text) => 'https://wa.me/' + number.replace(/\D/g, '') + '?text=' + encodeURIComponent(text);

  /** Hand a sms: or tel: link to the phone. */
  function openPhoneApp(url) {
    const a = h('a', { href: url });
    document.body.append(a);
    a.click();
    a.remove();
  }

  async function copy(text) {
    const ok = await TW.copyText(text);
    TW.toast(ok ? '📋 Copied' : 'Could not copy. Select the text and copy it manually.', ok ? 'good' : 'warn');
  }

  function open(url, fallback) { if (!TW.openExternal(url)) copy(fallback); }

  /* ---------------------------------------------------------------- send to a phone number */
  function phoneBox(text) {
    const input = h('input', { class: 'input', type: 'tel', inputmode: 'tel', autocomplete: 'off', placeholder: '+91 98765 43210', 'aria-label': 'Phone number' });
    const shown = h('div', { class: 'muted', style: { fontSize: '13px', minHeight: '18px' }, 'aria-live': 'polite', dataset: { notr: '1' } });
    input.addEventListener('input', () => { const n = phoneNumber(input.value); shown.textContent = n ? '✓ ' + n : ''; });
    const need = () => {
      const n = phoneNumber(input.value);
      if (!n) { TW.toast('📱 Type the number with its country code, for example +91.', 'warn'); input.focus(); }
      return n;
    };
    const contacts = navigator.contacts && typeof navigator.contacts.select === 'function'
      ? h('button', {
        type: 'button', class: 'btn small', onclick: async () => {
          try {
            const [c] = await navigator.contacts.select(['name', 'tel'], { multiple: false });
            if (c && c.tel && c.tel[0]) { input.value = c.tel[0]; input.dispatchEvent(new Event('input')); }
          } catch { /* closed without choosing */ }
        },
      }, '👤 Contacts')
      : null;
    return h('div', null,
      h('div', { class: 'row' }, input, contacts),
      shown,
      h('div', { class: 'share-grid three' },
        h('button', { type: 'button', class: 'btn', onclick: () => { const n = need(); if (n) open(waUrl(n, text), text); } }, '💬 WhatsApp'),
        h('button', { type: 'button', class: 'btn', onclick: () => { const n = need(); if (n) openPhoneApp(smsUrl(n, text)); } }, '✉️ SMS'),
        h('button', { type: 'button', class: 'btn', onclick: () => { const n = need(); if (n) openPhoneApp('tel:' + n); } }, '📞 Phone call')),
      h('div', { class: 'note', style: { marginTop: '8px' } }, 'SMS and phone calls use your own SIM and its normal charges. Meetings and calls on the link are over the internet.'));
  }

  /* ---------------------------------------------------------------- voice note to any app */
  function voiceNoteBox(text) {
    if (!TW.voice || !TW.voice.canRecord() || !navigator.canShare) return null;
    const box = h('div', { class: 'voice-note' });
    const start = h('button', { type: 'button', class: 'btn block' }, '🎙️ Record a voice note to send');
    let rec = null;
    let url = '';
    const reset = () => { rec = null; if (url) URL.revokeObjectURL(url); url = ''; box.replaceChildren(start); };
    const finish = async () => {
      const active = rec;
      rec = null;
      const out = active && await active.stop();
      if (!out) return reset();
      const file = new File([out.blob], 'voice-note.' + out.ext, { type: out.mime });
      const data = { files: [file], text };
      url = URL.createObjectURL(out.blob);
      // a fresh tap is needed to share, so a Send button appears once the recording is ready
      const sendNow = h('button', {
        type: 'button', class: 'btn primary block', onclick: async () => {
          try {
            if (navigator.canShare(data)) await navigator.share(data);
            else TW.toast('This phone cannot share audio from the app. Play it here, or send a voice message inside a meeting.', 'warn', 6000);
          } catch { /* closed without sharing */ }
        },
      }, '📤 Send the voice note');
      box.replaceChildren(h('audio', { controls: true, src: url }), sendNow, h('button', { type: 'button', class: 'btn ghost block small', onclick: reset }, '✖ Discard'));
    };
    start.addEventListener('click', async () => {
      const time = h('b', null, '0:00');
      start.disabled = true;
      try {
        rec = await TW.voice.record({ onTick: (s) => { time.textContent = TW.voice.clock(s); if (!box.isConnected && rec) { rec.cancel(); rec = null; } }, onLimit: finish });
      } catch (e) {
        TW.toast('📹 ' + TW.mediaErrorMessage(e), 'bad');
        return;
      } finally { start.disabled = false; }
      box.replaceChildren(h('div', { class: 'recbar' }, h('span', { class: 'rec-dot', 'aria-hidden': 'true' }), time,
        h('button', { type: 'button', class: 'btn ghost small', onclick: () => { if (rec) rec.cancel(); reset(); } }, '✖ Discard'),
        h('button', { type: 'button', class: 'btn primary small', onclick: finish }, '⏹ Stop')));
    });
    reset();
    return box;
  }

  /* ---------------------------------------------------------------- the sheet */
  /** @param {{link:string, title?:string, heading:string, voiceCall?:boolean, local?:boolean, join?:{label:string,onClick:Function}}} opts */
  function sheet({ link, title = '', heading, voiceCall = false, local = false, join }) {
    const words = TW.t(voiceCall ? 'Join my TalkWorld AI voice call' : 'Join my TalkWorld AI meeting');
    const text = words + (title ? ' “' + title + '”' : '') + ':\n' + link;
    const input = h('input', { class: 'input', readOnly: true, value: link, 'aria-label': 'Meeting link', onfocus: (e) => e.target.select() });
    const qr = TW.qrDataUrl(link);
    const body = h('div', { class: 'share-sheet' },
      h('div', { class: 'row' }, input, h('button', { type: 'button', class: 'btn primary small', onclick: () => copy(link) }, '📋 Copy')),
      h('div', { class: 'share-grid' },
        h('button', { type: 'button', class: 'btn wa', onclick: () => open('https://wa.me/?text=' + encodeURIComponent(text), text) }, '💬 WhatsApp'),
        h('button', { type: 'button', class: 'btn', onclick: () => openPhoneApp(smsUrl('', text)) }, '✉️ SMS'),
        TW.env.share ? h('button', { type: 'button', class: 'btn', onclick: () => navigator.share({ title: title || 'TalkWorld AI', text: words, url: link }).catch(() => {}) }, '📤 Share…') : null,
        h('button', { type: 'button', class: 'btn', onclick: () => copy(text) }, '📋 Copy invite')),
      h('details', { class: 'more' }, h('summary', null, '📲 Send to a phone number'), phoneBox(text)),
      voiceNoteBox(text),
      qr ? h('details', { class: 'more' }, h('summary', null, '🔳 Show QR code'), h('div', { class: 'qr' }, h('img', { src: qr, alt: 'QR code for the meeting link', width: 168, height: 168 }))) : null,
      local ? h('div', { class: 'note warn' }, '⚠️ Demo mode: this link only works in this same browser (other tabs). To invite people on other devices, run the TalkWorld server and share its https:// link.') : null,
    );
    const actions = [];
    if (join) actions.push({ label: join.label, kind: 'primary', onClick: join.onClick });
    actions.push({ label: 'Close', kind: 'ghost' });
    return TW.modal({ title: heading, body, actions });
  }

  TW.share = { sheet, phoneNumber, smsUrl, waUrl, phoneBox };
})(window);
