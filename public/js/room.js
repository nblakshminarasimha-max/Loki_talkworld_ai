/* TalkWorld AI - the meeting room (video grid, controls, events). Panels live in panels.js. */
(function (global) {
  'use strict';
  const TW = global.TW;
  const { h } = TW;

  const MAX_TILES = 16;
  const DATA_MODES = {
    auto: { label: '🟢 Auto (best quality)', profile: 'auto', q: 'auto', recv: 'auto', mb: '≈ 500–900 MB/hour' },
    low: { label: '🟡 Low data', profile: 'low', q: 'low', recv: 'low', mb: '≈ 200–300 MB/hour' },
    saver: { label: '🟠 Data saver', profile: 'saver', q: 'saver', recv: 'low', mb: '≈ 80–120 MB/hour' },
    audio: { label: '📴 Audio only', profile: 'saver', q: 'saver', recv: 'off', mb: '≈ 20–30 MB/hour' },
  };

  class Room {
    /**
     * @param {{ backend:any, join:any, hostKey:string|null, media:any, initial:{mic:boolean,cam:boolean}, onExit:Function, link:string }} o
     */
    constructor({ backend, join, hostKey, media, initial, onExit, link, cfg }) {
      this.backend = backend;
      this.cfgProvider = cfg && cfg.provider;
      this.cfgTranslate = (cfg && cfg.translate) || null;
      this.cfgAssist = (cfg && cfg.assist) || null;
      this.j = join;
      this.meetingId = join.meeting.id;
      this.meeting = join.meeting;
      this.link = link;
      this.hostKey = hostKey || null;
      this.isHost = join.role === 'host';
      this.hostApi = this.isHost && hostKey ? backend.host(this.meetingId, hostKey) : null;
      this.media = media;
      this.initial = initial || { mic: false, cam: false };
      this.onExit = onExit;
      this.self = { id: join.identity, name: join.name, role: join.role, lang: join.lang };
      this.groupId = null;
      this.groupInfo = null;
      this.my = { mic: false, cam: false, screen: false, hand: false, audioOnly: false, data: TW.store.get('data.mode', 'auto'), mirror: TW.store.get('mirror', true), captions: false, look: '', frame: '' };
      if (!DATA_MODES[this.my.data]) this.my.data = 'auto';
      this.busy = {};
      this.chat = { msgs: [], unread: 0, to: '' };
      this.panel = null;
      this.panelName = '';
      this.pinned = null;
      this.speaking = new Set();
      this.lastSpoke = new Map();
      this.tiles = new Map();
      this.audios = new Map();
      this.caps = new Map();
      this.hostState = null;
      this.seenPending = new Set();
      this.timers = new Set();
      this.startedAt = Date.now();
      this.ready = false;
      this.exited = false;
      this.moving = false;
      this.layoutPref = TW.store.get('layout', 'auto');
      this.prevHand = new Map();
      this.netBad = 0;
      this.selfStream = null;
      this.cleanups = [];
      this.transport = null;
    }

    /* =================================================== lifecycle */
    async start() {
      this.mount();
      try {
        await this.connectMain(this.j);
      } catch (e) {
        this.exit('error', (e && e.message) || 'Could not connect to the meeting.', { retry: true });
        return false;
      }
      this.groupInfo = this.j.assigned || null;
      this.timer(() => { this.ready = true; }, 1800);
      this.timer(() => this.tickClock(), 1000, true);
      if (this.hostApi) { this.pollHost(); this.timer(() => this.pollHost(), 3500, true); }
      this.media.on('ended', (slot) => this.onDeviceEnded(slot));
      this.bindGlobal();
      this.requestWakeLock();

      if (this.j.assigned) {
        // admitted while breakout rooms are open: go straight to my group
        await this.moveTo(this.j.assigned).catch(() => {});
      }
      if (this.initial.mic) await this.setMic(true, { quiet: true });
      if (this.initial.cam) await this.setCam(true, { quiet: true });
      this.transport.setState('lang', this.self.lang);
      if (this.my.data !== 'auto') this.applyDataMode(this.my.data, { quiet: true });
      if (TW.i18n && TW.i18n.onChange) this.cleanups.push(TW.i18n.onChange(() => { this.scheduleRender(); }));
      // closing the tab or the browser still tells the meeting record that I left
      const hide = () => this.reportLeave(true);
      global.addEventListener('pagehide', hide);
      this.cleanups.push(() => global.removeEventListener('pagehide', hide));
      if (this.logOn()) this.sys('📒 ' + this.recordNotice());
      this.scheduleRender();
      return true;
    }

    timer(fn, ms, repeat = false) {
      const t = repeat ? setInterval(fn, ms) : setTimeout(fn, ms);
      this.timers.add(t);
      return t;
    }

    makeTransport(cred) {
      const mode = this.j.mode;
      if (mode === 'livekit') return new TW.LiveKitTransport({ url: cred.url, token: cred.token, selfId: this.self.id });
      const room = cred.room || this.meetingId;
      let sig;
      if (mode === 'local') {
        sig = new TW.BcSignaling({ room, me: this.self });
      } else {
        let first = cred;
        sig = new TW.WsSignaling({
          selfId: this.self.id,
          getCred: async () => {
            if (first) { const c = first; first = null; return c; }
            return this.backend.token(this.meetingId, this.j.session, this.groupId);
          },
        });
      }
      return new TW.MeshTransport({ signaling: sig, iceServers: (cred.rtc && cred.rtc.iceServers) || [] });
    }

    async connectMain(cred) {
      const t = this.makeTransport(cred);
      this.wire(t);
      this.transport = t;
      await t.connect();
    }

    wire(t) {
      t.on('peer', (e) => this.onPeer(e));
      t.on('tracks', (peer) => this.onTracks(peer));
      t.on('chat', (m) => this.onChat(m));
      t.on('react', (m) => this.onReact(m));
      t.on('cap', (m) => this.onCaption(m));
      t.on('ctl', (d) => this.onCtl(d));
      t.on('speaking', (set) => this.onSpeaking(set));
      t.on('status', (s) => this.onStatus(s));
      t.on('closed', (c) => this.onClosed(c));
      t.on('quality', (q) => this.onQuality(q));
      t.on('publish-error', (e) => this.toast('Could not send your ' + (e.slot === 'mic' ? 'microphone' : e.slot === 'cam' ? 'camera' : 'screen') + '. Check your connection.', 'bad'));
    }

    destroy() {
      for (const t of this.timers) { clearTimeout(t); clearInterval(t); }
      this.timers.clear();
      for (const fn of this.cleanups) { try { fn(); } catch { /* ignore */ } }
      this.cleanups = [];
      if (this.recog) { try { this.recog.onend = null; this.recog.stop(); } catch { /* ignore */ } this.recog = null; }
      if (this.transport) { try { this.transport.disconnect(); } catch { /* ignore */ } }
      this.media.stopAll();
      try { if (document.fullscreenElement) document.exitFullscreen(); } catch { /* ignore */ }
      try { if (this.wake) this.wake.release(); } catch { /* ignore */ }
      for (const a of this.audios.values()) { a.srcObject = null; a.remove(); }
      this.audios.clear();
      document.querySelectorAll('.menu,.react-bar,.scrim').forEach((m) => m.remove());
      if (this.el) this.el.remove();
    }

    exit(reason, message, extra = {}) {
      if (this.exited) return;
      this.exited = true;
      if (reason !== 'removed') this.reportLeave(); // the server records a removal itself (and refuses the removed person)
      this.destroy();
      this.onExit({ reason, message, ...extra });
    }

    toast(msg, kind, ms) { TW.toast(msg, kind, ms); }

    /* =================================================== DOM */
    mount() {
      this.gridEl = h('div', { class: 'grid', role: 'list', 'aria-label': 'Participants' });
      this.spotMain = h('div', { class: 'spot-main' });
      this.stripEl = h('div', { class: 'strip' });
      this.captionsEl = h('div', { class: 'captions', 'aria-live': 'polite', 'data-notr': '1' });
      this.globalReact = h('div', { class: 'reactions-global' });
      this.bannerEl = h('div', { class: 'banner-slot' });
      this.audioSink = h('div', { class: 'hidden', 'aria-hidden': 'true' });
      this.stage = h('div', { class: 'stage' }, this.gridEl, h('div', { class: 'spot-wrap' }, this.spotMain, this.stripEl), this.captionsEl, this.globalReact, this.bannerEl);
      this.main = h('div', { class: 'main' }, this.stage);
      this.clockEl = h('span', { class: 'pill', title: 'Meeting time' }, '⏱️ 0:00');
      this.netEl = h('span', { class: 'pill net-ok', title: 'Connection quality' }, '📶');
      this.groupPill = h('span', { class: 'pill hidden' });
      this.topbar = h('div', { class: 'topbar' },
        h('span', { class: 'logo', style: { width: '30px', height: '30px', fontSize: '17px', borderRadius: '10px' }, 'aria-hidden': 'true' }, '🌍'),
        h('div', { class: 'title', title: this.meeting.title }, (this.meeting.hasPassword ? '🔒 ' : '') + this.meeting.title),
        h('div', { class: 'grow' }),
        this.groupPill, this.clockEl, this.netEl,
        h('button', { type: 'button', class: 'iconbtn', title: 'Invite people (I)', 'aria-label': 'Invite people', onclick: () => this.openPanel('invite') }, '🔗'),
        h('button', { type: 'button', class: 'iconbtn only-desktop', title: 'Switch layout', 'aria-label': 'Switch layout', onclick: () => this.cycleLayout() }, '▦'),
        TW.env.fullscreen ? h('button', { type: 'button', class: 'iconbtn only-desktop', title: 'Full screen (F)', 'aria-label': 'Full screen', onclick: () => this.toggleFullscreen() }, '⛶') : null,
      );
      this.buildControls();
      this.el = h('div', { class: 'room', role: 'application', 'aria-label': 'Meeting' }, this.topbar, this.main, this.controlsEl, this.audioSink);
      document.body.append(this.el);
    }

    cbtn(id, icon, label, onclick, extra = {}) {
      const dot = h('span', { class: 'dot', 'aria-hidden': 'true' });
      const b = h('button', {
        type: 'button', class: 'cbtn ' + (extra.cls || ''), id: 'cb-' + id, title: extra.title || label, 'aria-label': extra.title || label, onclick,
      }, h('span', { class: 'ico' }, icon), h('small', null, label), dot);
      b.dot = dot;
      b.ico = b.querySelector('.ico');
      return b;
    }

    buildControls() {
      this.b = {};
      this.b.mic = this.cbtn('mic', '🎤', 'Mic', () => this.toggleMic(), { title: 'Microphone (M)' });
      this.b.cam = this.cbtn('cam', '📹', 'Camera', () => this.toggleCam(), { title: 'Camera (V)' });
      this.b.share = this.cbtn('share', '🖥️', 'Share', () => this.toggleScreen(), { title: 'Share screen (S)', cls: 'only-desktop' });
      this.b.react = this.cbtn('react', '😀', 'React', () => this.openReactions(), { title: 'Reactions (E)' });
      this.b.hand = this.cbtn('hand', '✋', 'Hand', () => this.toggleHand(), { title: 'Raise hand (H)', cls: 'only-desktop' });
      this.b.chat = this.cbtn('chat', '💬', 'Chat', () => this.openPanel('chat'), { title: 'Chat (C)' });
      this.b.people = this.cbtn('people', '👥', 'People', () => this.openPanel('people'), { title: 'People (P)' });
      this.b.more = this.cbtn('more', '⋯', 'More', () => this.openMore(), { title: 'More options' });
      this.b.leave = this.cbtn('leave', '📞', 'Leave', () => this.askLeave(), { title: 'Leave meeting', cls: 'leave' });
      if (!TW.env.display) this.b.share.classList.add('hidden');
      this.controlsEl = h('div', { class: 'controls', role: 'toolbar', 'aria-label': 'Meeting controls' }, Object.values(this.b));
    }

    updateControls() {
      const my = this.my;
      const set = (b, off, on, iconOn, iconOff) => {
        b.classList.toggle('off', Boolean(off));
        b.classList.toggle('on', Boolean(on));
        if (iconOn) b.ico.textContent = (off ? iconOff : iconOn);
      };
      set(this.b.mic, !my.mic, false, '🎤', '🔇');
      this.b.mic.setAttribute('aria-pressed', String(my.mic));
      set(this.b.cam, !my.cam && !my.audioOnly, false, '📹', '📷');
      this.b.cam.classList.toggle('dim', my.audioOnly);
      set(this.b.share, false, my.screen);
      this.b.hand.classList.toggle('on', my.hand);
      this.b.chat.classList.toggle('on', this.panelName === 'chat');
      this.b.people.classList.toggle('on', this.panelName === 'people');
      this.b.chat.dot.textContent = this.chat.unread ? String(Math.min(99, this.chat.unread)) : '';
      const hands = this.peerList().filter((p) => p.state.hand).length + (my.hand ? 1 : 0);
      this.b.people.dot.textContent = hands ? '✋' + hands : this.isHost && this.hostState && this.hostState.pending.length ? String(this.hostState.pending.length) : '';
      this.b.leave.ico.textContent = '📞';
    }

    tickClock() {
      this.clockEl.textContent = '⏱️ ' + TW.fmtClock(Date.now() - this.startedAt);
    }

    /* =================================================== people helpers */
    peerList() { return this.transport ? this.transport.list() : []; }
    getPeer(id) { return this.transport ? this.transport.getPeer(id) : null; }
    nameOf(id) { if (id === this.self.id) return this.self.name; const p = this.getPeer(id); return p ? p.name : 'Someone'; }

    /* =================================================== transport events */
    onPeer({ type, peer }) {
      if (type === 'join') {
        this.syncAudio(peer);
        if (this.ready && this.peerList().length <= 14) {
          this.sys('👋 ' + peer.name + ' joined');
          this.toast('👋 ' + peer.name + ' joined');
        }
      } else if (type === 'leave') {
        this.dropAudio(peer.id);
        if (this.pinned === peer.id) this.pinned = null;
        this.caps.delete(peer.id);
        this.prevHand.delete(peer.id);
        if (this.ready && this.peerList().length <= 14) this.sys('👋 ' + peer.name + ' left');
      } else {
        if (peer.state.hand && !this.prevHand.get(peer.id)) this.toast('✋ ' + peer.name + ' raised a hand');
        this.prevHand.set(peer.id, Boolean(peer.state.hand));
      }
      this.scheduleRender();
    }

    onTracks(peer) { this.syncAudio(peer); this.scheduleRender(); }

    syncAudio(peer) {
      let a = this.audios.get(peer.id);
      if (!a) {
        a = h('audio', { autoplay: true, playsInline: true });
        a.dataset.peer = peer.id;
        this.audios.set(peer.id, a);
        this.audioSink.append(a);
      }
      if (a.srcObject !== peer.stream) a.srcObject = peer.stream;
      this.media.applySink(a);
      const p = a.play();
      if (p && p.catch) p.catch((e) => { if (e && e.name === 'NotAllowedError') this.needAudioTap(); });
    }

    dropAudio(id) {
      const a = this.audios.get(id);
      if (!a) return;
      a.srcObject = null;
      a.remove();
      this.audios.delete(id);
    }

    needAudioTap() {
      if (this.tapBanner || this.exited) return;
      this.tapBanner = this.banner('🔊 Tap to turn on sound', 'warn', { action: 'Enable', onAction: () => this.enableAudio() });
    }

    enableAudio() {
      for (const a of this.audios.values()) a.play().catch(() => {});
      for (const t of this.tiles.values()) if (t.video) t.video.play().catch(() => {});
      if (this.tapBanner) { this.tapBanner.remove(); this.tapBanner = null; }
    }

    onSpeaking(set) {
      this.speaking = set;
      const now = Date.now();
      for (const id of set) this.lastSpoke.set(id, now);
      for (const [id, t] of this.tiles) if (t.spec.kind === 'cam') t.el.classList.toggle('speaking', set.has(id));
      if (this.layoutIsSpot() && !this.pinned && !this.screenSharers().length) {
        clearTimeout(this._spotT);
        this._spotT = setTimeout(() => this.scheduleRender(), 900);
      }
    }

    onStatus(s) {
      if (s.state === 'reconnecting') {
        if (!this.reconBanner) this.reconBanner = this.banner('🔄 Reconnecting…', 'warn');
      } else if (s.state === 'open' && this.reconBanner) {
        this.reconBanner.remove();
        this.reconBanner = null;
        this.toast('✅ Back online', 'good');
      }
    }

    onQuality(q) {
      this.netEl.className = 'pill net-' + q;
      this.netEl.textContent = q === 'good' ? '📶 Good' : q === 'ok' ? '📶 OK' : q === 'poor' ? '📶 Weak' : '📶';
      if (q === 'poor') {
        this.netBad += 1;
        if (this.netBad === 2 && this.my.data === 'auto') this.toast('📶 Your connection is weak. Try ⋯ More → Data saver.', 'warn', 6000);
      } else this.netBad = 0;
    }

    onClosed({ reason, message }) {
      if (this.exited) return;
      const fatal = { removed: '🚫 The host removed you from this meeting.', ended: '👋 The host ended this meeting.', replaced: 'You joined this meeting from another tab or device, so this one was closed.', full: 'This meeting is full.', origin: 'This address is not allowed to join the meeting.' };
      if (fatal[reason]) return this.exit(reason, message || fatal[reason]);
      this.showLost(message || 'The connection to the meeting was lost.');
    }

    showLost(msg) {
      if (this.lostEl) return;
      if (this.reconBanner) { this.reconBanner.remove(); this.reconBanner = null; }
      const btn = h('button', { type: 'button', class: 'btn primary', onclick: () => this.rejoin() }, '🔄 Reconnect');
      this.lostEl = h('div', { class: 'scrim' }, h('div', { class: 'modal' }, h('h3', null, '😕 Connection lost'), h('p', { class: 'muted' }, msg),
        h('div', { class: 'acts' }, btn, h('button', { type: 'button', class: 'btn', onclick: () => this.exit('left', 'You left the meeting.') }, 'Leave'))));
      document.body.append(this.lostEl);
    }

    async rejoin() {
      if (this.lostEl) { this.lostEl.remove(); this.lostEl = null; }
      const b = this.banner('🔄 Reconnecting…', 'warn');
      try {
        await this.moveTo(this.groupInfo, null, { silent: true });
      } catch (e) {
        b.remove();
        if (e && (e.status === 401 || e.status === 410 || e.status === 403)) return this.exit('expired', e.message || 'Your session expired. Please join again.');
        this.showLost((e && e.message) || 'Could not reconnect.');
        return;
      }
      b.remove();
    }

    /* ---- commands from the host / server ---- */
    onCtl(d) {
      if (!d || typeof d !== 'object') return;
      switch (d.type) {
        case 'mute':
          if (this.my.mic) { this.setMic(false, { quiet: true }); this.toast('🔇 The host muted you. You can unmute yourself.', 'warn'); }
          break;
        case 'removed': this.exit('removed', '🚫 The host removed you from this meeting.'); break;
        case 'ended': this.exit('ended', '👋 The host ended this meeting.'); break;
        case 'breakout':
          if (d.group && d.group.id) {
            this.banner('👥 Moving you to ' + String(d.group.name).slice(0, 30) + '…', 'announce', { ms: 3000 });
            this.moveTo({ id: d.group.id, name: d.group.name }, d.token !== undefined ? { room: d.room, token: d.token, url: d.url, rtc: d.rtc } : null).catch(() => {});
          }
          break;
        case 'recall':
          if (this.groupId) { this.banner('🏠 Returning to the main room…', 'announce', { ms: 3000 }); this.moveTo(null).catch(() => {}); }
          break;
        case 'policy': this.onPolicy(d); break;
        case 'notice':
          if (d.kind === 'summary') this.sys('📋 ' + String(d.name || 'Someone').slice(0, 40) + ' asked for an AI summary');
          break;
        case 'broadcast': {
          const text = String(d.text || '').slice(0, 300);
          if (text) {
            this.banner('📣 ' + String(d.from || 'Host').slice(0, 40) + ': ' + text, 'announce', { ms: 9000 });
            this.sys('📣 ' + String(d.from || 'Host').slice(0, 40) + ': ' + text);
          }
          break;
        }
        default:
      }
    }

    async moveTo(group, cred, { silent = false } = {}) {
      if (this.moving) return;
      this.moving = true;
      try {
        const gid = group ? group.id : null;
        const c = cred || (await this.backend.token(this.meetingId, this.j.session, gid));
        const old = this.transport;
        this.groupId = gid;
        this.groupInfo = group || null;
        if (old) old.disconnect();
        for (const id of [...this.audios.keys()]) this.dropAudio(id);
        this.pinned = null;
        this.caps.clear();
        this.prevHand.clear();
        this.ready = false;
        const t = this.makeTransport({ ...c, room: c.room || (gid ? this.meetingId + '__' + gid : this.meetingId) });
        this.wire(t);
        this.transport = t;
        await t.connect();
        this.reapplyLocal();
        this.timer(() => { this.ready = true; }, 1800);
        this.updateGroupPill();
        if (!silent) {
          this.sys(group ? '👥 You are in ' + group.name : '🏠 You are in the main room');
          this.toast(group ? '👥 You are in ' + group.name : '🏠 Back in the main room', 'good');
        }
      } finally {
        this.moving = false;
        this.scheduleRender();
      }
    }

    updateGroupPill() {
      const g = this.groupInfo;
      this.groupPill.classList.toggle('hidden', !g);
      this.groupPill.textContent = g ? '👥 ' + g.name : '';
    }

    reapplyLocal() {
      const t = this.transport;
      for (const slot of ['mic', 'cam', 'screen']) {
        const tr = this.media.tracks[slot];
        if (tr && this.my[slot]) t.setLocalTrack(slot, tr);
        t.setState(slot, Boolean(this.my[slot] && tr));
      }
      t.setState('hand', this.my.hand);
      t.setState('audioOnly', this.my.audioOnly);
      t.setState('lang', this.self.lang);
      const m = DATA_MODES[this.my.data];
      t.setQuality(m.q);
      t.setRecvPref(m.recv);
    }

    /* =================================================== my devices */
    async setMic(on, { quiet = false } = {}) {
      if (this.busy.mic) return;
      this.busy.mic = true;
      try {
        if (on) {
          const t = await this.media.getMic();
          t.enabled = true;
          await this.transport.setLocalTrack('mic', t);
        } else {
          await this.transport.setLocalTrack('mic', null);
          this.media.stop('mic');
        }
        this.my.mic = on;
        this.transport.setState('mic', on);
      } catch (e) {
        if (!quiet || on) this.toast('🎤 ' + TW.mediaErrorMessage(e), 'bad', 6000);
        this.my.mic = false;
      } finally {
        this.busy.mic = false;
        this.updateControls();
        this.scheduleRender();
        if (this.my.mic) this.startCaptionsIfWanted();
      }
    }

    toggleMic() { return this.setMic(!this.my.mic); }

    async setCam(on, { quiet = false } = {}) {
      if (this.busy.cam) return;
      if (on && this.my.audioOnly) { this.toast('📴 Audio-only is on. Turn it off in ⋯ More → Data saver.', 'warn'); return; }
      this.busy.cam = true;
      try {
        if (on) {
          const t = await this.media.getCam(DATA_MODES[this.my.data].profile);
          await this.transport.setLocalTrack('cam', t);
          this.selfStream = new MediaStream([t]);
        } else {
          await this.transport.setLocalTrack('cam', null);
          this.media.stop('cam');
          this.selfStream = null;
        }
        this.my.cam = on;
        this.transport.setState('cam', on);
      } catch (e) {
        if (!quiet || on) this.toast('📹 ' + TW.mediaErrorMessage(e), 'bad', 6000);
        this.my.cam = false;
        this.selfStream = null;
      } finally {
        this.busy.cam = false;
        this.updateControls();
        this.scheduleRender();
      }
    }

    toggleCam() { return this.setCam(!this.my.cam); }

    async flipCamera() {
      if (!this.my.cam) return;
      try {
        const t = await this.media.flipCamera();
        await this.transport.setLocalTrack('cam', t);
        this.selfStream = new MediaStream([t]);
        this.scheduleRender();
      } catch (e) { this.toast('🔄 ' + TW.mediaErrorMessage(e), 'bad'); }
    }

    async setScreen(on) {
      if (this.busy.screen) return;
      this.busy.screen = true;
      try {
        if (on) {
          const t = await this.media.getScreen();
          await this.transport.setLocalTrack('screen', t);
          this.screenStream = new MediaStream([t]);
        } else {
          await this.transport.setLocalTrack('screen', null);
          this.media.stop('screen');
          this.screenStream = null;
        }
        this.my.screen = on;
        this.transport.setState('screen', on);
        if (on) this.toast('🖥️ You are sharing your screen', 'good');
      } catch (e) {
        this.my.screen = false;
        this.screenStream = null;
        if (e && e.name !== 'NotAllowedError') this.toast('🖥️ ' + (e.message || 'Could not share the screen.'), 'bad');
      } finally {
        this.busy.screen = false;
        this.updateControls();
        this.scheduleRender();
      }
    }

    toggleScreen() { return this.setScreen(!this.my.screen); }

    onDeviceEnded(slot) {
      if (slot === 'screen') { this.setScreen(false); return; }
      if (slot === 'mic' && this.my.mic) { this.setMic(false, { quiet: true }); this.toast('🎤 Your microphone was disconnected.', 'warn'); }
      if (slot === 'cam' && this.my.cam) { this.setCam(false, { quiet: true }); this.toast('📷 Your camera was disconnected.', 'warn'); }
    }

    toggleHand() {
      this.my.hand = !this.my.hand;
      this.transport.setState('hand', this.my.hand);
      this.toast(this.my.hand ? '✋ Hand raised' : 'Hand lowered');
      this.updateControls();
      this.scheduleRender();
    }

    openReactions() {
      TW.reactBar(this.b.react, (e) => this.sendReaction(e), () => this.openPanel('chat', { emoji: true }), this.openEffects ? () => this.openEffects() : null);
    }

    sendReaction(emoji) {
      this.transport.sendReaction(emoji);
      this.floatEmoji(this.self.id, emoji);
    }

    onReact(m) {
      if (m.st && this.showSticker) { this.showSticker(m.from, m.st); return; }
      this.floatEmoji(m.from, m.emoji);
      if (m.fx && TW.fx) TW.fx.play(m.fx);
    }

    floatEmoji(id, emoji) {
      const t = this.tiles.get('cam:' + id);
      const layer = t ? t.react : this.globalReact;
      const el = h('div', { class: 'float-emoji', style: { left: 10 + Math.random() * 70 + '%' } }, emoji);
      layer.append(el);
      setTimeout(() => el.remove(), 2500);
      while (layer.children.length > 12) layer.firstChild.remove();
    }

    /* ---- data saver ---- */
    async applyDataMode(mode, { quiet = false } = {}) {
      const m = DATA_MODES[mode];
      if (!m) return;
      this.my.data = mode;
      TW.store.set('data.mode', mode);
      this.media.profile = m.profile;
      this.transport.setQuality(m.q);
      this.transport.setRecvPref(m.recv);
      const audio = mode === 'audio';
      this.my.audioOnly = audio;
      this.transport.setState('audioOnly', audio);
      if (audio && this.my.cam) await this.setCam(false, { quiet: true });
      else if (this.my.cam) { // restart camera at the new quality
        this.media.stop('cam');
        await this.setCam(true, { quiet: true });
      }
      if (!quiet) this.toast(m.label + ' — ' + m.mb);
      this.updateControls();
      this.scheduleRender();
    }

    /* =================================================== tiles */
    screenSharers() {
      const list = [];
      if (this.my.screen && this.screenStream) list.push({ id: this.self.id, self: true });
      for (const p of this.peerList()) if (p.state.screen && p.screenStream && p.screenStream.getVideoTracks().length) list.push({ id: p.id, self: false });
      return list;
    }

    layoutIsSpot() {
      if (this.layoutPref === 'grid') return false;
      if (this.layoutPref === 'speaker') return this.peerList().length > 0 || this.screenSharers().length > 0;
      return Boolean(this.screenSharers().length || this.pinned);
    }

    cycleLayout() {
      const order = ['auto', 'grid', 'speaker'];
      this.layoutPref = order[(order.indexOf(this.layoutPref) + 1) % order.length];
      TW.store.set('layout', this.layoutPref);
      this.toast('Layout: ' + ({ auto: '✨ Auto', grid: '▦ Grid', speaker: '🔍 Speaker' })[this.layoutPref]);
      this.scheduleRender();
    }

    scheduleRender() {
      if (this._raf || this.exited) return;
      this._raf = requestAnimationFrame(() => {
        this._raf = 0;
        if (this.exited) return;
        try {
          this.renderTiles();
          this.updateControls();
          this.refreshPanel();
          this.updateGroupPill();
        } catch (e) { console.error('[TW] render failed', e); }
      });
    }

    computeSpecs() {
      const specs = [];
      for (const s of this.screenSharers()) {
        const name = s.self ? 'Your screen' : this.nameOf(s.id) + '’s screen';
        specs.push({ key: 'screen:' + s.id, kind: 'screen', id: s.id, name, self: s.self });
      }
      specs.push({ key: 'cam:' + this.self.id, kind: 'cam', id: this.self.id, name: this.self.name, self: true });
      for (const p of this.peerList()) specs.push({ key: 'cam:' + p.id, kind: 'cam', id: p.id, name: p.name, self: false });
      return specs;
    }

    chooseVisible(specs) {
      if (specs.length <= MAX_TILES) return { show: specs, hidden: 0 };
      const score = (s) => (s.kind === 'screen' ? 1000 : 0) + (s.self ? 900 : 0) + (this.pinned === s.id ? 800 : 0) + ((this.lastSpoke.get(s.id) || 0) / 1e10) + (this.speaking.has(s.id) ? 100 : 0)
        + (s.self ? 0 : (this.getPeer(s.id) && this.getPeer(s.id).state.cam ? 10 : 0));
      const chosen = new Set([...specs].sort((a, b) => score(b) - score(a)).slice(0, MAX_TILES - 1).map((s) => s.key));
      return { show: specs.filter((s) => chosen.has(s.key)), hidden: specs.length - chosen.size };
    }

    pickSpotMain(specs) {
      const screen = specs.find((s) => s.kind === 'screen');
      if (screen) return screen;
      if (this.pinned) { const p = specs.find((s) => s.kind === 'cam' && s.id === this.pinned); if (p) return p; }
      const others = specs.filter((s) => s.kind === 'cam' && !s.self);
      if (others.length) {
        const speaker = [...others].sort((a, b) => (this.lastSpoke.get(b.id) || 0) - (this.lastSpoke.get(a.id) || 0))[0];
        return speaker;
      }
      return specs.find((s) => s.kind === 'cam');
    }

    renderTiles() {
      const specs = this.computeSpecs();
      const { show, hidden } = this.chooseVisible(specs);
      const spot = this.layoutIsSpot() && show.length > 1;
      this.stage.classList.toggle('spot', spot);

      // make sure every wanted tile exists and is up to date
      const wanted = new Set(show.map((s) => s.key));
      for (const [key, t] of this.tiles) if (!wanted.has(key)) { t.video.srcObject = null; t.el.remove(); this.tiles.delete(key); }
      for (const s of show) {
        let t = this.tiles.get(s.key);
        if (!t) { t = this.createTile(s); this.tiles.set(s.key, t); }
        t.spec = s;
        this.updateTile(t);
      }

      let order = show;
      let mainSpec = null;
      if (spot) {
        mainSpec = this.pickSpotMain(show);
        order = show.filter((s) => s !== mainSpec);
        this.place(this.spotMain, [this.tiles.get(mainSpec.key).el]);
        this.place(this.stripEl, order.map((s) => this.tiles.get(s.key).el));
        this.gridEl.replaceChildren();
      } else {
        const els = show.map((s) => this.tiles.get(s.key).el);
        if (hidden > 0) els.push(this.moreTile(hidden));
        this.place(this.gridEl, els);
        this.spotMain.replaceChildren();
        this.stripEl.replaceChildren();
        const n = els.length;
        const portrait = this.stage.clientHeight > this.stage.clientWidth;
        const cols = n <= 1 ? 1 : n === 2 ? (portrait ? 1 : 2) : n <= 4 ? 2 : n <= 6 ? (portrait ? 2 : 3) : n <= 9 ? 3 : 4;
        this.gridEl.style.setProperty('--cols', String(cols));
      }
    }

    moreTile(n) {
      if (!this._more) this._more = h('button', { type: 'button', class: 'tile more-tile', onclick: () => this.openPanel('people') });
      this._more.textContent = '👥 +' + n;
      return this._more;
    }

    place(parent, els) {
      let moved = false;
      els.forEach((el, i) => {
        if (parent.children[i] !== el) { parent.insertBefore(el, parent.children[i] || null); moved = true; }
      });
      while (parent.children.length > els.length) parent.lastChild.remove();
      if (moved) for (const el of els) { const v = el.querySelector && el.querySelector('video'); if (v && v.paused) v.play().catch(() => {}); }
    }

    createTile(spec) {
      const video = h('video', { autoplay: true, playsInline: true, muted: true });
      video.setAttribute('playsinline', '');
      video.muted = true;
      const nameText = h('span');
      const micIcon = h('b', { 'aria-hidden': 'true' }, '🔇');
      const badges = h('div', { class: 'badges' });
      const status = h('div', { class: 'status' });
      const react = h('div', { class: 'react-layer' });
      const menuBtn = h('button', { type: 'button', class: 'tmenu', 'aria-label': 'Options for ' + spec.name, onclick: (e) => { e.stopPropagation(); this.tileMenu(spec, menuBtn); } }, '⋯');
      const avatar = TW.avatar(spec.name, spec.id);
      const el = h('div', { class: 'tile ' + spec.kind, role: 'listitem', dataset: { id: spec.id, kind: spec.kind }, ondblclick: () => this.togglePin(spec.id) },
        video, avatar, badges, status, h('div', { class: 'name' }, micIcon, nameText), menuBtn, react);
      return { el, video, nameText, micIcon, badges, status, react, avatar, spec };
    }

    setStream(video, stream) {
      if (video.srcObject !== stream) {
        video.srcObject = stream;
        if (stream) video.play().catch(() => {});
      }
    }

    updateTile(t) {
      const s = t.spec;
      const el = t.el;
      const peer = s.self ? null : this.getPeer(s.id);
      const st = s.self ? { mic: this.my.mic, cam: this.my.cam, hand: this.my.hand, audioOnly: this.my.audioOnly, look: this.my.look, frame: this.my.frame } : peer ? peer.state : {};
      t.nameText.textContent = s.name + (s.self && s.kind === 'cam' ? ' (' + (TW.t ? TW.t('You') : 'You') + ')' : '');
      t.avatar.textContent = TW.initials(s.name);
      t.avatar.style.setProperty('--h', String(TW.hue(s.id)));
      el.classList.toggle('pinned', this.pinned === s.id && s.kind === 'cam');
      el.classList.toggle('speaking', s.kind === 'cam' && this.speaking.has(s.id));

      if (s.kind === 'screen') {
        const stream = s.self ? this.screenStream : peer && peer.screenStream;
        this.setStream(t.video, stream || null);
        t.micIcon.textContent = '🖥️';
        t.badges.textContent = '';
        t.status.textContent = '';
        el.classList.remove('cam-off', 'mirror');
        return;
      }

      t.micIcon.textContent = st.mic ? '🎤' : '🔇';
      if (this.decorateTile) this.decorateTile(t, st);
      const parts = [];
      if (!s.self && peer && peer.role === 'host') parts.push('👑');
      if (s.self && this.isHost) parts.push('👑');
      if (st.hand) parts.push('✋');
      if (this.pinned === s.id) parts.push('📌');
      if (st.audioOnly) parts.push('📴');
      t.badges.textContent = parts.join(' ');

      let hasVideo;
      let stream;
      if (s.self) {
        stream = this.selfStream;
        hasVideo = Boolean(this.my.cam && stream);
        el.classList.toggle('mirror', Boolean(this.my.mirror && this.media.facing === 'user'));
      } else {
        stream = peer ? peer.stream : null;
        const recvOff = this.transport && this.transport.recvPref === 'off';
        hasVideo = Boolean(peer && st.cam && !recvOff && stream && stream.getVideoTracks().length);
        el.classList.remove('mirror');
      }
      this.setStream(t.video, hasVideo ? stream : null);
      el.classList.toggle('cam-off', !hasVideo);

      let status = '';
      if (peer) {
        if (peer.conn === 'connecting' || peer.conn === 'new') status = '⏳ Connecting…';
        else if (peer.conn === 'unstable') status = '⚠️ Unstable connection';
        else if (peer.conn === 'failed') status = '⚠️ Cannot connect — tap ⋯ to retry';
        else if (this.transport && this.transport.recvPref === 'off' && st.cam) status = '📴 Video off (data saver)';
      }
      t.status.textContent = status;
    }

    togglePin(id) {
      this.pinned = this.pinned === id ? null : id;
      this.toast(this.pinned ? '📌 Pinned' : 'Unpinned');
      this.scheduleRender();
    }

    tileMenu(spec, anchor) {
      const items = [];
      if (spec.kind === 'cam') items.push({ label: this.pinned === spec.id ? '📍 Unpin' : '📌 Pin to main view', onClick: () => this.togglePin(spec.id) });
      if (!spec.self && spec.kind === 'cam') {
        items.push({ label: '💬 Message privately', onClick: () => this.openPanel('chat', { to: spec.id }) });
        const peer = this.getPeer(spec.id);
        if (peer && peer.conn === 'failed') items.push({ label: '🔄 Retry connection', onClick: () => this.transport.retry(spec.id) });
        if (this.isHost) {
          items.push('hr');
          items.push({ label: '🔇 Mute', onClick: () => this.hostMute(spec.id) });
          items.push({ label: '🚫 Remove from meeting', danger: true, onClick: () => this.hostRemove(spec.id) });
        }
      }
      if (spec.self && spec.kind === 'cam' && (TW.env.mobile || TW.env.touch) && this.my.cam) items.push({ label: '🔄 Flip camera', onClick: () => this.flipCamera() });
      if (spec.self && spec.kind === 'cam') items.push({ label: this.my.mirror ? '🪞 Mirror: on' : '🪞 Mirror: off', onClick: () => { this.my.mirror = !this.my.mirror; TW.store.set('mirror', this.my.mirror); this.scheduleRender(); } });
      if (items.length) TW.menu(anchor, items);
    }

    /* =================================================== captions */
    onCaption(m) {
      const own = m.from === this.self.id;
      if (m.final && this.aiNote) this.aiNote(own ? this.self.name : m.name, m.text, !own); // for the AI summary (assist.js)
      if (!own && this.trCaption && this.trCaption(m)) return; // translated captions (translate.js)
      this.caps.set(m.from, { name: m.name, text: m.text, ts: Date.now() });
      this.renderCaptions();
    }

    renderCaptions() {
      const now = Date.now();
      for (const [k, v] of this.caps) if (now - v.ts > 6000) this.caps.delete(k);
      const lines = [...this.caps.values()].sort((a, b) => b.ts - a.ts).slice(0, 2).reverse();
      this.captionsEl.replaceChildren(...lines.map((l) => (this.capEl ? this.capEl(l) : h('div', null, h('b', null, l.name), l.text))));
      clearTimeout(this._capT);
      if (lines.length) this._capT = setTimeout(() => this.renderCaptions(), 1500);
    }

    startCaptionsIfWanted() { if (this.my.captions && !this.recog) this.startCaptions(); }

    startCaptions() {
      const SR = global.SpeechRecognition || global.webkitSpeechRecognition;
      if (!SR) { this.toast('Live captions are not supported in this browser (try Chrome).', 'warn'); this.my.captions = false; return; }
      if (this.recog) return;
      try {
        const r = new SR();
        r.continuous = true;
        r.interimResults = true;
        r.lang = TW.langTag(this.self.lang);
        let lastSent = 0;
        r.onresult = (ev) => {
          if (this.ttsQuiet && this.ttsQuiet()) return; // do not caption the translation this device is reading aloud
          let text = '';
          let final = false;
          for (let i = ev.resultIndex; i < ev.results.length; i++) { text += ev.results[i][0].transcript; if (ev.results[i].isFinal) final = true; }
          text = text.trim().slice(-280);
          if (!text) return;
          this.onCaption({ from: this.self.id, name: 'You', text, final });
          if (final || Date.now() - lastSent > 700) { lastSent = Date.now(); this.transport.sendCaption(text, final); }
        };
        r.onerror = (ev) => {
          if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') { this.my.captions = false; this.toast('📝 Captions need microphone permission.', 'warn'); this.stopCaptions(); }
          else if (ev.error === 'network') { this.my.captions = false; this.toast('📝 Captions need an internet connection.', 'warn'); this.stopCaptions(); }
        };
        r.onend = () => { this.recog = null; if (this.my.captions && this.my.mic && !this.exited) this.timer(() => this.startCaptions(), 400); };
        r.start();
        this.recog = r;
      } catch { this.my.captions = false; this.recog = null; }
    }

    stopCaptions() { const r = this.recog; this.recog = null; if (r) { try { r.onend = null; r.stop(); } catch { /* ignore */ } } }

    setCaptions(on) {
      this.my.captions = on;
      if (on) { if (!this.my.mic) this.toast('📝 Captions turn on when your mic is on.'); else this.startCaptions(); } else this.stopCaptions();
      this.refreshPanel();
    }

    /* =================================================== banners, system lines */
    banner(text, kind = 'info', { action, onAction, ms } = {}) {
      const el = h('div', { class: 'banner ' + kind, role: 'status', style: { top: 8 + this.bannerEl.children.length * 52 + 'px' } }, h('span', null, text),
        action ? h('button', { type: 'button', class: 'btn small', onclick: () => { if (onAction) onAction(); } }, action) : null);
      this.bannerEl.append(el);
      const remove = () => { el.remove(); };
      if (ms) this.timer(remove, ms);
      return { remove, el };
    }

    sys(text) { this.addMsg({ sys: true, text, ts: Date.now() }); }

    /* =================================================== host actions */
    async pollHost() {
      if (!this.hostApi || this.exited || this._polling) return;
      this._polling = true;
      try {
        const st = await this.hostApi.state();
        this.hostState = st;
        for (const p of st.pending) {
          if (!this.seenPending.has(p.requestId)) {
            this.seenPending.add(p.requestId);
            this.toast('🚪 ' + p.name + ' wants to join', 'warn', 7000);
          }
        }
        this.scheduleRender();
      } catch (e) {
        if (e && e.status === 404 && e.code === 'not_found') { /* meeting vanished */ }
      } finally { this._polling = false; }
    }

    async hostCall(fn, okMsg) {
      try {
        const r = await fn();
        if (okMsg) this.toast(okMsg, 'good');
        this.pollHost();
        return r;
      } catch (e) {
        this.toast('⚠️ ' + ((e && e.message) || 'That did not work.'), 'bad');
        return null;
      }
    }

    hostMute(id) { return this.hostCall(() => this.hostApi.mute({ identity: id }), '🔇 Muted ' + this.nameOf(id)); }

    hostRemove(id) {
      const name = this.nameOf(id);
      TW.modal({
        title: '🚫 Remove ' + name + '?',
        body: h('p', { class: 'muted' }, 'They will be removed and cannot rejoin this meeting.'),
        actions: [
          { label: 'Remove', kind: 'danger', onClick: () => this.hostCall(() => this.hostApi.remove({ identity: id }), '🚫 Removed ' + name) },
          { label: 'Cancel', kind: 'ghost' },
        ],
      });
    }

    askLeave() {
      const actions = [{ label: '🚪 Leave meeting', kind: this.isHost ? '' : 'danger', onClick: () => this.exit('left', 'You left the meeting.') }];
      if (this.hostApi) {
        actions.push({
          label: '🛑 End meeting for everyone',
          kind: 'danger',
          onClick: async () => {
            await this.hostCall(() => this.hostApi.end());
            // the host keeps the record: save it on this device as the meeting closes
            if (this.logOn()) await this.saveRecord('txt', { quiet: true }).catch(() => {});
            this.exit('ended-by-me', 'You ended the meeting for everyone.');
          },
        });
      }
      actions.push({ label: 'Stay', kind: 'ghost' });
      TW.modal({ title: this.isHost ? 'Leave or end the meeting?' : 'Leave the meeting?', body: h('p', { class: 'muted' }, this.isHost ? 'If you leave, others can keep talking. You can rejoin from this browser.' : 'You can join again with the same link.'), actions });
    }

    /* =================================================== misc */
    toggleFullscreen() {
      try {
        if (document.fullscreenElement) document.exitFullscreen();
        else this.el.requestFullscreen();
      } catch { this.toast('Full screen is not available here.', 'warn'); }
    }

    async requestWakeLock() {
      try {
        if (!navigator.wakeLock) return;
        this.wake = await navigator.wakeLock.request('screen');
        const again = async () => { if (document.visibilityState === 'visible' && !this.exited) { try { this.wake = await navigator.wakeLock.request('screen'); } catch { /* ignore */ } } };
        document.addEventListener('visibilitychange', again);
        this.cleanups.push(() => document.removeEventListener('visibilitychange', again));
      } catch { /* not allowed (battery saver, iframe) */ }
    }

    bindGlobal() {
      const key = (e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const t = e.target;
        if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
        if (document.querySelector('.scrim')) return;
        const k = e.key.toLowerCase();
        const map = { m: () => this.toggleMic(), v: () => this.toggleCam(), s: () => TW.env.display && this.toggleScreen(), c: () => this.openPanel('chat'), p: () => this.openPanel('people'), h: () => this.toggleHand(), e: () => this.openReactions(), i: () => this.openPanel('invite'), f: () => this.toggleFullscreen(), '?': () => this.openPanel('help'), escape: () => this.closePanel() };
        if (map[k]) { e.preventDefault(); map[k](); }
      };
      document.addEventListener('keydown', key);
      const resize = TW.debounce(() => this.scheduleRender(), 120);
      global.addEventListener('resize', resize);
      const gesture = () => { this.transport && this.transport.meter && this.transport.meter.resume(); };
      document.addEventListener('pointerdown', gesture);
      this.cleanups.push(() => { document.removeEventListener('keydown', key); global.removeEventListener('resize', resize); document.removeEventListener('pointerdown', gesture); });
    }
  }

  Room.DATA_MODES = DATA_MODES;
  TW.Room = Room;
})(window);
