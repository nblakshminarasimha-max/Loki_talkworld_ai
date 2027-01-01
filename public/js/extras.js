/* TalkWorld AI - extras: save the chat, and record the meeting on THIS device.
 * Recording never uploads anything: the file is saved on the person's own phone/computer,
 * and everyone in the meeting is told in the chat that a recording started. */
(function (global) {
  'use strict';
  const TW = global.TW;
  const { h } = TW;
  const Room = TW.Room;

  const MAX_REC_MS = 45 * 60 * 1000; // keeps phone memory safe
  const FPS_MS = 100; // ~10 pictures per second is plenty for a meeting
  const MIME = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];

  const pad = (n) => String(n).padStart(2, '0');
  const stamp = (d = new Date()) => d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes());

  /** Save a Blob as a file. Returns false if the browser blocks downloads (e.g. a sandboxed preview). */
  function download(blob, name) {
    try {
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: name, style: { display: 'none' } });
      document.body.append(a);
      a.click();
      setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 30000);
      return true;
    } catch {
      return false;
    }
  }

  TW.canRecord = () => {
    try {
      return typeof MediaRecorder === 'function'
        && typeof (global.AudioContext || global.webkitAudioContext) === 'function'
        && typeof HTMLCanvasElement !== 'undefined'
        && typeof HTMLCanvasElement.prototype.captureStream === 'function';
    } catch { return false; }
  };

  const X = {
    /* ================= chat transcript ================= */
    chatTranscript() {
      const lines = ['TalkWorld AI - chat from meeting ' + this.meetingId, 'Saved ' + new Date().toLocaleString(), ''];
      for (const m of this.chat.msgs) {
        const t = TW.fmtTime(m.ts);
        if (m.sys) lines.push('[' + t + '] * ' + m.text);
        else lines.push('[' + t + '] ' + (m.self ? 'You' : m.name) + (m.dm ? (m.self ? ' (private to ' + (m.toName || 'one person') + ')' : ' (private)') : '') + ': ' + (m.file ? (m.file.kind === 'voice' ? '[voice message]' : '[file: ' + m.file.name + ']') : m.text));
      }
      return lines.join('\n') + '\n';
    },

    async saveChat() {
      if (!this.chat.msgs.length) { this.toast('No messages to save yet 🙂'); return; }
      const text = this.chatTranscript();
      const ok = download(new Blob([text], { type: 'text/plain;charset=utf-8' }), 'TalkWorld-chat-' + this.meetingId + '-' + stamp() + '.txt');
      if (ok) { this.toast('💾 Chat saved to your device', 'good'); return; }
      this.toast((await TW.copyText(text)) ? '📋 Downloads are blocked here - chat copied instead' : 'Could not save the chat here', 'warn');
    },

    async copyChat() {
      if (!this.chat.msgs.length) { this.toast('No messages to copy yet 🙂'); return; }
      this.toast((await TW.copyText(this.chatTranscript())) ? '📋 Chat copied' : 'Could not copy here', 'warn');
    },

    /* ================= the meeting record (who joined, public chat, who wrote to whom) ================= */
    logOn() { return this.meeting.keepLog !== false; },

    /** Hosts can always record video; guests only when the host allows it. */
    canRecordVideo() { return this.isHost || this.meeting.recordPolicy === 'everyone'; },

    recordNotice() {
      return this.isHost
        ? 'A record is kept for you, the host: who joins and leaves, the public chat, and who sends private messages to whom. Private message text is never saved. Everyone is told this.'
        : 'The host keeps a record of who joins and leaves, the public chat, and who sends private messages to whom. Private message text is never saved.';
    },

    /** Tell the record about something I just did. Fire and forget: a problem here must never disturb the meeting. */
    reportLog(body) {
      if (this.exited || !this.logOn()) return;
      try { Promise.resolve(this.backend.log(this.meetingId, this.j.session, body)).catch(() => {}); } catch { /* ignore */ }
    },

    reportLeave(closing = false) {
      if (this._leftSent) return;
      this._leftSent = true;
      if (!this.logOn()) return;
      try {
        if (!this.backend.beacon(this.meetingId, this.j.session, { type: 'leave' }) && !closing) this.reportLog({ type: 'leave' });
      } catch { /* ignore */ }
    },

    onPolicy(d) {
      const before = { keep: this.logOn(), rec: this.canRecordVideo() };
      this.meeting = { ...this.meeting, recordPolicy: d.recordPolicy === 'everyone' ? 'everyone' : 'host', keepLog: d.keepLog !== false };
      if (before.keep !== this.logOn()) {
        const msg = this.logOn() ? '📒 The host turned the meeting record on' : '📒 The host turned the meeting record off. Nothing more is being noted';
        this.sys(msg);
        if (this.logOn()) this.sys('📒 ' + this.recordNotice());
        this.banner(msg, 'announce', { ms: 7000 });
      }
      if (before.rec !== this.canRecordVideo()) {
        const msg = this.canRecordVideo() ? '🔴 The host allows everyone to record on their own device.' : '🔴 Only the host can record this meeting now.';
        this.sys(msg);
        if (!this.isHost) this.toast(msg, 'warn', 5000);
        if (this.rec) {
          this.stopRecording();
          this.toast('The host switched off recording for guests. Your recording was saved.', 'warn', 6000);
        }
      }
      this.updateControls();
      this.refreshPanel();
    },

    async saveRecord(fmt = 'txt', { quiet = false } = {}) {
      if (!this.hostApi) return false;
      let data;
      try { data = await this.hostApi.log(); } catch (e) { if (!quiet) this.toast('⚠️ ' + ((e && e.message) || 'Could not load the meeting record.'), 'bad'); return false; }
      const csv = fmt === 'csv';
      if (!data.events || !data.events.length) { if (!quiet) this.toast('The record is empty so far 🙂'); return false; }
      const text = csv ? TW.recordlog.toCsv(data) : TW.recordlog.toText({ meeting: data.meeting, startedAt: data.startedAt, events: data.events, now: Date.now() });
      const ok = download(new Blob([text], { type: csv ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8' }), 'TalkWorld-record-' + this.meetingId + '-' + stamp() + (csv ? '.csv' : '.txt'));
      if (ok) this.toast('📒 Meeting record saved to your device', 'good');
      else if (!quiet) this.toast((await TW.copyText(text)) ? '📋 Downloads are blocked here - record copied instead' : 'Could not save the record here', 'warn');
      return ok;
    },

    buildRecord() {
      const rl = TW.recordlog;
      const stats = h('div', { class: 'rec-stats' });
      const convoEl = h('div');
      const peopleEl = h('div');
      const lastEl = h('div');
      const keepCb = h('input', { type: 'checkbox', onchange: () => this.hostCall(() => this.hostApi.settings({ keepLog: keepCb.checked }), keepCb.checked ? '📒 Meeting record on' : '📒 Meeting record off') });
      const polCb = h('input', { type: 'checkbox', onchange: () => this.hostCall(() => this.hostApi.settings({ recordPolicy: polCb.checked ? 'everyone' : 'host' }), polCb.checked ? '🔴 Guests may record' : '🔴 Only you can record') });
      const body = h('div', { class: 'body' },
        h('div', { class: 'note' }, '📒 Only you (the host) can see this. Everyone is told that a record is kept. Private message text is never saved - only who wrote to whom, when, and how long.'),
        h('label', { class: 'check' }, keepCb, h('span', null, '📒 Keep the meeting record')),
        h('label', { class: 'check' }, polCb, h('span', null, '🔴 Let guests record video on their own device')),
        stats,
        h('div', { class: 'row wrap', style: { margin: '8px 0' } },
          h('button', { type: 'button', class: 'btn small primary', onclick: () => this.saveRecord('txt') }, '⬇️ Save as text'),
          h('button', { type: 'button', class: 'btn small', onclick: () => this.saveRecord('csv') }, '⬇️ Save as spreadsheet'),
          h('button', { type: 'button', class: 'btn small', onclick: () => load() }, '🔄 Refresh')),
        h('div', { class: 'section-title' }, '🔒 Who chatted privately with whom'), convoEl,
        h('div', { class: 'section-title' }, '👥 People'), peopleEl,
        h('div', { class: 'section-title' }, '🕒 Latest'), lastEl);

      // words of the screen are their own text nodes so the Telugu/Hindi translator can match them;
      // names and chat words are marked .name so they are never translated
      const w = (text) => h('span', null, text);
      const nm = (text) => h('span', { class: 'name' }, text);
      const fill = (data) => {
        const s = rl.summarize(data.events, data.now);
        const clk = (t) => rl.clock(new Date(t));
        keepCb.checked = this.logOn();
        polCb.checked = this.meeting.recordPolicy === 'everyone';
        stats.replaceChildren(
          h('span', { class: 'chip' }, '👥 ' + s.people.length),
          h('span', { class: 'chip' }, '💬 ' + s.publicCount),
          h('span', { class: 'chip' }, '🔒 ' + s.privateCount));
        convoEl.replaceChildren(...(s.convos.length ? s.convos.map((c) => h('div', { class: 'rec-row' },
          h('div', { class: 'grow' }, h('div', { class: 'pname' }, nm(c.aName + ' ↔ ' + c.bName)),
            h('div', { class: 'sub' }, nm(c.aName + ' → ' + c.bName + ' ' + c.aToB + ' · ' + c.bName + ' → ' + c.aName + ' ' + c.bToA), ' · ' + clk(c.first) + '–' + clk(c.last))),
          h('span', { class: 'chip' }, String(c.total)))) : [h('div', { class: 'muted' }, 'No private messages yet')]));
        peopleEl.replaceChildren(...(s.people.length ? s.people.map((p) => h('div', { class: 'rec-row' },
          TW.avatar(p.name, p.id),
          h('div', { class: 'grow' }, h('div', { class: 'pname' }, p.role === 'host' ? '👑 ' : '', nm(p.name)),
            h('div', { class: 'sub' },
              p.joinedAt != null ? [w('joined'), ' ' + clk(p.joinedAt)] : '',
              p.leftAt != null ? [' · ', w('left'), ' ' + clk(p.leftAt) + ' (' + rl.duration(p.leftAt - p.joinedAt) + ')'] : p.joinedAt != null ? [' · ', w('here now')] : '',
              ' · 💬 ' + p.chats + ' · 🔒 ' + p.dmsSent + '/' + p.dmsGot)))) : [h('div', { class: 'muted' }, 'Nobody yet')]));
        const lineOf = (e) => {
          const time = clk(e.t) + '  ';
          if (e.k === 'note') return [time, '* ', w(e.text || '')];
          const who = nm(e.n || 'Someone');
          if (e.k === 'chat') return [time, who, ' ', w('wrote'), ': ', nm(String(e.text || '').slice(0, 80))];
          if (e.k === 'dm') return [time, who, ' ', w('wrote privately to'), ' ', nm(e.tn || 'someone')];
          if (e.k === 'move') return [time, who, ' ', w('moved to'), ' ', nm(e.text || 'a group')];
          return [time, who, ' ', w(e.k === 'join' ? 'joined' : e.k === 'leave' ? 'left' : e.k)];
        };
        const last = (data.events || []).slice(-12).reverse();
        lastEl.replaceChildren(...(last.length ? last.map((e) => h('div', { class: 'rec-line' }, ...lineOf(e))) : [h('div', { class: 'muted' }, 'Nothing yet')]));
      };
      const load = async () => {
        try { fill(await this.hostApi.log()); } catch (e) { stats.replaceChildren(h('div', { class: 'note bad' }, '⚠️ ' + ((e && e.message) || 'Could not load the record.'))); }
      };
      load();
      const t = this.timer(() => { if (this.panelName === 'record') load(); }, 6000, true);
      this.cleanups.push(() => { clearInterval(t); this.timers.delete(t); });
      return { body, refresh: () => { keepCb.checked = this.logOn(); polCb.checked = this.meeting.recordPolicy === 'everyone'; } };
    },

    /* ================= recording ================= */
    get recording() { return Boolean(this.rec); },

    toggleRecording() { return this.rec ? this.stopRecording() : this.startRecording(); },

    startRecording() {
      if (this.rec) return;
      if (!this.canRecordVideo()) { this.toast('🔴 The host has not allowed guests to record this meeting.', 'warn'); return; }
      if (!TW.canRecord()) { this.toast('This browser cannot record. Try Chrome or Edge.', 'bad'); return; }
      let ctx;
      let recorder;
      try {
        const Ctx = global.AudioContext || global.webkitAudioContext;
        ctx = new Ctx();
        const dest = ctx.createMediaStreamDestination();
        const canvas = h('canvas', { width: 1280, height: 720 });
        const g = canvas.getContext('2d');
        const out = canvas.captureStream(10);
        for (const t of dest.stream.getAudioTracks()) out.addTrack(t);
        const mime = MIME.find((m) => { try { return MediaRecorder.isTypeSupported(m); } catch { return false; } }) || '';
        recorder = new MediaRecorder(out, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 1200000, audioBitsPerSecond: 96000 });
        const rec = { ctx, dest, canvas, g, recorder, chunks: [], nodes: new Map(), started: Date.now(), mime: recorder.mimeType || mime || 'video/webm', timer: 0, audioTimer: 0 };
        recorder.ondataavailable = (e) => { if (e.data && e.data.size) rec.chunks.push(e.data); };
        recorder.onerror = () => { this.toast('Recording stopped because of an error', 'bad'); this.stopRecording(); };
        this.rec = rec;
        this.recSyncAudio();
        rec.audioTimer = setInterval(() => this.recSyncAudio(), 1500);
        rec.timer = setInterval(() => this.recDraw(), FPS_MS);
        this.recDraw();
        recorder.start(2000);
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      } catch (e) {
        console.warn('[TW] recording could not start', e);
        try { if (ctx) ctx.close(); } catch { /* ignore */ }
        this.rec = null;
        this.toast('Recording could not start on this device', 'bad');
        return;
      }
      if (!this._recCleanup) { this._recCleanup = true; this.cleanups.push(() => this.stopRecording(true)); }
      this.recPillUpdate();
      this.rec.tick = setInterval(() => {
        this.recPillUpdate();
        if (this.rec && Date.now() - this.rec.started > MAX_REC_MS) { this.toast('⏹ Recording reached 45 minutes and was saved', 'warn'); this.stopRecording(); }
      }, 1000);
      // tell everyone - recording in secret is not okay
      try {
        const text = '🔴 ' + this.self.name + ' started recording this meeting (saved on their own device).';
        const mid = TW.uid(10);
        this.seenMids = this.seenMids || new Set();
        this.seenMids.add(mid);
        this.transport.sendChat({ text, mid });
        this.addMsg({ sys: true, text, ts: Date.now() });
      } catch { /* chat may be unavailable */ }
      this.toast('🔴 Recording - the file is saved on your device when you stop', 'good');
      this.updateControls();
    },

    /** Mix every voice (mine + everyone else) into one audio track. Re-run often: people come and go. */
    recSyncAudio() {
      const rec = this.rec;
      if (!rec) return;
      const want = new Map();
      const add = (track) => { if (track && track.kind === 'audio' && track.readyState === 'live') want.set(track.id, track); };
      add(this.media.tracks.mic);
      for (const p of this.peerList()) {
        try { for (const t of p.stream.getAudioTracks()) add(t); } catch { /* ignore */ }
        try { for (const t of (p.screenStream ? p.screenStream.getAudioTracks() : [])) add(t); } catch { /* ignore */ }
      }
      for (const [id, node] of rec.nodes) {
        if (!want.has(id)) { try { node.disconnect(); } catch { /* ignore */ } rec.nodes.delete(id); }
      }
      for (const [id, track] of want) {
        if (rec.nodes.has(id)) continue;
        try {
          const src = rec.ctx.createMediaStreamSource(new MediaStream([track]));
          src.connect(rec.dest);
          rec.nodes.set(id, src);
        } catch (e) { console.warn('[TW] could not add audio to recording', e); }
      }
    },

    /** Draw the video tiles we can see into one picture (a simple grid). */
    recDraw() {
      const rec = this.rec;
      if (!rec) return;
      const { g, canvas } = rec;
      const W = canvas.width;
      const H = canvas.height;
      g.fillStyle = '#060a18';
      g.fillRect(0, 0, W, H);
      const tiles = [];
      const root = this.main || document;
      for (const el of root.querySelectorAll('.tile')) {
        const v = el.querySelector('video');
        const nameEl = el.querySelector('.name');
        const name = (nameEl && nameEl.lastElementChild ? nameEl.lastElementChild.textContent : '') || '';
        tiles.push({ v: v && v.readyState >= 2 && v.videoWidth > 0 ? v : null, name: String(name).replace(/\s+/g, ' ').trim(), screen: el.classList.contains('screen') });
      }
      // a shared screen is the star of the show
      const screens = tiles.filter((t) => t.screen && t.v);
      const list = screens.length ? screens.slice(0, 1) : tiles.slice(0, 16);
      if (!list.length) {
        g.fillStyle = '#9fb0d0';
        g.font = '32px sans-serif';
        g.textAlign = 'center';
        g.fillText('TalkWorld AI', W / 2, H / 2);
        return;
      }
      const n = list.length;
      const cols = Math.ceil(Math.sqrt(n * (W / H)));
      const rows = Math.ceil(n / cols);
      const cw = W / cols;
      const ch = H / rows;
      list.forEach((t, i) => {
        const x = (i % cols) * cw;
        const y = Math.floor(i / cols) * ch;
        if (t.v) {
          // keep the picture's shape (no stretching): fit inside the cell
          const s = Math.min(cw / t.v.videoWidth, ch / t.v.videoHeight);
          const dw = t.v.videoWidth * s;
          const dh = t.v.videoHeight * s;
          try { g.drawImage(t.v, x + (cw - dw) / 2, y + (ch - dh) / 2, dw, dh); } catch { /* frame not ready */ }
        } else {
          g.fillStyle = '#16203d';
          g.fillRect(x + 2, y + 2, cw - 4, ch - 4);
          g.fillStyle = '#9fb0d0';
          g.font = Math.round(Math.min(cw, ch) / 6) + 'px sans-serif';
          g.textAlign = 'center';
          g.fillText('📷', x + cw / 2, y + ch / 2);
        }
        if (t.name) {
          g.font = '20px sans-serif';
          g.textAlign = 'left';
          const label = t.name.slice(0, 28);
          const w = g.measureText(label).width + 16;
          g.fillStyle = 'rgba(0,0,0,.55)';
          g.fillRect(x + 8, y + ch - 36, w, 28);
          g.fillStyle = '#fff';
          g.fillText(label, x + 16, y + ch - 15);
        }
      });
    },

    recPillUpdate() {
      if (!this.recPill) {
        this.recPill = h('span', { class: 'pill rec hidden', role: 'status', 'aria-label': 'Recording' });
        if (this.clockEl && this.clockEl.after) this.clockEl.after(this.recPill);
      }
      if (!this.rec) { this.recPill.classList.add('hidden'); return; }
      this.recPill.classList.remove('hidden');
      this.recPill.textContent = '🔴 REC ' + TW.fmtClock(Date.now() - this.rec.started);
    },

    /** Stop and save. `quiet` is used when leaving the meeting. */
    stopRecording(quiet = false) {
      const rec = this.rec;
      if (!rec) return Promise.resolve(false);
      this.rec = null;
      clearInterval(rec.timer);
      clearInterval(rec.audioTimer);
      clearInterval(rec.tick);
      if (this.recPill) this.recPill.classList.add('hidden');
      return new Promise((resolve) => {
        const finish = () => {
          try { for (const n of rec.nodes.values()) n.disconnect(); } catch { /* ignore */ }
          try { rec.ctx.close(); } catch { /* ignore */ }
          const blob = new Blob(rec.chunks, { type: rec.mime.split(';')[0] || 'video/webm' });
          if (!blob.size) { if (!quiet) this.toast('Nothing was recorded', 'warn'); resolve(false); return; }
          const ext = /mp4/.test(rec.mime) ? 'mp4' : 'webm';
          const ok = download(blob, 'TalkWorld-' + this.meetingId + '-' + stamp() + '.' + ext);
          if (!quiet) this.toast(ok ? '💾 Recording saved to your device (' + Math.max(1, Math.round(blob.size / 1048576)) + ' MB)' : 'Downloads are blocked in this window. Open the page in a normal tab to record.', ok ? 'good' : 'bad', 6000);
          this.lastRecording = { size: blob.size, ext, saved: ok };
          resolve(ok);
        };
        try {
          rec.recorder.onstop = finish;
          if (rec.recorder.state !== 'inactive') rec.recorder.stop(); else finish();
        } catch { finish(); }
        if (!quiet) this.updateControls();
      });
    },
  };

  for (const k of Object.getOwnPropertyNames(X)) Object.defineProperty(Room.prototype, k, Object.getOwnPropertyDescriptor(X, k));
})(window);
