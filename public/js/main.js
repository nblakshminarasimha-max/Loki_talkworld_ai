/* TalkWorld AI - start-up, lobby, pre-join, waiting room and "left" screens. */
(function (global) {
  'use strict';
  const TW = global.TW;
  const { h } = TW;

  const STANDALONE = Boolean(global.TW_STANDALONE);
  const app = document.getElementById('app');
  const state = { backend: null, cfg: null, media: new TW.MediaManager(), room: null, route: 0, asGuest: new Set(), invites: {}, voice: new Set() };

  /* ---------------------------------------------------------------- helpers */
  const show = (...nodes) => { app.replaceChildren(...nodes.filter(Boolean)); global.scrollTo(0, 0); };

  function parseId(text) {
    const s = String(text || '').trim();
    const m = s.match(/TW-[A-Za-z0-9]{6}/i) || s.match(/\/m\/([A-Za-z0-9-]{4,24})/);
    if (m) return (m[1] || m[0]).toUpperCase();
    if (/^[A-Za-z0-9]{6}$/.test(s)) return 'TW-' + s.toUpperCase();
    return '';
  }

  function routeId() {
    let m = location.pathname.match(/\/m\/([A-Za-z0-9-]{4,24})/);
    if (!m) m = location.hash.match(/#\/?m\/([A-Za-z0-9-]{4,24})/);
    return m ? m[1].toUpperCase() : '';
  }

  function linkFor(id) {
    if (STANDALONE) return location.href.split('#')[0] + '#/m/' + id;
    return location.origin + '/m/' + id;
  }

  // a voice call is a meeting that starts with the camera off; its link ends in ?v=1
  const isVoice = (id) => state.voice.has(id) || /[?&]v=1(?!\d)/.test(location.search + location.hash);
  const shareLink = (id) => linkFor(id) + (state.voice.has(id) ? '?v=1' : '');

  function go(id, { voice = false } = {}) {
    if (voice && id) state.voice.add(id);
    const tail = id && state.voice.has(id) ? '?v=1' : '';
    const url = id ? (STANDALONE ? '#/m/' + id : '/m/' + id) + tail : STANDALONE ? '#/' : '/meet';
    try { history.pushState({}, '', url); } catch { try { location.hash = id ? '/m/' + id + tail : '/'; } catch { /* ignore */ } }
    route();
  }

  // Host key: remembered for this tab; in server mode also for this browser (so the host can come back).
  const hostKeyOf = (id) => TW.sstore.get('host.' + id, null) || (STANDALONE ? null : TW.store.get('host.' + id, null)) || null;
  function saveHostKey(id, key) {
    TW.sstore.set('host.' + id, key);
    if (!STANDALONE) TW.store.set('host.' + id, key);
  }

  function rememberMeeting(m, host) {
    const list = (TW.store.get('recent', []) || []).filter((x) => x && x.id !== m.id);
    list.unshift({ id: m.id, title: m.title, ts: Date.now(), host: Boolean(host) });
    TW.store.set('recent', list.slice(0, 6));
  }

  const langSelect = (value) => h('select', { class: 'input', 'aria-label': 'I speak' }, TW.LANGS.map(([c, n]) => h('option', { value: c, selected: c === value }, n)));
  function defaultLang() {
    const saved = TW.store.get('lang', '');
    if (saved) return saved;
    const nav = String((navigator.language || 'en')).slice(0, 2).toLowerCase();
    return TW.LANGS.some((l) => l[0] === nav) ? nav : 'en';
  }

  function brand() {
    return h('div', { class: 'brand' }, h('span', { class: 'logo', 'aria-hidden': 'true' }, '🌍'), h('span', null, 'TalkWorld AI'));
  }

  function modeBadge() {
    const c = state.cfg || {};
    const text = STANDALONE ? '🧪 Demo mode (same browser)' : c.mode === 'livekit' ? (c.provider === 'cloud' ? '⚡ LiveKit Cloud' : '⚡ LiveKit (self-hosted)') : '🔗 Direct peer-to-peer';
    return h('span', { class: 'chip mode-badge', title: 'How video is delivered' }, text);
  }

  function envNotes() {
    const notes = [];
    if (!TW.env.rtc) notes.push(h('div', { class: 'note bad' }, '😕 This browser cannot do video calls. Please use the latest Chrome, Edge, Firefox or Safari.'));
    else if (!TW.env.media) notes.push(h('div', { class: 'note warn' }, TW.env.framed
      ? '📹 Camera and microphone are blocked inside this preview window. You can still join and chat — for video, open the page in a normal browser tab.'
      : '📹 Camera and microphone need a secure (https://) address. You can still join and chat.'));
    if (STANDALONE && TW.env.bc) notes.push(h('div', { class: 'note' }, '🧪 Demo: this single file runs a real meeting between tabs of THIS browser (open the same link in another tab). To meet friends on other devices, run the TalkWorld server and share its https:// link.'));
    if (STANDALONE && !TW.env.bc) notes.push(h('div', { class: 'note bad' }, '🧪 The demo needs a normal browser tab (BroadcastChannel is blocked here). Save the file and double-click it to open it in Chrome, Edge or Safari.'));
    return notes;
  }

  async function ensureLiveKit() {
    if (global.LivekitClient) return;
    await new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/vendor/livekit-client.umd.js';
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load the LiveKit video library. Check your connection and reload.'));
      setTimeout(() => reject(new Error('Loading the LiveKit library took too long. Please reload.')), 20000);
      document.head.append(s);
    });
    if (!global.LivekitClient) throw new Error('The LiveKit video library did not start. Please reload.');
  }

  /* ---------------------------------------------------------------- screens */
  function infoScreen({ emoji, title, text, actions = [] }) {
    show(h('div', { class: 'big-center' }, h('div', { class: 'card', style: { maxWidth: '460px' } },
      h('div', { class: 'emoji' }, emoji), h('h2', null, title), h('p', { class: 'muted' }, text),
      h('div', { class: 'acts', style: { display: 'grid', gap: '8px', marginTop: '16px' } }, actions.map((a) => h('button', { type: 'button', class: 'btn ' + (a.kind || ''), onclick: a.onClick }, a.label))))));
  }

  function errorScreen(msg, retry) {
    infoScreen({ emoji: '😕', title: 'Something is not right', text: msg, actions: [...(retry ? [{ label: '🔄 Try again', kind: 'primary', onClick: retry }] : []), { label: '🏠 Home', onClick: () => go(null) }] });
  }

  /* ---------------------------------------------------------------- one-tap links */
  let creating = false;
  /** Make a meeting (or voice call) in one tap and show the ways to share its link. */
  async function quickCreate({ voice = false, name = '' } = {}) {
    if (creating) return;
    creating = true;
    try {
      const hostName = name.trim() || TW.store.get('name', '') || TW.account?.user?.name || 'Host';
      const m = await state.backend.create({ title: voice ? TW.t('Voice call') : undefined, hostName });
      saveHostKey(m.id, m.hostKey);
      rememberMeeting(m, true);
      if (voice) state.voice.add(m.id);
      TW.share.sheet({
        link: shareLink(m.id), voiceCall: voice, local: STANDALONE, heading: voice ? '📞 Your call link is ready' : '⚡ Your link is ready',
        join: { label: voice ? '📞 Start the call' : '🚀 Join now', onClick: () => go(m.id, { voice }) },
      });
    } catch (e) {
      TW.toast('⚠️ ' + (e.message || 'Could not create the meeting.'), 'bad', 6000);
    } finally {
      creating = false;
    }
  }

  const HELLOS = ['Hello', 'నమస్తే', 'नमस्ते', 'வணக்கம்', 'ನಮಸ್ಕಾರ', 'こんにちは', 'Hola', 'مرحبا', 'Bonjour', '안녕하세요'];
  const helloTicker = () => h('div', { class: 'hellos', 'aria-hidden': 'true', dataset: { notr: '1' } },
    h('div', { class: 'track' }, [...HELLOS, ...HELLOS].map((w) => h('span', null, w))));

  const quickTile = (tone, icon, label, sub, onclick) => h('button', { type: 'button', class: 'qa ' + tone, onclick },
    h('span', { class: 'qa-ico', 'aria-hidden': 'true' }, icon), h('b', null, label), h('small', null, sub));

  const appDownload = () => (state.cfg && state.cfg.apk && !global.matchMedia?.('(display-mode: standalone)').matches
    ? h('a', { class: 'btn block app-download', href: '/talkworld.apk', download: 'TalkWorld.apk' }, '📱 Download the Android app')
    : null);

  /* ---------------------------------------------------------------- lobby */
  function lobby() {
    const name = h('input', { class: 'input', id: 'lb-name', maxlength: 40, placeholder: 'Your name', autocomplete: 'name', value: TW.store.get('name', '') || TW.account?.user?.name || '' });
    const title = h('input', { class: 'input', maxlength: 80, placeholder: 'Meeting name (optional)' });
    const lang = langSelect(defaultLang());
    const pw = h('input', { class: 'input', type: 'text', maxlength: 64, placeholder: 'Password (optional)', autocomplete: 'off' });
    const wait = h('input', { type: 'checkbox' });
    const when = h('input', { class: 'input', type: 'datetime-local', 'aria-label': 'Schedule for later' });
    const err = h('div', { class: 'err', role: 'alert' });
    const startBtn = h('button', { type: 'button', class: 'btn primary block', style: { minHeight: '52px', fontSize: '17px' } }, '🚀 Start a meeting');

    const start = async () => {
      err.textContent = '';
      const n = name.value.trim();
      if (!n) { err.textContent = '👤 Please enter your name first.'; name.focus(); return; }
      startBtn.disabled = true;
      startBtn.textContent = '⏳ Creating…';
      try {
        TW.store.set('name', n);
        TW.store.set('lang', lang.value);
        const m = await state.backend.create({
          title: title.value.trim(), hostName: n, password: pw.value.trim() || undefined, waitingRoom: wait.checked,
          scheduledFor: when.value ? new Date(when.value).toISOString() : undefined,
        });
        saveHostKey(m.id, m.hostKey);
        rememberMeeting(m, true);
        if (TW.account?.user && !m.saved) {
          TW.toast('🗂️ This meeting could not be added to your history. Sign in again if this keeps happening.', 'warn', 6000);
          TW.account.check();
        }
        go(m.id);
      } catch (e) {
        err.textContent = '⚠️ ' + (e.message || 'Could not create the meeting.');
        startBtn.disabled = false;
        startBtn.textContent = '🚀 Start a meeting';
      }
    };
    startBtn.addEventListener('click', start);
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') start(); });

    const code = h('input', { class: 'input', placeholder: 'Paste link or code (TW-ABC123)', autocomplete: 'off', 'aria-label': 'Meeting link or code' });
    const jerr = h('div', { class: 'err', role: 'alert' });
    const join = () => {
      const id = parseId(code.value);
      if (!id) { jerr.textContent = '🔎 That does not look like a meeting link or code.'; return; }
      go(id, { voice: /[?&]v=1(?!\d)/.test(code.value) });
    };
    code.addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });

    const recent = (TW.store.get('recent', []) || []).filter((r) => r && r.id);
    const recentBox = recent.length
      ? h('div', null, h('div', { class: 'section-title' }, '🕘 Recent'), ...recent.map((r) => h('div', { class: 'person' },
        h('div', { class: 'grow' }, h('div', { class: 'pname' }, (r.host ? '👑 ' : '') + r.title), h('div', { class: 'sub' }, r.id)),
        h('button', { type: 'button', class: 'btn small', onclick: () => go(r.id) }, 'Open'))))
      : null;

    const quick = h('div', { class: 'quick' },
      quickTile('t1', '⚡', 'Instant link', 'Ready in one tap', () => quickCreate({ name: name.value })),
      quickTile('t2', '📞', 'Voice call', 'Audio only, saves data', () => quickCreate({ voice: true, name: name.value })),
      quickTile('t3', '🎥', 'Video meeting', 'Start right now', () => { if (!name.value.trim()) { startBtn.scrollIntoView({ block: 'center', behavior: 'smooth' }); name.focus(); err.textContent = '👤 Please enter your name first.'; } else start(); }),
      quickTile('t4', '🔗', 'Join', 'With a link or code', () => { code.scrollIntoView({ block: 'center', behavior: 'smooth' }); code.focus(); }));

    show(h('div', { class: 'shell lobby' },
      brand(),
      TW.account ? TW.account.bar() : null,
      h('div', { class: 'hero' },
        h('h1', null, h('span', { class: 'grad' }, 'One World. Every Language. One Voice.'), ' 🌍'),
        helloTicker(),
        h('p', null, 'Free video meetings with chat, emojis, groups and screen sharing. 🎥💬😀'),
        h('div', null, modeBadge()),
        TW.i18n ? h('div', { class: 'langrow' }, TW.i18n.picker()) : null,
        TW.looks ? TW.looks.themePicker() : null),
      quick,
      ...envNotes(),
      h('div', { class: 'panels' },
        h('section', { class: 'card' }, h('h2', null, '🎥 Start a meeting'), h('p', { class: 'muted', style: { margin: '0 0 8px' } }, 'Get a link in one tap and share it.'),
          h('label', { class: 'field' }, h('span', null, '👤 Your name'), name),
          h('details', { class: 'more' }, h('summary', null, '⚙️ Options'),
            h('label', { class: 'field' }, h('span', null, '📝 Meeting name'), title),
            h('label', { class: 'field' }, h('span', null, '🌐 I speak'), lang),
            h('label', { class: 'field' }, h('span', null, '🔒 Password'), pw),
            h('label', { class: 'check' }, wait, h('span', null, '🚪 Waiting room (I admit everyone)')),
            h('label', { class: 'field' }, h('span', null, '📅 Schedule for later'), when)),
          err, startBtn),
        h('section', { class: 'card' }, h('h2', null, '🔗 Join a meeting'), h('p', { class: 'muted', style: { margin: '0 0 8px' } }, 'Have a link or a code? Paste it here.'),
          h('label', { class: 'field' }, h('span', null, '🔑 Link or code'), code), jerr,
          h('button', { type: 'button', class: 'btn block', onclick: join }, '➡️ Continue'), recentBox)),
      appDownload(),
      h('p', { class: 'footer' }, '🔐 Camera and microphone start only when you allow them. 🤖 Translation, voice reading and AI help are in beta and can be wrong.'),
    ));
  }

  /* ---------------------------------------------------------------- pre-join */
  async function prejoin(id) {
    show(h('div', { class: 'big-center' }, h('div', null, h('span', { class: 'spinner' }), h('p', { class: 'muted' }, 'Looking for your meeting…'))));
    let info;
    const stored = state.asGuest.has(id) ? null : hostKeyOf(id);
    // a tracked invitation link (?i=...) says who opened and joined it; the host's own visits do not count
    const fromLink = STANDALONE ? null : new URLSearchParams(location.search).get('i');
    if (fromLink && /^[a-f0-9]{24}$/.test(fromLink)) state.invites[id] = fromLink;
    const invite = stored ? undefined : state.invites[id];
    try {
      info = await state.backend.info(id, invite);
    } catch (e) {
      if (e.code === 'network' || e.code === 'unavailable') return errorScreen(e.message, () => prejoin(id));
      return infoScreen({ emoji: '🔎', title: 'Meeting not found', text: e.message || 'Check the link or ask the host for a new one.', actions: [{ label: '🏠 Home', kind: 'primary', onClick: () => go(null) }] });
    }
    if (info.ended) return infoScreen({ emoji: '👋', title: 'This meeting has ended', text: 'Ask the host for a new link.', actions: [{ label: '🚀 Start my own meeting', kind: 'primary', onClick: () => go(null) }] });

    const hostKey = stored;
    const voice = isVoice(id);
    if (voice) state.voice.add(id);
    const firstMedia = voice ? 'mic' : 'both';
    // signed in with the account that made the meeting: you can host it from this device too
    const mine = Boolean(info.mine) && !state.asGuest.has(id);
    const asHost = Boolean(hostKey) || mine;
    const media = state.media;
    const my = { mic: false, cam: false };

    const name = h('input', { class: 'input', maxlength: 40, placeholder: 'Your name', autocomplete: 'name', value: TW.store.get('name', '') || (asHost ? info.hostName : '') });
    const lang = langSelect(defaultLang());
    const pw = h('input', { class: 'input', type: 'password', maxlength: 64, placeholder: 'Meeting password', autocomplete: 'off' });
    const err = h('div', { class: 'err', role: 'alert' });
    const video = h('video', { autoplay: true, playsInline: true, muted: true, class: media.facing === 'user' ? '' : 'nomirror' });
    video.muted = true;
    video.setAttribute('playsinline', '');
    const avatar = TW.avatar(name.value || '?', id);
    const meterBar = h('i');
    const mediaNote = h('div', { class: 'note hidden' });
    const micBtn = h('button', { type: 'button', class: 'cbtn off', 'aria-label': 'Microphone', title: 'Microphone' }, h('span', { class: 'ico' }, '🔇'));
    const camBtn = h('button', { type: 'button', class: 'cbtn off', 'aria-label': 'Camera', title: 'Camera' }, h('span', { class: 'ico' }, '📷'));
    const startMedia = h('button', { type: 'button', class: 'btn primary', style: { position: 'absolute', zIndex: 3, bottom: '64px' } }, voice ? '🎤 Turn on microphone' : '🎥 Turn on camera & mic');
    const dataSel = h('select', { class: 'input', 'aria-label': 'Data usage' }, Object.entries(TW.Room.DATA_MODES).map(([k, v]) => h('option', { value: k, selected: TW.store.get('data.mode', 'auto') === k }, v.label)));
    dataSel.addEventListener('change', () => { TW.store.set('data.mode', dataSel.value); media.profile = TW.Room.DATA_MODES[dataSel.value].profile; });

    let meter = null;
    const stopPreviewMeter = () => { if (meter) { meter.close(); meter = null; } };
    function refreshPreview() {
      micBtn.classList.toggle('off', !my.mic);
      micBtn.firstChild.textContent = my.mic ? '🎤' : '🔇';
      camBtn.classList.toggle('off', !my.cam);
      camBtn.firstChild.textContent = my.cam ? '📹' : '📷';
      avatar.style.visibility = my.cam ? 'hidden' : 'visible';
      avatar.textContent = TW.initials(name.value || '?');
      const t = media.tracks.cam;
      video.srcObject = my.cam && t ? new MediaStream([t]) : null;
      if (video.srcObject) video.play().catch(() => {});
      startMedia.classList.toggle('hidden', my.mic || my.cam || !TW.env.media);
      stopPreviewMeter();
      meterBar.style.width = '0';
      if (my.mic && media.tracks.mic) {
        meter = new TW.LevelMeter();
        meter.watch('p', media.tracks.mic);
        const tick = setInterval(() => { if (!meter) { clearInterval(tick); return; } meterBar.style.width = Math.min(100, meter.levelOf('p') * 400) + '%'; }, 120);
      }
    }
    function showMediaErrors(errors) {
      const e = errors.both || errors.mic || errors.cam;
      if (!e) { mediaNote.classList.add('hidden'); return; }
      mediaNote.textContent = '📹 ' + TW.mediaErrorMessage(e);
      mediaNote.classList.remove('hidden');
    }
    async function turnOn(which) {
      const errors = {};
      try {
        if (which === 'both') {
          const r = await media.preview({ mic: true, cam: true });
          my.mic = Boolean(r.mic); my.cam = Boolean(r.cam);
          Object.assign(errors, r.errors);
        } else if (which === 'mic') { await media.getMic(); my.mic = true; } else { await media.getCam(); my.cam = true; }
        if (my.mic || my.cam) TW.store.set('media.ok', true);
      } catch (e) { errors[which] = e; }
      showMediaErrors(errors);
      refreshPreview();
    }
    micBtn.addEventListener('click', () => { if (my.mic) { media.stop('mic'); my.mic = false; refreshPreview(); } else turnOn('mic'); });
    camBtn.addEventListener('click', () => { if (my.cam) { media.stop('cam'); my.cam = false; refreshPreview(); } else turnOn('cam'); });
    startMedia.addEventListener('click', () => turnOn(firstMedia));
    name.addEventListener('input', () => { avatar.textContent = TW.initials(name.value || '?'); });
    if (!TW.env.media) showMediaErrors({ mic: new TypeError('no media') });

    const joinBtn = h('button', { type: 'button', class: 'btn primary block', style: { minHeight: '54px', fontSize: '17px' } }, asHost ? '👑 Start as host' : '🚀 Join now');
    const leavePage = () => { stopPreviewMeter(); media.stopAll(); go(null); };

    async function doJoin() {
      err.textContent = '';
      const n = name.value.trim();
      if (!n) { err.textContent = '👤 Please enter your name.'; name.focus(); return; }
      if (info.hasPassword && !asHost && !pw.value) { err.textContent = '🔒 This meeting needs a password.'; pw.focus(); return; }
      TW.store.set('name', n);
      TW.store.set('lang', lang.value);
      joinBtn.disabled = true;
      joinBtn.textContent = '⏳ Joining…';
      try {
        const res = await state.backend.join(id, { name: n, lang: lang.value, password: pw.value || undefined, hostKey: hostKey || undefined, asOwner: (mine && !hostKey) || undefined, invite });
        if (res.status === 'waiting') {
          stopPreviewMeter();
          return waitingRoom(id, res.requestId, n, lang.value, { mic: my.mic, cam: my.cam }, info);
        }
        stopPreviewMeter();
        // the owner on a new device is given the host key with the join
        if (res.role === 'host' && res.hostKey) saveHostKey(id, res.hostKey);
        await enterRoom(res, { mic: my.mic, cam: my.cam }, res.role === 'host' ? res.hostKey || hostKey : null);
      } catch (e) {
        err.textContent = '⚠️ ' + (e.message || 'Could not join.');
        if (e.code === 'password_required' || e.code === 'password_wrong') pw.focus();
        if (e.code === 'ended') return infoScreen({ emoji: '👋', title: 'This meeting has ended', text: e.message, actions: [{ label: '🏠 Home', onClick: () => go(null) }] });
        joinBtn.disabled = false;
        joinBtn.textContent = asHost ? '👑 Start as host' : '🚀 Join now';
      }
    }
    joinBtn.addEventListener('click', doJoin);
    for (const el of [name, pw]) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); });

    const when = info.scheduledFor ? new Date(info.scheduledFor) : null;
    show(h('div', { class: 'shell' },
      brand(),
      ...envNotes(),
      h('div', { class: 'pj' },
        h('div', null,
          h('div', { class: 'preview' }, video, avatar, startMedia, h('div', { class: 'pv-ctl' }, micBtn, camBtn)),
          h('div', { class: 'meter', style: { margin: '10px 4px' }, 'aria-hidden': 'true' }, meterBar), mediaNote),
        h('section', { class: 'card' },
          h('h2', null, (info.hasPassword ? '🔒 ' : '') + info.title),
          h('div', { class: 'row wrap', style: { marginBottom: '6px' } },
            voice ? h('span', { class: 'chip' }, '📞 Voice call') : null,
            h('span', { class: 'chip' }, '👑 ' + info.hostName), h('span', { class: 'chip' }, '🔑 ' + info.id),
            info.waitingRoom ? h('span', { class: 'chip' }, '🚪 Waiting room') : null,
            when ? h('span', { class: 'chip' }, '📅 ' + when.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })) : null,
            info.locked ? h('span', { class: 'chip' }, '🔒 Locked') : null),
          asHost ? h('div', { class: 'note' }, hostKey ? '👑 You are the host of this meeting (on this browser).' : '👑 You are the host of this meeting (signed in).') : null,
          info.history && info.keepLog !== false && !asHost ? h('div', { class: 'note', style: { margin: '8px 0' } }, '🗂️ The host’s account keeps the meeting name and the names of people who join.') : null,
          h('label', { class: 'field' }, h('span', null, '👤 Your name'), name),
          h('label', { class: 'field' }, h('span', null, '🌐 I speak'), lang),
          info.hasPassword && !asHost ? h('label', { class: 'field' }, h('span', null, '🔒 Password'), pw) : null,
          h('label', { class: 'field' }, h('span', null, '📶 Data use'), dataSel),
          info.keepLog !== false ? h('div', { class: 'note', style: { margin: '8px 0' } }, '📒 ' + (asHost
            ? 'A record is kept for you, the host: who joins and leaves, the public chat, and who sends private messages to whom. Private message text is never saved. Everyone is told this.'
            : 'The host keeps a record of who joins and leaves, the public chat, and who sends private messages to whom. Private message text is never saved.')) : null,
          err, joinBtn,
          asHost ? h('button', { type: 'button', class: 'btn ghost block small', style: { marginTop: '8px' }, onclick: () => { stopPreviewMeter(); state.asGuest.add(id); prejoin(id); } }, '🙋 Not the host? Join as a guest') : null,
          h('button', { type: 'button', class: 'btn ghost block', style: { marginTop: '8px' }, onclick: leavePage }, '← Back')),
      ),
    ));
    refreshPreview();
    if (TW.env.media && TW.store.get('media.ok', false)) turnOn(firstMedia);
  }

  /* ---------------------------------------------------------------- waiting room */
  function waitingRoom(id, requestId, name, lang, initial, info) {
    let stop = false;
    const msg = h('p', { class: 'muted' }, 'The host will let you in soon');
    msg.append(h('span', { class: 'wait-dots' }));
    infoScreen({ emoji: '🚪', title: 'Waiting for the host', text: '', actions: [{ label: '✖ Cancel', onClick: () => { stop = true; state.media.stopAll(); go(null); } }] });
    const card = app.querySelector('.card p');
    if (card) card.replaceWith(msg);
    (async function poll() {
      let fails = 0;
      while (!stop) {
        await TW.sleep(2200);
        if (stop) return;
        try {
          const r = await state.backend.join(id, { requestId });
          fails = 0;
          if (r.status === 'ok') { await enterRoom(r, initial, null); return; }
        } catch (e) {
          if (e.code === 'network' && ++fails < 6) continue;
          stop = true;
          infoScreen({ emoji: e.code === 'denied' ? '🚫' : '😕', title: e.code === 'denied' ? 'The host did not let you in' : 'Could not join', text: e.message || '', actions: [{ label: '🏠 Home', kind: 'primary', onClick: () => go(null) }] });
          return;
        }
      }
    })();
  }

  /* ---------------------------------------------------------------- room */
  async function enterRoom(res, initial, hostKey) {
    try {
      if (res.mode === 'livekit') await ensureLiveKit();
    } catch (e) { return errorScreen(e.message, () => route()); }
    const room = new TW.Room({
      backend: state.backend, join: res, hostKey, media: state.media, initial, link: shareLink(res.meeting.id), cfg: state.cfg,
      onExit: (info) => { state.room = null; left(res, info); },
    });
    state.room = room;
    app.replaceChildren();
    rememberMeeting(res.meeting, res.role === 'host');
    const ok = await room.start();
    if (!ok) state.room = null;
  }

  function left(res, info) {
    const id = res.meeting.id;
    const map = {
      removed: ['🚫', 'You were removed'], ended: ['👋', 'Meeting ended'], 'ended-by-me': ['🛑', 'Meeting ended'], left: ['👋', 'You left the meeting'],
      replaced: ['📱', 'Joined elsewhere'], full: ['👥', 'Meeting is full'], expired: ['⏳', 'Session expired'], error: ['😕', 'Could not connect'], origin: ['🚫', 'Not allowed'],
    };
    const [emoji, title] = map[info.reason] || ['👋', 'Meeting over'];
    const canRejoin = !['removed', 'ended', 'ended-by-me'].includes(info.reason);
    state.media.stopAll();
    infoScreen({
      emoji, title, text: info.message || '',
      actions: [
        ...(canRejoin ? [{ label: '🔄 Rejoin', kind: 'primary', onClick: () => go(id) }] : []),
        { label: '🚀 Start a new meeting', kind: canRejoin ? '' : 'primary', onClick: () => go(null) },
      ],
    });
  }

  /* ---------------------------------------------------------------- routing / boot */
  function route() {
    if (state.room) return;
    const id = routeId();
    if (!TW.env.rtc) { lobby(); return; }
    if (id) { prejoin(id); return; }
    lobby();
    // shortcuts of the installed app: /meet?instant=1 and /meet?voice=1
    const q = new URLSearchParams(location.search);
    if (q.get('instant') === '1' || q.get('voice') === '1') {
      try { history.replaceState({}, '', '/meet'); } catch { /* sandboxed */ }
      quickCreate({ voice: q.get('voice') === '1' });
    }
  }

  async function boot() {
    try {
      if (STANDALONE) {
        try { state.backend = new TW.LocalBackend(); } catch (e) {
          return infoScreen({ emoji: '🧪', title: 'Open the demo in a browser tab', text: e.message, actions: [] });
        }
      } else state.backend = new TW.ApiBackend();
      try {
        state.cfg = await state.backend.config();
      } catch (e) {
        return errorScreen(e.message || 'Cannot reach the TalkWorld server.', () => boot());
      }
      if (TW.account) {
        TW.account.onChange = (user) => {
          const n = app.querySelector('#lb-name');
          if (user && n && !n.value) n.value = user.name;
        };
        TW.account.init(state.backend, state.cfg);
      }
      global.addEventListener('popstate', route);
      global.addEventListener('hashchange', route);
      route();
    } catch (e) {
      console.error('[TW] start-up failed', e);
      errorScreen('The app could not start: ' + (e && e.message), () => location.reload());
    }
  }

  TW.app = { state, go, boot };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})(window);
