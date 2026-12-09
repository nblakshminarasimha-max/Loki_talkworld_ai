/* TalkWorld AI - my own camera, microphone and screen.
 * Every call is wrapped so a blocked device never breaks the page. */
(function (global) {
  'use strict';
  const TW = global.TW;
  const { Emitter } = TW;

  const PROFILES = {
    auto: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    low: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 20, max: 24 } },
    saver: { width: { ideal: 320 }, height: { ideal: 180 }, frameRate: { ideal: 12, max: 15 } },
  };

  class MediaManager extends Emitter {
    constructor() {
      super();
      this.tracks = { mic: null, cam: null, screen: null };
      this.profile = 'auto';
      this.facing = 'user';
      this.deviceIds = { mic: TW.store.get('dev.mic', ''), cam: TW.store.get('dev.cam', ''), speaker: TW.store.get('dev.speaker', '') };
      this.audioOpts = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    }

    get available() { return TW.env.media; }

    _audioConstraints() {
      const c = { ...this.audioOpts };
      if (this.deviceIds.mic) c.deviceId = { ideal: this.deviceIds.mic };
      return c;
    }

    _videoConstraints(profile = this.profile) {
      const c = { ...PROFILES[profile] || PROFILES.auto };
      if (this.deviceIds.cam) c.deviceId = { ideal: this.deviceIds.cam };
      else if (TW.env.mobile || TW.env.touch) c.facingMode = { ideal: this.facing };
      return c;
    }

    _adopt(slot, track) {
      const old = this.tracks[slot];
      if (old && old !== track) { try { old.stop(); } catch { /* ignore */ } }
      this.tracks[slot] = track;
      if (track) {
        if (slot === 'cam') track.contentHint = 'motion';
        if (slot === 'screen') track.contentHint = 'detail';
        track.addEventListener('ended', () => {
          if (this.tracks[slot] === track) { this.tracks[slot] = null; this.emit('ended', slot); }
        });
      }
      return track;
    }

    /** One permission prompt for both when possible. Returns { mic, cam, errors }. */
    async preview({ mic = true, cam = true } = {}) {
      const out = { mic: null, cam: null, errors: {} };
      if (!this.available) {
        const e = new TypeError('no mediaDevices');
        out.errors.mic = e; out.errors.cam = e;
        return out;
      }
      if (mic && cam) {
        try {
          const s = await navigator.mediaDevices.getUserMedia({ audio: this._audioConstraints(), video: this._videoConstraints() });
          out.mic = this._adopt('mic', s.getAudioTracks()[0] || null);
          out.cam = this._adopt('cam', s.getVideoTracks()[0] || null);
          return out;
        } catch (e) {
          out.errors.both = e;
        }
      }
      if (mic) { try { out.mic = await this.getMic(); } catch (e) { out.errors.mic = e; } }
      if (cam) { try { out.cam = await this.getCam(); } catch (e) { out.errors.cam = e; } }
      return out;
    }

    async getMic() {
      if (!this.available) throw new TypeError('no mediaDevices');
      const live = this.tracks.mic;
      if (live && live.readyState === 'live') return live;
      let s;
      try {
        s = await navigator.mediaDevices.getUserMedia({ audio: this._audioConstraints() });
      } catch (e) {
        if (e && e.name === 'OverconstrainedError') s = await navigator.mediaDevices.getUserMedia({ audio: true });
        else throw e;
      }
      return this._adopt('mic', s.getAudioTracks()[0]);
    }

    async getCam(profile = this.profile) {
      if (!this.available) throw new TypeError('no mediaDevices');
      const live = this.tracks.cam;
      if (live && live.readyState === 'live' && profile === this.profile) return live;
      let s;
      try {
        s = await navigator.mediaDevices.getUserMedia({ video: this._videoConstraints(profile) });
      } catch (e) {
        if (e && e.name === 'OverconstrainedError') s = await navigator.mediaDevices.getUserMedia({ video: true });
        else throw e;
      }
      this.profile = profile;
      return this._adopt('cam', s.getVideoTracks()[0]);
    }

    async getScreen() {
      if (!TW.env.display) throw Object.assign(new Error('Screen sharing is not supported in this browser.'), { name: 'NotSupportedError' });
      const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false });
      return this._adopt('screen', s.getVideoTracks()[0]);
    }

    stop(slot) {
      const t = this.tracks[slot];
      this.tracks[slot] = null;
      if (t) { try { t.stop(); } catch { /* ignore */ } }
    }

    stopAll() { for (const s of ['mic', 'cam', 'screen']) this.stop(s); }

    setDevice(kind, id) {
      this.deviceIds[kind] = id || '';
      TW.store.set('dev.' + kind, id || '');
    }

    async devices() {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return { mic: [], cam: [], speaker: [] };
        const all = await navigator.mediaDevices.enumerateDevices();
        const pick = (k) => all.filter((d) => d.kind === k).map((d, i) => ({ id: d.deviceId, label: d.label || '' }));
        return { mic: pick('audioinput'), cam: pick('videoinput'), speaker: pick('audiooutput') };
      } catch {
        return { mic: [], cam: [], speaker: [] };
      }
    }

    async flipCamera() {
      this.facing = this.facing === 'user' ? 'environment' : 'user';
      this.deviceIds.cam = '';
      this.stop('cam');
      return this.getCam();
    }

    /** Send the selected speaker to a media element (Chrome/Edge only). */
    applySink(el) {
      const id = this.deviceIds.speaker;
      if (!id || !el || typeof el.setSinkId !== 'function') return;
      el.setSinkId(id).catch(() => {});
    }
  }

  TW.MediaManager = MediaManager;
})(window);
