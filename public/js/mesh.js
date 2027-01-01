/* TalkWorld AI - direct (peer-to-peer) media.
 *
 * Every pair of people shares ONE RTCPeerConnection with three fixed media
 * slots: 0 = microphone, 1 = camera, 2 = screen share. The person with the
 * smaller id always sends the offer, so the two sides can never collide
 * ("glare"). After the first handshake nothing is renegotiated: turning the
 * camera or screen on/off just swaps the track inside its slot (replaceTrack).
 * Chat, reactions and on/off state travel through the signaling channel.
 */
(function (global) {
  'use strict';
  const TW = global.TW;
  const { Emitter } = TW;

  const SLOTS = ['mic', 'cam', 'screen'];
  const STATE_KEYS = ['mic', 'cam', 'screen', 'hand', 'audioOnly', 'lang', 'recv', 'look', 'frame'];
  const MAX_AUTO_RESTARTS = 6;

  /* ---------- audio level meter (speaking indicator) ---------- */
  class LevelMeter {
    constructor() {
      this.ctx = null;
      this.items = new Map(); // key -> { track, analyser, src, buf, level, speaking, last }
      this.timer = null;
      this.onChange = null;
    }

    _ctx() {
      if (this.ctx) return this.ctx;
      try {
        const C = global.AudioContext || global.webkitAudioContext;
        if (!C) return null;
        this.ctx = new C();
      } catch { this.ctx = null; }
      return this.ctx;
    }

    resume() { try { if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); } catch { /* ignore */ } }

    watch(key, track) {
      const old = this.items.get(key);
      if (old && old.track === track) return;
      this.unwatch(key);
      if (!track) return;
      const ctx = this._ctx();
      if (!ctx) return;
      try {
        const src = ctx.createMediaStreamSource(new MediaStream([track]));
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        src.connect(analyser);
        this.items.set(key, { track, src, analyser, buf: new Uint8Array(analyser.fftSize), level: 0, speaking: false, quiet: 0 });
        if (!this.timer) this.timer = setInterval(() => this._tick(), 150);
      } catch { /* analysers are optional */ }
    }

    unwatch(key) {
      const it = this.items.get(key);
      if (!it) return;
      try { it.src.disconnect(); } catch { /* ignore */ }
      this.items.delete(key);
      if (!this.items.size && this.timer) { clearInterval(this.timer); this.timer = null; }
    }

    _tick() {
      let changed = false;
      for (const it of this.items.values()) {
        try {
          it.analyser.getByteTimeDomainData(it.buf);
          let sum = 0;
          for (let i = 0; i < it.buf.length; i++) { const v = (it.buf[i] - 128) / 128; sum += v * v; }
          it.level = Math.sqrt(sum / it.buf.length);
        } catch { it.level = 0; }
        const on = it.level > 0.03;
        if (on) it.quiet = 0; else it.quiet += 1;
        const speaking = on || (it.speaking && it.quiet < 5);
        if (speaking !== it.speaking) { it.speaking = speaking; changed = true; }
      }
      if (changed && this.onChange) this.onChange(this.speakingKeys());
    }

    speakingKeys() { return new Set([...this.items].filter(([, v]) => v.speaking).map(([k]) => k)); }
    levelOf(key) { const it = this.items.get(key); return it ? it.level : 0; }

    close() {
      for (const k of [...this.items.keys()]) this.unwatch(k);
      if (this.ctx) { try { this.ctx.close(); } catch { /* ignore */ } this.ctx = null; }
    }
  }
  TW.LevelMeter = LevelMeter;

  /* ---------- one remote person ---------- */
  class Peer {
    constructor(mesh, info) {
      this.mesh = mesh;
      this.id = info.id;
      this.name = info.name || 'Guest';
      this.role = info.role || 'guest';
      this.lang = info.lang || 'en';
      this.state = Object.assign({ mic: false, cam: false, screen: false, hand: false, audioOnly: false, lang: this.lang, recv: 'auto' }, info.state || {});
      this.stream = new MediaStream();
      this.screenStream = new MediaStream();
      this.conn = 'new';
      this.quality = 'unknown';
      this.pc = null;
      this.gen = '';
      this.queue = Promise.resolve();
      this.pendingIce = [];
      this.restarts = 0;
      this.timers = new Set();
      this.dead = false;
    }

    get offerer() { return this.mesh.selfId < this.id; }

    _after(ms, fn) {
      const t = setTimeout(() => { this.timers.delete(t); if (!this.dead) fn(); }, ms);
      this.timers.add(t);
      return t;
    }

    _newPc(gen) {
      this._closePc();
      this.gen = gen;
      this.pendingIce = [];
      const pc = new RTCPeerConnection({ iceServers: this.mesh.iceServers, bundlePolicy: 'max-bundle' });
      this.pc = pc;
      this.conn = 'connecting';
      pc.onicecandidate = (e) => {
        if (e.candidate && this.pc === pc) this.mesh.sig.sendSig(this.id, { type: 'ice', gen: this.gen, c: e.candidate.toJSON() });
      };
      pc.ontrack = (e) => this._onTrack(pc, e);
      pc.onconnectionstatechange = () => this._onConn(pc);
      this._watchdog = this._after(16000, () => {
        if (this.pc === pc && this.conn !== 'connected') this._recover('timeout');
      });
      return pc;
    }

    _closePc() {
      const pc = this.pc;
      this.pc = null;
      if (!pc) return;
      pc.onicecandidate = pc.ontrack = pc.onconnectionstatechange = null;
      try { pc.close(); } catch { /* ignore */ }
      for (const s of [this.stream, this.screenStream]) for (const t of s.getTracks()) s.removeTrack(t);
    }

    _onTrack(pc, e) {
      if (this.pc !== pc) return;
      const idx = pc.getTransceivers().indexOf(e.transceiver);
      const target = idx === 2 ? this.screenStream : this.stream;
      for (const t of target.getTracks()) if (t.kind === e.track.kind) target.removeTrack(t);
      target.addTrack(e.track);
      this.mesh._watchAudio(this);
      this.mesh.emit('tracks', this);
    }

    _onConn(pc) {
      if (this.pc !== pc) return;
      const st = pc.connectionState;
      if (st === 'connected') {
        this.conn = 'connected';
        this.restarts = 0;
        this.applySendParams();
        this.mesh._emitPeer('update', this);
      } else if (st === 'disconnected') {
        this.conn = 'unstable';
        this.mesh._emitPeer('update', this);
        this._after(4000, () => { if (this.pc === pc && this.conn !== 'connected') this._recover('disconnected'); });
      } else if (st === 'failed') {
        this.conn = 'failed';
        this.mesh._emitPeer('update', this);
        this._recover('failed');
      }
    }

    _recover(why) {
      if (this.dead) return;
      if (this.restarts >= MAX_AUTO_RESTARTS) {
        this.conn = 'failed';
        this.mesh._emitPeer('update', this);
        return;
      }
      this.restarts += 1;
      if (this.offerer) {
        // first tries: gentle ICE restart; later: a completely new connection
        this.startOffer(this.restarts <= 2 && this.pc ? 'ice' : 'new').catch((e) => console.warn('[TW] restart failed', why, e));
      } else {
        this.mesh.sig.sendSig(this.id, { type: 'restart', gen: this.gen });
      }
    }

    async startOffer(mode = 'new') {
      let pc = this.pc;
      if (mode === 'new' || !pc) {
        pc = this._newPc(String(Date.now()) + TW.uid(4));
        const tr = (kind, src) => pc.addTransceiver(this.mesh.local[src] || kind, { direction: 'sendrecv' });
        tr('audio', 'mic');
        tr('video', 'cam');
        tr('video', 'screen');
      }
      const offer = await pc.createOffer(mode === 'ice' ? { iceRestart: true } : undefined);
      if (this.pc !== pc) return;
      await pc.setLocalDescription(offer);
      this.mesh.sig.sendSig(this.id, { type: 'offer', gen: this.gen, sdp: pc.localDescription.sdp });
      this.applySendParams();
    }

    /** All signaling for this person runs one-at-a-time, in order. */
    handleSig(d) {
      this.queue = this.queue.then(() => this._handleSig(d)).catch((e) => console.warn('[TW] signaling error', e));
    }

    async _handleSig(d) {
      if (this.dead || !d || typeof d !== 'object') return;
      if (d.type === 'offer') {
        if (this.offerer) return; // only the smaller id offers
        let pc = this.pc;
        if (!pc || d.gen !== this.gen) pc = this._newPc(d.gen);
        await pc.setRemoteDescription({ type: 'offer', sdp: d.sdp });
        pc.getTransceivers().slice(0, 3).forEach((t, i) => {
          t.direction = 'sendrecv';
          const track = this.mesh.local[SLOTS[i]];
          if (track && t.sender.track !== track) t.sender.replaceTrack(track).catch(() => {});
        });
        const answer = await pc.createAnswer();
        if (this.pc !== pc) return;
        await pc.setLocalDescription(answer);
        this.mesh.sig.sendSig(this.id, { type: 'answer', gen: this.gen, sdp: pc.localDescription.sdp });
        await this._flushIce(pc);
        this.applySendParams();
      } else if (d.type === 'answer') {
        const pc = this.pc;
        if (!pc || d.gen !== this.gen || pc.signalingState !== 'have-local-offer') return;
        await pc.setRemoteDescription({ type: 'answer', sdp: d.sdp });
        await this._flushIce(pc);
      } else if (d.type === 'ice') {
        const pc = this.pc;
        if (!pc || d.gen !== this.gen || !d.c) return;
        if (!pc.remoteDescription) { this.pendingIce.push(d.c); return; }
        try { await pc.addIceCandidate(d.c); } catch (e) { /* stale candidates are harmless */ }
      } else if (d.type === 'restart') {
        if (this.offerer && this.pc && d.gen === this.gen) {
          this.restarts += 1;
          if (this.restarts <= MAX_AUTO_RESTARTS) await this.startOffer(this.restarts <= 2 ? 'ice' : 'new');
        }
      }
    }

    async _flushIce(pc) {
      const list = this.pendingIce.splice(0);
      for (const c of list) { try { await pc.addIceCandidate(c); } catch { /* ignore */ } }
    }

    syncSender(slot) {
      const pc = this.pc;
      if (!pc) return;
      const i = SLOTS.indexOf(slot);
      const t = pc.getTransceivers()[i];
      if (!t || !t.sender) return;
      const track = this.mesh.local[slot] || null;
      if (t.sender.track === track) return;
      t.sender.replaceTrack(track).then(() => this.applySendParams()).catch(() => {});
    }

    /** Bitrate / resolution limits for what I send to this person. */
    applySendParams() {
      const pc = this.pc;
      if (!pc || this.dead) return;
      const q = this.mesh.quality;
      const n = Math.max(1, this.mesh.peers.size);
      const budget = 1_600_000 / n;
      let camRate = TW.clamp(budget, 150_000, 1_200_000);
      let scale = 1;
      let fps = 30;
      const pref = this.state.recv;
      if (q === 'low' || pref === 'low') { camRate = Math.min(camRate, 250_000); scale = 2; fps = 20; }
      if (q === 'saver') { camRate = Math.min(camRate, 110_000); scale = 3; fps = 12; }
      const active = pref !== 'off';
      const slots = pc.getTransceivers();
      const set = async (t, enc) => {
        try {
          if (!t || !t.sender || !t.sender.track) return;
          const p = t.sender.getParameters();
          if (!p.encodings || !p.encodings.length) p.encodings = [{}];
          Object.assign(p.encodings[0], enc);
          await t.sender.setParameters(p);
        } catch { /* some browsers reject unsupported fields */ }
      };
      set(slots[1], { maxBitrate: camRate, scaleResolutionDownBy: scale, maxFramerate: fps, active });
      set(slots[2], { maxBitrate: TW.clamp(budget * 1.2, 250_000, 1_500_000) });
    }

    async stats() {
      const pc = this.pc;
      if (!pc || this.conn !== 'connected') return null;
      const rep = await pc.getStats();
      let rtt = null;
      let lost = 0;
      let recv = 0;
      rep.forEach((r) => {
        if (r.type === 'candidate-pair' && (r.nominated || r.selected) && r.state === 'succeeded' && typeof r.currentRoundTripTime === 'number') rtt = r.currentRoundTripTime * 1000;
        if (r.type === 'inbound-rtp' && !r.isRemote) { lost += r.packetsLost || 0; recv += r.packetsReceived || 0; }
      });
      return { rtt, lost, recv };
    }

    destroy() {
      this.dead = true;
      for (const t of this.timers) clearTimeout(t);
      this.timers.clear();
      this._closePc();
    }
  }

  /* ---------- the room ---------- */
  class MeshTransport extends Emitter {
    constructor({ signaling, iceServers }) {
      super();
      this.kind = 'mesh';
      this.sig = signaling;
      this.iceServers = iceServers || [];
      this.peers = new Map();
      this.local = { mic: null, cam: null, screen: null };
      this.mine = { mic: false, cam: false, screen: false, hand: false, audioOnly: false, lang: 'en', recv: 'auto', look: '', frame: '' };
      this.quality = 'auto';
      this.selfId = signaling.self || '';
      this.meter = new LevelMeter();
      this.meter.onChange = (keys) => this.emit('speaking', this._speakingIds(keys));
      this.netQuality = 'unknown';
      this._prevLoss = new Map();
    }

    async connect() {
      const s = this.sig;
      s.on('hello', ({ self, peers, again }) => {
        this.selfId = self;
        const ids = new Set(peers.map((p) => p.id));
        if (again) for (const id of [...this.peers.keys()]) if (!ids.has(id)) this._removePeer(id);
        for (const p of peers) this._ensurePeer(p);
        for (const k of STATE_KEYS) s.setState(k, this.mine[k]);
      });
      s.on('join', (p) => this._ensurePeer(p));
      s.on('leave', (id) => this._removePeer(id));
      s.on('state', ({ id, k, v }) => {
        const p = this.peers.get(id);
        if (!p) return;
        p.state[k] = v;
        if (k === 'lang') p.lang = v;
        if (k === 'recv') p.applySendParams();
        this._emitPeer('update', p);
      });
      s.on('sig', ({ from, d }) => {
        let p = this.peers.get(from);
        if (!p) p = this._ensurePeer({ id: from, name: 'Guest' }, { passive: true });
        p.handleSig(d);
      });
      s.on('pub', (m) => {
        const base = { from: m.from, name: m.name, ts: m.ts || Date.now() };
        if (m.topic === 'chat') this.emit('chat', { ...base, text: m.d.text, mid: m.d.mid, dm: Boolean(m.d.dm), file: m.d.file });
        else if (m.topic === 'react') this.emit('react', { ...base, emoji: m.d.emoji, fx: m.d.fx, st: m.d.st });
        else if (m.topic === 'cap') this.emit('cap', { ...base, text: m.d.text, final: Boolean(m.d.final) });
      });
      s.on('ctl', (d) => this.emit('ctl', d));
      s.on('status', (st) => {
        if (st.state === 'closed') this.emit('closed', { reason: st.reason, message: st.message });
        else this.emit('status', st);
      });
      s.on('rtt', (ms) => this.emit('rtt', ms));
      await s.start();
      this._statsTimer = setInterval(() => this._pollStats(), 3000);
    }

    _ensurePeer(info, { passive = false } = {}) {
      if (!info || !info.id || info.id === this.selfId) return null;
      let p = this.peers.get(info.id);
      if (p) {
        if (info.name && !passive) p.name = info.name;
        if (info.role && !passive) p.role = info.role;
        if (info.state && !passive) Object.assign(p.state, info.state);
        return p;
      }
      p = new Peer(this, info);
      this.peers.set(p.id, p);
      this._emitPeer('join', p);
      for (const q of this.peers.values()) q.applySendParams();
      if (p.offerer && !passive) {
        p.startOffer('new').catch((e) => { console.warn('[TW] offer failed', e); p.conn = 'failed'; this._emitPeer('update', p); });
      }
      return p;
    }

    _removePeer(id) {
      const p = this.peers.get(id);
      if (!p) return;
      this.peers.delete(id);
      this.meter.unwatch(id);
      p.destroy();
      this._emitPeer('leave', p);
      for (const q of this.peers.values()) q.applySendParams();
    }

    _emitPeer(type, peer) {
      if (type !== 'leave') this._watchAudio(peer);
      this.emit('peer', { type, peer });
    }

    _watchAudio(p) {
      const t = p.stream.getAudioTracks()[0];
      if (t && p.state.mic !== false) this.meter.watch(p.id, t);
      else if (!t) this.meter.unwatch(p.id);
    }

    list() { return [...this.peers.values()]; }
    getPeer(id) { return this.peers.get(id) || null; }

    /** Put a camera / mic / screen track into its slot for everyone (null = stop sending). */
    setLocalTrack(slot, track) {
      this.local[slot] = track || null;
      for (const p of this.peers.values()) p.syncSender(slot);
      if (slot === 'mic') this.meter.watch('self', track);
    }

    setState(k, v) {
      this.mine[k] = v;
      this.sig.setState(k, v);
    }

    setQuality(q) {
      this.quality = q;
      for (const p of this.peers.values()) p.applySendParams();
    }

    /** Ask others to send me less video: 'auto' | 'low' | 'off'. */
    setRecvPref(pref) { this.setState('recv', pref); }

    sendChat({ text, mid, to, file }) { return this.sig.publish('chat', { text, mid, dm: Boolean(to), file }, to); }
    sendReaction(emoji, extra) { return this.sig.publish('react', { emoji, ...extra }); }
    sendCaption(text, final) { return this.sig.publish('cap', { text, final }); }

    retry(id) {
      const p = this.peers.get(id);
      if (!p) return;
      p.restarts = 0;
      if (p.offerer) p.startOffer('new').catch(() => {});
      else this.sig.sendSig(id, { type: 'restart', gen: p.gen });
    }

    async _pollStats() {
      const sample = [];
      for (const p of this.peers.values()) {
        try {
          const s = await p.stats();
          if (!s) continue;
          const prev = this._prevLoss.get(p.id) || { lost: 0, recv: 0 };
          const dLost = Math.max(0, s.lost - prev.lost);
          const dRecv = Math.max(0, s.recv - prev.recv);
          this._prevLoss.set(p.id, { lost: s.lost, recv: s.recv });
          const loss = dLost + dRecv ? dLost / (dLost + dRecv) : 0;
          const rtt = s.rtt == null ? 0 : s.rtt;
          const q = loss > 0.08 || rtt > 500 ? 'poor' : loss > 0.03 || rtt > 250 ? 'ok' : 'good';
          if (q !== p.quality) { p.quality = q; this._emitPeer('update', p); }
          sample.push(q);
        } catch { /* ignore */ }
      }
      let overall = 'unknown';
      if (sample.length) overall = sample.includes('poor') ? 'poor' : sample.includes('ok') ? 'ok' : 'good';
      if (overall !== this.netQuality) { this.netQuality = overall; this.emit('quality', overall); }
    }

    _speakingIds(keys) {
      const out = new Set();
      for (const k of keys) out.add(k === 'self' ? this.selfId : k);
      return out;
    }

    levelOf(id) { return this.meter.levelOf(id === this.selfId ? 'self' : id); }

    disconnect() {
      clearInterval(this._statsTimer);
      for (const p of this.peers.values()) p.destroy();
      this.peers.clear();
      this.meter.close();
      try { this.sig.close(); } catch { /* ignore */ }
      this.removeAll();
    }
  }

  TW.MeshTransport = MeshTransport;
})(window);
