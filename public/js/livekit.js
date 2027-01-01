// @ts-check
/* TalkWorld AI - LiveKit media (LiveKit Cloud or your own LiveKit server).
 * Presents the same interface as MeshTransport, so the app works with either.
 * The browser connects straight to LiveKit with a short-lived token from our server.
 */
(function (global) {
  'use strict';
  /** @type {any} */
  const TW = global.TW;
  const { Emitter } = TW;

  const T_CTL = 'tw-ctl';
  const T_CHAT = 'tw-chat';
  const T_REACT = 'tw-react';
  const T_CAP = 'tw-cap';
  const T_STATE = 'tw-state';
  const SHARED_STATE = ['hand', 'audioOnly', 'lang', 'look', 'frame'];

  const enc = new TextEncoder();
  const dec = new TextDecoder();

  class LiveKitTransport extends Emitter {
    /**
     * @param {{ url: string, token: string, selfId: string, lk?: any }} o
     */
    constructor({ url, token, selfId, lk }) {
      super();
      this.kind = 'livekit';
      this.url = url;
      this.token = token;
      this.selfId = selfId;
      this.lk = lk || global.LivekitClient;
      /** @type {Map<string, any>} */
      this.peers = new Map();
      this.local = { mic: null, cam: null, screen: null };
      this.mine = { mic: false, cam: false, screen: false, hand: false, audioOnly: false, lang: 'en', recv: 'auto', look: '', frame: '' };
      this.quality = 'auto';
      this.netQuality = 'unknown';
      this.room = null;
      this.closing = false;
      this._queue = Promise.resolve();
      this.recvPref = 'auto';
    }

    async connect() {
      const lk = this.lk;
      if (!lk || !lk.Room) throw new Error('The LiveKit library did not load. Check your internet connection and reload.');
      const room = new lk.Room({ adaptiveStream: false, dynacast: true, stopLocalTrackOnUnpublish: false, disconnectOnPageLeave: true });
      this.room = room;
      const E = lk.RoomEvent;

      room.on(E.ParticipantConnected, (/** @type {any} */ p) => {
        this._ensure(p);
        this._publishState(p.identity);
      });
      room.on(E.ParticipantDisconnected, (/** @type {any} */ p) => this._remove(p.identity));
      room.on(E.TrackPublished, (/** @type {any} */ pub, /** @type {any} */ p) => { this._applyRecv(pub); this._refresh(p); });
      room.on(E.TrackUnpublished, (/** @type {any} */ pub, /** @type {any} */ p) => this._refresh(p));
      room.on(E.TrackSubscribed, (/** @type {any} */ track, /** @type {any} */ pub, /** @type {any} */ p) => this._onTrack(track, pub, p, true));
      room.on(E.TrackUnsubscribed, (/** @type {any} */ track, /** @type {any} */ pub, /** @type {any} */ p) => this._onTrack(track, pub, p, false));
      room.on(E.TrackMuted, (/** @type {any} */ pub, /** @type {any} */ p) => this._onMute(pub, p));
      room.on(E.TrackUnmuted, (/** @type {any} */ pub, /** @type {any} */ p) => this._onMute(pub, p));
      room.on(E.ActiveSpeakersChanged, (/** @type {any[]} */ list) => {
        this.emit('speaking', new Set(list.map((s) => s.identity)));
      });
      room.on(E.DataReceived, (/** @type {Uint8Array} */ payload, /** @type {any} */ participant, /** @type {any} */ _kind, /** @type {string=} */ topic) => this._onData(payload, participant, topic));
      room.on(E.ConnectionQualityChanged, (/** @type {string} */ q, /** @type {any} */ p) => {
        const mapped = q === 'excellent' || q === 'good' ? 'good' : q === 'poor' || q === 'lost' ? 'poor' : 'ok';
        if (room.localParticipant && p === room.localParticipant) {
          if (mapped !== this.netQuality) { this.netQuality = mapped; this.emit('quality', mapped); }
        } else {
          const peer = p && this.peers.get(p.identity);
          if (peer) { peer.quality = mapped; this._emitPeer('update', peer); }
        }
      });
      room.on(E.Reconnecting, () => this.emit('status', { state: 'reconnecting' }));
      room.on(E.SignalReconnecting, () => this.emit('status', { state: 'reconnecting' }));
      room.on(E.Reconnected, () => { this.emit('status', { state: 'open' }); this._publishState(); });
      room.on(E.Disconnected, (/** @type {number|undefined} */ reason) => this._onDisconnected(reason));

      await room.connect(this.url, this.token, { autoSubscribe: true });
      this.selfId = room.localParticipant.identity || this.selfId;
      for (const p of room.remoteParticipants.values()) this._ensure(p);
      this.emit('status', { state: 'open' });
      this._publishState();
    }

    /* ---------- people ---------- */
    _info(/** @type {any} */ p) {
      let meta = {};
      try { meta = JSON.parse(p.metadata || '{}'); } catch { /* ignore */ }
      const id = String(p.identity);
      return {
        id,
        name: String(p.name || 'Guest').slice(0, 40),
        role: id.startsWith('h_') ? 'host' : 'guest',
        lang: String((/** @type {any} */ (meta)).lang || 'en').slice(0, 12),
      };
    }

    _ensure(/** @type {any} */ p) {
      const id = String(p.identity);
      let peer = this.peers.get(id);
      if (peer) return peer;
      const info = this._info(p);
      peer = {
        ...info,
        state: { mic: false, cam: false, screen: false, hand: false, audioOnly: false, lang: info.lang, recv: 'auto' },
        stream: new MediaStream(),
        screenStream: new MediaStream(),
        conn: 'connected',
        quality: 'unknown',
        part: p,
      };
      this.peers.set(id, peer);
      this._refresh(p, false);
      for (const pub of p.trackPublications.values()) { this._applyRecv(pub); if (pub.track) this._onTrack(pub.track, pub, p, true, false); }
      this._emitPeer('join', peer);
      return peer;
    }

    _remove(/** @type {string} */ id) {
      const peer = this.peers.get(id);
      if (!peer) return;
      this.peers.delete(id);
      this._emitPeer('leave', peer);
    }

    _emitPeer(/** @type {string} */ type, /** @type {any} */ peer) { this.emit('peer', { type, peer }); }

    /** mic / cam / screen come from the published tracks themselves. */
    _refresh(/** @type {any} */ p, emit = true) {
      if (!p) return;
      const peer = this.peers.get(String(p.identity));
      if (!peer) return;
      const S = this.lk.Track.Source;
      let mic = false;
      let cam = false;
      let screen = false;
      for (const pub of p.trackPublications.values()) {
        if (pub.source === S.Microphone) mic = !pub.isMuted;
        else if (pub.source === S.Camera) cam = !pub.isMuted;
        else if (pub.source === S.ScreenShare) screen = true;
      }
      const s = peer.state;
      if (s.mic !== mic || s.cam !== cam || s.screen !== screen) {
        s.mic = mic;
        s.cam = cam;
        s.screen = screen;
        if (emit) this._emitPeer('update', peer);
      }
    }

    _onMute(/** @type {any} */ _pub, /** @type {any} */ p) {
      if (!p || (this.room && p === this.room.localParticipant)) return;
      this._refresh(p);
    }

    _onTrack(/** @type {any} */ track, /** @type {any} */ pub, /** @type {any} */ p, /** @type {boolean} */ on, emit = true) {
      const peer = this.peers.get(String(p.identity));
      if (!peer || !track || !track.mediaStreamTrack) return;
      const S = this.lk.Track.Source;
      const mst = track.mediaStreamTrack;
      const target = pub.source === S.ScreenShare ? peer.screenStream : pub.source === S.ScreenShareAudio ? peer.screenStream : peer.stream;
      for (const t of target.getTracks()) if (t === mst || (t.kind === mst.kind && pub.source !== S.ScreenShareAudio)) target.removeTrack(t);
      if (on) target.addTrack(mst);
      this._refresh(p, false);
      if (emit) this.emit('tracks', peer);
      this._emitPeer('update', peer);
    }

    /* ---------- data messages (chat, reactions, state, server commands) ---------- */
    _onData(/** @type {Uint8Array} */ payload, /** @type {any} */ participant, /** @type {string=} */ topic) {
      let d;
      try { d = JSON.parse(dec.decode(payload)); } catch { return; }
      if (!d || typeof d !== 'object') return;
      if (topic === T_CTL) {
        // Only the server (no participant attached) may send commands.
        if (!participant) this.emit('ctl', d);
        return;
      }
      if (!participant) return;
      const from = String(participant.identity);
      const name = String(participant.name || 'Guest').slice(0, 40);
      const ts = Date.now();
      if (topic === T_CHAT) {
        const text = String(d.text || '').slice(0, 1000);
        const file = d.file && typeof d.file === 'object' ? d.file : undefined; // checked again before it is shown
        if (text || file) this.emit('chat', { from, name, ts, text, mid: String(d.mid || '').slice(0, 24), dm: Boolean(d.dm), file });
      } else if (topic === T_REACT) {
        const emoji = Array.from(String(d.emoji || '')).slice(0, 8).join('');
        if (emoji) this.emit('react', { from, name, ts, emoji, fx: String(d.fx || '').slice(0, 12), st: String(d.st || '').slice(0, 12) });
      } else if (topic === T_CAP) {
        const text = String(d.text || '').slice(0, 300);
        if (text) this.emit('cap', { from, name, ts, text, final: Boolean(d.final) });
      } else if (topic === T_STATE) {
        const peer = this.peers.get(from);
        if (!peer) return;
        if ('hand' in d) peer.state.hand = Boolean(d.hand);
        if ('audioOnly' in d) peer.state.audioOnly = Boolean(d.audioOnly);
        if ('lang' in d) { peer.state.lang = String(d.lang).slice(0, 12); peer.lang = peer.state.lang; }
        if ('look' in d) peer.state.look = String(d.look).slice(0, 10);
        if ('frame' in d) peer.state.frame = String(d.frame).slice(0, 10);
        this._emitPeer('update', peer);
      }
    }

    /**
     * @param {string} topic
     * @param {any} obj
     * @param {string} [to]
     */
    async _send(topic, obj, to) {
      const lp = this.room && this.room.localParticipant;
      if (!lp) return false;
      try {
        await lp.publishData(enc.encode(JSON.stringify(obj)), { reliable: true, topic, destinationIdentities: to ? [to] : undefined });
        return true;
      } catch (e) {
        console.warn('[TW] could not send', topic, e);
        return false;
      }
    }

    /** @param {string} [to] */
    _publishState(to) {
      const o = {};
      for (const k of SHARED_STATE) /** @type {any} */ (o)[k] = /** @type {any} */ (this.mine)[k];
      this._send(T_STATE, o, to);
    }

    sendChat({ text, mid, to, file }) { return this._send(T_CHAT, { text, mid, dm: Boolean(to), file }, to); }
    sendReaction(emoji, extra) { return this._send(T_REACT, { emoji, ...extra }); }
    sendCaption(text, final) { return this._send(T_CAP, { text, final }); }

    setState(k, v) {
      /** @type {any} */ (this.mine)[k] = v;
      if (SHARED_STATE.includes(k)) this._publishState();
    }

    /* ---------- my media ---------- */
    setLocalTrack(slot, track) {
      this._queue = this._queue.then(() => this._setLocalTrack(slot, track)).catch((e) => {
        console.warn('[TW] publish failed', slot, e);
        this.emit('publish-error', { slot, error: e });
      });
      return this._queue;
    }

    async _setLocalTrack(/** @type {string} */ slot, /** @type {MediaStreamTrack|null} */ track) {
      const lp = this.room && this.room.localParticipant;
      if (!lp) return;
      const S = this.lk.Track.Source;
      const old = /** @type {any} */ (this.local)[slot];
      if (old === (track || null)) return;
      /** @type {any} */ (this.local)[slot] = track || null;
      if (old) { try { await lp.unpublishTrack(old, false); } catch { /* already gone */ } }
      if (!track) return;
      const source = slot === 'mic' ? S.Microphone : slot === 'cam' ? S.Camera : S.ScreenShare;
      /** @type {any} */
      const opts = { source, name: slot };
      if (slot === 'mic') { opts.dtx = true; opts.red = true; }
      if (slot === 'cam') opts.simulcast = true;
      await lp.publishTrack(track, opts);
    }

    setQuality(q) { this.quality = q; }

    /** What I want to receive: 'auto' | 'low' | 'off' (applies to camera video, not screen share). */
    setRecvPref(pref) {
      this.recvPref = pref;
      this.mine.recv = pref;
      for (const peer of this.peers.values()) for (const pub of peer.part.trackPublications.values()) this._applyRecv(pub);
    }

    _applyRecv(/** @type {any} */ pub) {
      try {
        if (!pub || pub.kind !== 'video' || pub.source !== this.lk.Track.Source.Camera) return;
        const VQ = this.lk.VideoQuality;
        if (this.recvPref === 'off') { pub.setSubscribed(false); return; }
        pub.setSubscribed(true);
        const n = this.peers.size;
        pub.setVideoQuality(this.recvPref === 'low' || n > 9 ? VQ.LOW : n > 4 ? VQ.MEDIUM : VQ.HIGH);
      } catch { /* publication may be gone */ }
    }

    list() { return [...this.peers.values()]; }
    getPeer(/** @type {string} */ id) { return this.peers.get(id) || null; }
    retry() {}

    levelOf(/** @type {string} */ id) {
      const room = this.room;
      if (!room) return 0;
      if (id === this.selfId) return room.localParticipant ? room.localParticipant.audioLevel || 0 : 0;
      const peer = this.peers.get(id);
      return peer ? peer.part.audioLevel || 0 : 0;
    }

    _onDisconnected(/** @type {number|undefined} */ reason) {
      if (this.closing) return;
      const R = this.lk.DisconnectReason || {};
      let why = 'lost';
      let message = 'The connection was lost.';
      if (reason === R.PARTICIPANT_REMOVED) { why = 'removed'; message = 'You were removed from this meeting.'; }
      else if (reason === R.ROOM_DELETED) { why = 'ended'; message = 'The host ended the meeting.'; }
      else if (reason === R.DUPLICATE_IDENTITY) { why = 'replaced'; message = 'You joined from another device or tab.'; }
      else if (reason === R.SERVER_SHUTDOWN) message = 'The media server restarted.';
      this.emit('closed', { reason: why, message });
    }

    disconnect() {
      this.closing = true;
      const room = this.room;
      this.room = null;
      try { if (room) room.disconnect(false); } catch { /* ignore */ }
      this.peers.clear();
      this.removeAll();
    }
  }

  TW.LiveKitTransport = LiveKitTransport;
})(window);
