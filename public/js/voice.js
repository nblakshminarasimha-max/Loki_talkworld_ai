/* TalkWorld AI - voice messages and files in the meeting chat.
 * The bytes go to the TalkWorld server (kept in memory until the meeting ends); chat carries only the description. */
(function (global) {
  'use strict';
  const TW = global.TW;
  const { h } = TW;

  const MAX_FILE = 5 * 1024 * 1024;
  const MAX_SECONDS = 60;
  const IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
  const AUDIO = ['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg', 'audio/wav'];
  const FX = [['', 'Normal voice'], ['chip', 'Chipmunk'], ['deep', 'Deep voice'], ['robot', 'Robot']];

  const canRecord = () => Boolean(TW.env.media && typeof global.MediaRecorder === 'function');
  const clock = (s) => Math.floor(s / 60) + ':' + TW.pad(Math.floor(s % 60));
  const sizeText = (n) => (n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

  /** Check a file description that came from someone else. */
  function clean(f) {
    if (!f || typeof f !== 'object' || typeof f.id !== 'string' || !/^[\w-]{16,40}$/.test(f.id)) return null;
    const num = (v, max) => Math.max(0, Math.min(max, Math.floor(Number(v)) || 0));
    const mime = String(f.mime || '').toLowerCase().split(';')[0];
    let kind = f.kind === 'voice' || f.kind === 'image' ? f.kind : 'file';
    // only real audio and safe picture types are ever opened inside the page
    if (kind === 'voice' && !AUDIO.includes(mime)) kind = 'file';
    if (kind === 'image' && !IMAGES.includes(mime)) kind = 'file';
    return { id: f.id, name: String(f.name || 'file').slice(0, 80), size: num(f.size, MAX_FILE), kind, mime: kind === 'file' ? 'application/octet-stream' : mime, dur: num(f.dur, 120), fx: FX.some((x) => x[0] === f.fx) ? f.fx : '' };
  }

  const describe = (f) => (f.kind === 'voice' ? '🎙️ Voice message' : '📎 ' + f.name);

  /* ---------------------------------------------------------------- recording */
  /** Start recording the microphone. Resolves with { stop(), cancel() } or rejects if the mic is refused. */
  async function record({ maxSeconds = MAX_SECONDS, onTick, onLimit } = {}) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const wanted = ['audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
    const type = wanted.find((t) => global.MediaRecorder.isTypeSupported && global.MediaRecorder.isTypeSupported(t));
    let rec;
    try {
      rec = new global.MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 32000 });
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      throw e;
    }
    const chunks = [];
    const started = Date.now();
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    rec.start(500);
    const seconds = () => (Date.now() - started) / 1000;
    const timer = setInterval(() => {
      if (onTick) onTick(seconds());
      if (seconds() >= maxSeconds && onLimit) { clearInterval(timer); onLimit(); }
    }, 200);
    const release = () => { clearInterval(timer); stream.getTracks().forEach((t) => t.stop()); };
    return {
      stop() {
        const dur = Math.max(1, Math.round(Math.min(seconds(), maxSeconds)));
        return new Promise((resolve) => {
          rec.onstop = () => {
            release();
            const mime = String(rec.mimeType || type || 'audio/webm').split(';')[0];
            resolve({ blob: new Blob(chunks, { type: mime }), mime, dur, ext: mime === 'audio/mp4' ? 'm4a' : mime === 'audio/ogg' ? 'ogg' : 'weba' });
          };
          try { rec.stop(); } catch { release(); resolve(null); }
        });
      },
      cancel() {
        rec.onstop = null;
        try { rec.stop(); } catch { /* already stopped */ }
        release();
      },
    };
  }

  /* ---------------------------------------------------------------- playing */
  /** Play a voice message with its fun effect. Returns a function that stops it. */
  function playVoice(url, fx, onEnd) {
    const audio = new Audio(url);
    let ctx = null;
    let over = false;
    const done = () => {
      if (over) return;
      over = true;
      audio.pause();
      if (ctx) ctx.close().catch(() => {});
      if (onEnd) onEnd();
    };
    if (fx === 'chip' || fx === 'deep') {
      audio.preservesPitch = false;
      audio.mozPreservesPitch = false;
      audio.webkitPreservesPitch = false;
      audio.playbackRate = fx === 'chip' ? 1.45 : 0.78;
    }
    if (fx === 'robot') {
      try {
        const C = global.AudioContext || global.webkitAudioContext;
        ctx = new C();
        const ring = ctx.createGain();
        ring.gain.value = 0;
        const osc = ctx.createOscillator();
        osc.frequency.value = 55;
        osc.connect(ring.gain);
        ctx.createMediaElementSource(audio).connect(ring);
        ring.connect(ctx.destination);
        osc.start();
        ctx.resume().catch(() => {});
      } catch { /* play it plain */ }
    }
    audio.addEventListener('ended', done);
    audio.addEventListener('error', done);
    audio.play().catch(done);
    return done;
  }

  /** Big phone photos are made smaller first: faster to send and kinder to the free server. */
  async function shrinkImage(file) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size < 900 * 1024 || !global.createImageBitmap) return file;
    try {
      const img = await global.createImageBitmap(file);
      const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
      const canvas = h('canvas', { width: Math.round(img.width * scale), height: Math.round(img.height * scale) });
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.84));
      if (!blob || blob.size >= file.size) return file;
      return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
    } catch {
      return file;
    }
  }

  TW.voice = { FX, MAX_SECONDS, canRecord, record, playVoice, clean, describe, clock, sizeText, shrinkImage };

  /* ---------------------------------------------------------------- in the meeting chat */
  const Room = TW.Room;
  if (!Room) return;
  const X = {
    filesOn() { return Boolean(this.backend.upload) && this.j.mode !== 'local'; },

    /** Upload and tell the chat. Returns true when it was sent. */
    async sendFile(blob, meta, to) {
      if (!blob || !blob.size) { this.toast('That file is empty.', 'warn'); return false; }
      if (blob.size > MAX_FILE) { this.toast('⚠️ Files up to 5 MB can be sent.', 'warn'); return false; }
      this.toast('⏳ Sending…', '', 1500);
      let saved;
      try {
        saved = await this.backend.upload(this.meetingId, this.j.session, blob, { name: meta.name, to: to || undefined });
      } catch (e) {
        this.toast('⚠️ ' + e.message, 'bad');
        return false;
      }
      const file = clean({ ...meta, id: saved.id, name: saved.name, size: saved.size });
      if (!file) return false;
      const mid = TW.uid(10);
      this.seenMids = this.seenMids || new Set();
      this.seenMids.add(mid);
      const sent = await this.transport.sendChat({ text: '', mid, to: to || undefined, file });
      if (sent === false) { this.toast('⚠️ Could not send. Check your connection.', 'bad'); return false; }
      this.reportLog(to ? { type: 'dm', to, len: 0 } : { type: 'chat', text: describe(file) });
      this.addMsg({ self: true, name: 'You', text: '', ts: Date.now(), dm: Boolean(to), toName: to ? this.nameOf(to) : '', file: { ...file, blob } });
      return true;
    },

    async fileBlob(file) {
      if (!file.blob) file.blob = await this.backend.download(this.meetingId, this.j.session, file.id, file.mime);
      return file.blob;
    },

    fileUrl(file) {
      if (!this.fileUrls) {
        this.fileUrls = new Map();
        this.cleanups.push(() => { for (const u of this.fileUrls.values()) URL.revokeObjectURL(u); this.fileUrls = null; if (this.stopVoice) this.stopVoice(); });
      }
      let url = this.fileUrls.get(file.id);
      if (!url) {
        url = URL.createObjectURL(file.blob);
        this.fileUrls.set(file.id, url);
      }
      return url;
    },

    async saveFile(file) {
      try {
        await this.fileBlob(file);
        const a = h('a', { href: this.fileUrl(file), download: file.name });
        document.body.append(a);
        a.click();
        a.remove();
      } catch (e) { this.toast('⚠️ ' + e.message, 'bad'); }
    },

    fileEl(file) {
      if (file.kind === 'voice') {
        const icon = h('span', { 'aria-hidden': 'true' }, '▶');
        const btn = h('button', { type: 'button', class: 'voice-play', 'aria-label': 'Play voice message' }, icon);
        const bar = h('span', { class: 'voice-wave', 'aria-hidden': 'true' });
        const fx = FX.find((x) => x[0] === file.fx);
        let stop = null;
        btn.addEventListener('click', async () => {
          if (stop) { stop(); return; }
          try { await this.fileBlob(file); } catch (e) { this.toast('⚠️ ' + e.message, 'bad'); return; }
          if (this.stopVoice) this.stopVoice();
          icon.textContent = '⏸';
          bar.classList.add('on');
          stop = playVoice(this.fileUrl(file), file.fx, () => { stop = null; icon.textContent = '▶'; bar.classList.remove('on'); });
          this.stopVoice = stop;
        });
        return h('div', { class: 'voice-msg' }, btn, bar, h('span', { class: 'voice-time' }, clock(file.dur)), fx && fx[0] ? h('span', { class: 'chip' }, fx[1]) : null);
      }
      const box = h('div', { class: 'file-msg' });
      const save = h('button', { type: 'button', class: 'btn small', onclick: () => this.saveFile(file) }, '⬇️ Save');
      const label = h('div', { class: 'file-name', dataset: { notr: '1' } }, (file.kind === 'image' ? '🖼️ ' : '📄 ') + file.name + ' · ' + sizeText(file.size));
      box.append(label);
      if (file.kind === 'image') {
        const view = h('button', { type: 'button', class: 'btn small' }, '👁️ View picture');
        const showIt = async () => {
          try { await this.fileBlob(file); } catch (e) { this.toast('⚠️ ' + e.message, 'bad'); return; }
          view.replaceWith(h('img', { src: this.fileUrl(file), alt: file.name, onload: () => this.scrollChat() }));
        };
        view.addEventListener('click', showIt);
        box.append(view);
        if (file.blob) showIt();
      }
      box.append(save);
      return box;
    },

    /** The extra buttons of the chat box: attach a file and record a voice message. */
    chatTools(toSelect, chatform) {
      if (!this.filesOn()) return { attach: null, mic: null };
      const input = h('input', { type: 'file', class: 'hidden', 'aria-label': 'Choose a file' });
      input.addEventListener('change', async () => {
        const picked = input.files && input.files[0];
        input.value = '';
        if (!picked) return;
        const file = await shrinkImage(picked);
        const kind = IMAGES.includes(file.type) ? 'image' : 'file';
        await this.sendFile(file, { name: file.name || 'file', kind, mime: file.type }, toSelect.value);
      });
      const attach = h('span', { class: 'attach' }, h('button', { type: 'button', class: 'iconbtn', 'aria-label': 'Send a file', title: 'Send a file', onclick: () => input.click() }, '📎'), input);
      const mic = canRecord() ? h('button', { type: 'button', class: 'iconbtn mic-msg', 'aria-label': 'Record a voice message', title: 'Voice message', onclick: () => this.recordVoice(toSelect, chatform()) }, '🎙️') : null;
      return { attach, mic };
    },

    async recordVoice(toSelect, form) {
      if (this.recordingVoice) return;
      this.recordingVoice = true;
      const to = toSelect.value;
      const time = h('b', null, '0:00');
      const fx = h('select', { class: 'input', 'aria-label': 'Voice effect' }, FX.map(([v, n]) => h('option', { value: v }, n)));
      let rec = null;
      let closed = false;
      const bar = h('div', { class: 'recbar' });
      const close = () => {
        closed = true;
        this.recordingVoice = false;
        bar.remove();
        form.classList.remove('hidden');
      };
      const cancel = () => { if (rec) rec.cancel(); rec = null; close(); };
      const send = async () => {
        if (!rec || closed) return;
        const active = rec;
        rec = null;
        const effect = fx.value;
        close();
        const out = await active.stop();
        if (out) await this.sendFile(out.blob, { name: 'voice-message.' + out.ext, kind: 'voice', mime: out.mime, dur: out.dur, fx: effect }, to);
      };
      bar.append(h('span', { class: 'rec-dot', 'aria-hidden': 'true' }), time, fx,
        h('button', { type: 'button', class: 'iconbtn', 'aria-label': 'Cancel voice message', onclick: cancel }, '✖'),
        h('button', { type: 'button', class: 'btn primary small', 'aria-label': 'Send voice message', onclick: send }, '➤'));
      form.classList.add('hidden');
      form.after(bar);
      try {
        // closing the chat panel stops the recording without sending it
        const started = await record({ onTick: (s) => { time.textContent = clock(s); if (!bar.isConnected) cancel(); }, onLimit: send });
        if (closed) started.cancel(); else rec = started;
      } catch (e) {
        close();
        this.toast('📹 ' + TW.mediaErrorMessage(e), 'bad');
      }
    },
  };
  for (const k of Object.getOwnPropertyNames(X)) Object.defineProperty(Room.prototype, k, Object.getOwnPropertyDescriptor(X, k));
})(window);
