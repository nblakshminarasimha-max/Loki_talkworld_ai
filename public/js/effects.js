/* TalkWorld AI - effects, sounds and stickers to show how you feel.
 * Everything is drawn and played on each device; only a short id travels to the others. */
(function (global) {
  'use strict';
  const TW = global.TW;
  const { h } = TW;

  const EFFECTS = [
    ['confetti', '🎊', 'Confetti'], ['hearts', '💖', 'Hearts'], ['fireworks', '🎆', 'Fireworks'], ['balloons', '🎈', 'Balloons'],
    ['snow', '❄️', 'Snow'], ['stars', '🌟', 'Stars'], ['clap', '👏', 'Applause'], ['laugh', '😂', 'Laughter'],
    ['fire', '🔥', 'On fire'], ['drum', '🥁', 'Drum roll'],
  ];
  // stickers are words: each person reads them in their own app language
  const STICKERS = [
    ['hi', '👋', 'Hello'], ['thanks', '🙏', 'Thank you'], ['great', '👍', 'Great job'], ['love', '❤️', 'Love it'],
    ['party', '🥳', 'Congratulations'], ['question', '🙋', 'I have a question'], ['wait', '⏳', 'One moment please'],
    ['mute', '🔇', 'You are on mute'], ['slow', '🐢', 'Please speak slowly'], ['bye', '🫡', 'Goodbye'],
  ];
  const byId = (list, id) => list.find((e) => e[0] === id) || null;

  const pref = (key) => TW.store.get(key, true) !== false;
  const stillness = () => Boolean(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);

  /* ---------------------------------------------------------------- sounds (made here, no files) */
  let ac = null;
  function withAudio(playIt) {
    const C = global.AudioContext || global.webkitAudioContext;
    if (!C) return;
    try {
      if (!ac) ac = new C();
      const asked = Date.now();
      const run = () => {
        if (ac.state !== 'running' || Date.now() - asked > 1000) return; // too late would be a surprise
        const out = ac.createGain();
        out.gain.value = 0.22;
        out.connect(ac.destination);
        playIt(ac, out, ac.currentTime + 0.02);
        setTimeout(() => out.disconnect(), 3500);
      };
      if (ac.state === 'running') run(); else ac.resume().then(run).catch(() => {});
    } catch { /* sound is a bonus */ }
  }

  function tone(a, out, at, freq, dur, type = 'sine', gain = 0.6, slideTo = 0) {
    const o = a.createOscillator();
    const g = a.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, at);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, at + dur);
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(gain, at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(g).connect(out);
    o.start(at);
    o.stop(at + dur + 0.05);
  }

  function noise(a, out, at, dur, freq, gain = 0.6, type = 'bandpass') {
    const len = Math.max(1, Math.floor(a.sampleRate * dur));
    const buf = a.createBuffer(1, len, a.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = a.createBufferSource();
    const f = a.createBiquadFilter();
    const g = a.createGain();
    f.type = type;
    f.frequency.value = freq;
    g.gain.value = gain;
    src.buffer = buf;
    src.connect(f).connect(g).connect(out);
    src.start(at);
  }

  const SOUNDS = {
    confetti: (a, o, t) => [523, 659, 784, 1047].forEach((f, i) => tone(a, o, t + i * 0.09, f, 0.25, 'triangle')),
    hearts: (a, o, t) => [659, 880, 1109].forEach((f, i) => tone(a, o, t + i * 0.16, f, 0.6, 'sine', 0.45)),
    fireworks: (a, o, t) => [0, 0.45, 0.95, 1.5].forEach((d) => { tone(a, o, t + d, 300, 0.22, 'sine', 0.3, 1200); noise(a, o, t + d + 0.22, 0.45, 900, 0.8, 'lowpass'); }),
    balloons: (a, o, t) => [0, 0.2, 0.4, 0.6].forEach((d, i) => tone(a, o, t + d, 240 + i * 60, 0.22, 'sine', 0.5, 520 + i * 80)),
    snow: (a, o, t) => [1319, 1175, 1047, 880, 1047].forEach((f, i) => tone(a, o, t + i * 0.22, f, 0.5, 'sine', 0.3)),
    stars: (a, o, t) => [1047, 1319, 1568, 2093, 2637].forEach((f, i) => tone(a, o, t + i * 0.07, f, 0.3, 'sine', 0.3)),
    clap: (a, o, t) => { for (let i = 0; i < 28; i++) noise(a, o, t + i * 0.065 + Math.random() * 0.03, 0.04, 1200 + Math.random() * 900, 1.1); },
    laugh: (a, o, t) => [0, 0.14, 0.28, 0.42, 0.56].forEach((d, i) => tone(a, o, t + d, 520 - i * 35, 0.11, 'square', 0.2, 380 - i * 25)),
    fire: (a, o, t) => { noise(a, o, t, 1.2, 500, 0.9, 'lowpass'); tone(a, o, t, 120, 1.0, 'sawtooth', 0.15, 60); },
    drum: (a, o, t) => { for (let i = 0; i < 22; i++) noise(a, o, t + i * 0.05, 0.05, 220, 0.5 + i * 0.03, 'lowpass'); noise(a, o, t + 1.15, 0.8, 5000, 0.9, 'highpass'); },
  };

  /* ---------------------------------------------------------------- pictures */
  let canvas = null;
  let parts = [];
  let raf = 0;
  let last = 0;
  const rnd = (min, max) => min + Math.random() * (max - min);
  const COLORS = ['#f43f5e', '#f59e0b', '#22c55e', '#22d3ee', '#7c6cff', '#e879f9', '#fde047'];
  const pick = (list) => list[Math.floor(Math.random() * list.length)];

  function makeParts(id, w, hgt) {
    const out = [];
    const add = (n, f) => { for (let i = 0; i < n; i++) out.push({ x: rnd(0, w), y: 0, vx: 0, vy: 0, g: 0, age: 0, delay: 0, life: 3, size: 24, rot: 0, vr: 0, sway: 0, ...f(i) }); };
    const rising = (glyphs, n, speed) => add(n, () => ({ glyph: pick(glyphs), y: hgt + 30, vy: -rnd(speed * 0.7, speed * 1.2), size: rnd(24, 44), delay: rnd(0, 0.9), life: 3.2, sway: rnd(10, 40) }));
    if (id === 'confetti' || id === 'drum') {
      add(140, () => ({ color: pick(COLORS), y: rnd(-hgt * 0.4, -10), vx: rnd(-60, 60), vy: rnd(120, 300), g: 60, size: rnd(6, 11), rot: rnd(0, 6.3), vr: rnd(-8, 8), life: 3.4, delay: id === 'drum' ? 1.15 : 0 }));
      if (id === 'drum') out.push({ glyph: '🥁', x: w / 2, y: hgt / 2, vx: 0, vy: 0, g: 0, age: 0, delay: 0, life: 1.4, size: 96, rot: 0, vr: 0, sway: 6 });
    } else if (id === 'hearts') rising(['💖', '💕', '❤️', '💜'], 30, hgt * 0.42);
    else if (id === 'balloons') rising(['🎈'], 16, hgt * 0.36);
    else if (id === 'clap') rising(['👏'], 26, hgt * 0.45);
    else if (id === 'laugh') rising(['😂', '🤣', '😄'], 26, hgt * 0.45);
    else if (id === 'fire') rising(['🔥'], 34, hgt * 0.55);
    else if (id === 'snow') add(110, () => ({ color: '#ffffff', round: true, y: rnd(-hgt * 0.5, 0), vy: rnd(60, 150), size: rnd(3, 8), life: 3.8, sway: rnd(8, 30) }));
    else if (id === 'stars') add(34, () => ({ glyph: pick(['⭐', '🌟', '✨']), y: rnd(20, hgt - 60), size: rnd(18, 42), delay: rnd(0, 1.6), life: 1.2 }));
    else if (id === 'fireworks') {
      for (let b = 0; b < 5; b++) {
        const cx = rnd(w * 0.15, w * 0.85);
        const cy = rnd(hgt * 0.15, hgt * 0.55);
        const color = pick(COLORS);
        add(44, (i) => { const a = (i / 44) * Math.PI * 2; const s = rnd(90, 220); return { color, round: true, x: cx, y: cy, vx: Math.cos(a) * s, vy: Math.sin(a) * s, g: 130, size: rnd(3, 6), delay: b * 0.4, life: 1.3 }; });
      }
    }
    return out;
  }

  function frame(now) {
    const ctx = canvas.getContext('2d');
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
    last = now;
    const dpr = canvas.width / canvas.clientWidth || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    parts = parts.filter((p) => p.age < p.life);
    for (const p of parts) {
      if (p.delay > 0) { p.delay -= dt; continue; }
      p.age += dt;
      p.vy += p.g * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      const x = p.x + Math.sin(p.age * 3 + p.size) * p.sway;
      ctx.globalAlpha = Math.max(0, Math.min(1, (p.life - p.age) / 0.6, p.age / 0.15));
      if (p.glyph) {
        ctx.font = p.size + 'px system-ui, "Apple Color Emoji", "Noto Color Emoji", sans-serif';
        ctx.fillText(p.glyph, x, p.y);
      } else if (p.round) {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(x, p.y, p.size / 2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.save();
        ctx.translate(x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
        ctx.restore();
      }
    }
    if (parts.length) raf = global.requestAnimationFrame(frame);
    else stop();
  }

  function stop() {
    if (raf) global.cancelAnimationFrame(raf);
    raf = 0;
    parts = [];
    if (canvas) canvas.remove();
    canvas = null;
  }

  let shownAt = 0;
  /** Show one effect on this screen. Ignores effects that arrive on top of each other. */
  function play(id) {
    const fx = byId(EFFECTS, id);
    if (!fx || Date.now() - shownAt < 1200 || !pref('fx.show')) return false;
    shownAt = Date.now();
    if (pref('fx.sound') && SOUNDS[id]) withAudio(SOUNDS[id]);
    if (stillness()) { // no moving particles for people who asked for less motion
      const el = h('div', { class: 'fx-still', 'aria-hidden': 'true' }, fx[1]);
      document.body.append(el);
      setTimeout(() => el.remove(), 1600);
      return true;
    }
    if (!canvas) {
      canvas = h('canvas', { class: 'fx-canvas', 'aria-hidden': 'true' });
      document.body.append(canvas);
      const dpr = Math.min(2, global.devicePixelRatio || 1);
      canvas.width = canvas.clientWidth * dpr;
      canvas.height = canvas.clientHeight * dpr;
    }
    parts.push(...makeParts(id, canvas.clientWidth, canvas.clientHeight));
    if (!raf) { last = global.performance.now(); raf = global.requestAnimationFrame(frame); }
    return true;
  }

  TW.fx = { EFFECTS, STICKERS, play, stop, effect: (id) => byId(EFFECTS, id), sticker: (id) => byId(STICKERS, id) };

  /* ---------------------------------------------------------------- in the meeting */
  const Room = TW.Room;
  if (!Room) return;
  const X = {
    openEffects() {
      let modal = null;
      const tile = (e, onPick) => h('button', { type: 'button', class: 'fx-btn', onclick: () => { modal.close(); onPick(e[0]); } }, h('span', { class: 'fx-ico', 'aria-hidden': 'true' }, e[1]), h('span', null, e[2]));
      const toggle = (key, label) => {
        const box = h('input', { type: 'checkbox', checked: pref(key), onchange: () => TW.store.set(key, box.checked) });
        return h('label', { class: 'check' }, box, h('span', null, label));
      };
      const body = h('div', null,
        h('div', { class: 'section-title' }, 'Effects for everyone'),
        h('div', { class: 'fx-grid' }, EFFECTS.map((e) => tile(e, (id) => this.sendEffect(id)))),
        h('div', { class: 'section-title' }, 'Stickers'),
        h('div', { class: 'fx-grid' }, STICKERS.map((e) => tile(e, (id) => this.sendSticker(id)))),
        toggle('fx.show', 'Show effects on my screen'),
        toggle('fx.sound', 'Effect sounds'),
      );
      modal = TW.modal({ title: '✨ Express yourself', body, actions: [{ label: 'Close', kind: 'ghost' }] });
    },

    expressAllowed() {
      const now = Date.now();
      if (now - (this.expressedAt || 0) < 2000) { this.toast('Slow down a little 🙂', 'warn'); return false; }
      this.expressedAt = now;
      return true;
    },

    sendEffect(id) {
      const e = byId(EFFECTS, id);
      if (!e || !this.expressAllowed()) return;
      this.transport.sendReaction(e[1], { fx: id });
      this.floatEmoji(this.self.id, e[1]);
      play(id);
    },

    sendSticker(id) {
      const e = byId(STICKERS, id);
      if (!e || !this.expressAllowed()) return;
      this.transport.sendReaction(e[1], { st: id });
      this.showSticker(this.self.id, id);
    },

    showSticker(personId, id) {
      const e = byId(STICKERS, id);
      if (!e || !pref('fx.show')) return;
      const tile = this.tiles.get('cam:' + personId);
      const layer = tile ? tile.react : this.globalReact;
      for (const old of layer.querySelectorAll('.sticker')) old.remove();
      const el = h('div', { class: 'sticker', role: 'status' }, h('span', { class: 'fx-ico', 'aria-hidden': 'true' }, e[1]), h('b', null, e[2]));
      layer.append(el);
      setTimeout(() => el.remove(), 4000);
    },
  };
  for (const k of Object.getOwnPropertyNames(X)) Object.defineProperty(Room.prototype, k, Object.getOwnPropertyDescriptor(X, k));
})(window);
