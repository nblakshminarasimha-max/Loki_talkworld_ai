/* TalkWorld AI - colour themes for the app, and looks and frames for your video.
 * A look is only a colour style and a frame is only decoration: neither hides anything. */
(function (global) {
  'use strict';
  const TW = global.TW;
  const { h } = TW;

  const THEMES = [['aurora', 'Aurora', '#7c6cff', '#22d3ee'], ['sunset', 'Sunset', '#f97352', '#fbbf24'], ['ocean', 'Ocean', '#2f7df6', '#2dd4bf'],
    ['forest', 'Forest', '#16a34a', '#a3e635'], ['neon', 'Neon', '#d946ef', '#22d3ee'], ['candy', 'Candy', '#ec4899', '#a78bfa']];
  const LOOKS = [['', 'Normal'], ['warm', 'Warm'], ['cool', 'Cool'], ['bw', 'Black and white'], ['vintage', 'Vintage'], ['vivid', 'Vivid'], ['dreamy', 'Dreamy']];
  const FRAMES = [['', 'No frame', ''], ['party', 'Party', '🎉🎊'], ['hearts', 'Hearts', '💖💕'], ['stars', 'Stars', '⭐✨'], ['flowers', 'Flowers', '🌸🌼'], ['royal', 'Royal', '👑💎'], ['shades', 'Cool', '😎🔥']];
  const known = (list, id) => list.some((x) => x[0] === id);

  const theme = () => { const t = TW.store.get('theme', 'aurora'); return known(THEMES, t) ? t : 'aurora'; };
  function setTheme(id) {
    if (!known(THEMES, id)) return;
    TW.store.set('theme', id);
    document.documentElement.dataset.theme = id;
  }
  document.documentElement.dataset.theme = theme();

  /** A row of round colour buttons. */
  function themePicker() {
    const row = h('div', { class: 'themes', role: 'group', 'aria-label': 'Colour theme' });
    const paint = () => { for (const b of row.children) b.setAttribute('aria-pressed', String(b.dataset.id === theme())); };
    for (const [id, name, a, b] of THEMES) {
      row.append(h('button', { type: 'button', class: 'swatch', dataset: { id }, title: name, 'aria-label': name, style: { background: `linear-gradient(135deg, ${a}, ${b})` }, onclick: () => { setTheme(id); paint(); } }));
    }
    paint();
    return row;
  }

  TW.looks = { THEMES, LOOKS, FRAMES, theme, setTheme, themePicker };

  /* ---------------------------------------------------------------- in the meeting */
  const Room = TW.Room;
  if (!Room) return;
  const X = {
    setLook(key, id) {
      const list = key === 'look' ? LOOKS : FRAMES;
      const value = known(list, id) ? id : '';
      this.my[key] = value;
      TW.store.set(key, value);
      this.transport.setState(key, value);
      this.scheduleRender();
    },

    applyStoredLook() {
      for (const key of ['look', 'frame']) {
        const saved = TW.store.get(key, '');
        if (saved) this.setLook(key, saved);
      }
    },

    openLook() {
      const group = (title, key, list) => {
        const row = h('div', { class: 'chips' });
        const paint = () => { for (const b of row.children) b.setAttribute('aria-pressed', String(b.dataset.id === (this.my[key] || ''))); };
        for (const [id, name, marks] of list) {
          row.append(h('button', { type: 'button', class: 'pick', dataset: { id }, onclick: () => { this.setLook(key, id); paint(); } }, marks ? h('span', { 'aria-hidden': 'true' }, marks + ' ') : null, h('span', null, name)));
        }
        paint();
        return [h('div', { class: 'section-title' }, title), row];
      };
      const body = h('div', null,
        ...group('Video colours', 'look', LOOKS),
        ...group('Frame', 'frame', FRAMES),
        h('div', { class: 'section-title' }, 'Colour theme'), themePicker(),
        h('div', { class: 'note', style: { marginTop: '10px' } }, 'Everyone in this meeting sees your colours and frame. Recordings show the plain video.'));
      TW.modal({ title: '🎨 My look', body, actions: [{ label: 'Done', kind: 'primary' }] });
    },

    /** Put a person's colours and frame on their video tile. Only ids from the lists above are used. */
    decorateTile(t, state) {
      const look = state && known(LOOKS, state.look) ? state.look : '';
      const frame = state && known(FRAMES, state.frame) ? state.frame : '';
      if ((t.look || '') !== look) {
        if (t.look) t.el.classList.remove('look-' + t.look);
        if (look) t.el.classList.add('look-' + look);
        t.look = look;
      }
      if ((t.frame || '') !== frame) {
        if (t.frameEl) t.frameEl.remove();
        t.frameEl = null;
        if (frame) {
          const marks = Array.from(FRAMES.find((f) => f[0] === frame)[2]);
          t.frameEl = h('div', { class: 'vframe f-' + frame, 'aria-hidden': 'true' }, h('span', null, marks[0]), h('span', null, marks[1] || marks[0]));
          t.el.append(t.frameEl);
        }
        t.frame = frame;
      }
    },
  };
  for (const k of Object.getOwnPropertyNames(X)) Object.defineProperty(Room.prototype, k, Object.getOwnPropertyDescriptor(X, k));

  const start = Room.prototype.start;
  Room.prototype.start = async function startWithLook(...args) {
    const ok = await start.apply(this, args);
    if (ok) this.applyStoredLook();
    return ok;
  };
})(window);
