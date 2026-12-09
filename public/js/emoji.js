/* TalkWorld AI - emojis: quick reactions, picker, and text shortcuts. */
(function (global) {
  'use strict';
  const TW = global.TW;
  const { h } = TW;

  const cats = [
    { id: 'smile', icon: '😀', name: 'Smileys', list: '😀 😃 😄 😁 😆 😅 😂 🤣 🥲 ☺️ 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😗 😋 😛 😜 🤪 😎 🤩 🥳 😏 😒 😞 😔 😟 😕 🙁 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤯 😳 🥵 🥶 😱 😨 😰 😓 🤗 🤔 🤭 🤫 😶 😐 😑 😬 🙄 😯 😲 🥱 😴 🤤 😷 🤒 🤕 🤢 🤮 🥴 😵 🤠 🥸 🤓 🧐' },
    { id: 'hands', icon: '👍', name: 'Gestures', list: '👍 👎 👌 🤌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 🖖 👋 🤝 👏 🙌 👐 🤲 🙏 ✍️ 💪 🦾 🫶 🫡 🫰 🤏 🙋 🙋‍♀️ 🙋‍♂️ 🤷 🤷‍♀️ 🤷‍♂️ 🤦 🤦‍♀️ 🤦‍♂️ 💁 🙆 🙅 🙇' },
    { id: 'heart', icon: '❤️', name: 'Hearts', list: '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💯 ✨ ⭐ 🌟 💫 ⚡ 🔥 💥 🎯 ✅ ❌ ❓ ❗ ➕ ➖ 💡 📌 📣 🔔 🔕 ⏰ ⏳' },
    { id: 'party', icon: '🎉', name: 'Celebrate', list: '🎉 🎊 🎈 🎁 🎂 🍰 🥂 🍾 🏆 🥇 🥈 🥉 🏅 🎖️ 🎵 🎶 🎤 🎧 🎸 🥁 🎬 🎮 ⚽ 🏏 🏀 🏸 🎲 🧩 🚀 ✈️ 🌍 🌏 🌎 🗺️' },
    { id: 'food', icon: '🍕', name: 'Food', list: '☕ 🍵 🧋 🥤 🍺 🍷 🍕 🍔 🍟 🌮 🌯 🍜 🍛 🍚 🍲 🥗 🍎 🍌 🍇 🍉 🥭 🍍 🥥 🍫 🍪 🍩 🍦 🥐 🍞 🧁' },
    { id: 'nature', icon: '🌿', name: 'Nature', list: '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🦉 🦋 🐝 🐢 🐍 🐘 🐬 🐳 🌸 🌹 🌻 🌼 🌿 🍀 🌴 🌞 🌙 ⭐ 🌈 ☁️ 🌧️ ⛈️ ❄️' },
  ].map((c) => ({ ...c, list: c.list.split(' ').filter(Boolean) }));

  TW.REACTIONS = ['👍', '❤️', '😂', '😮', '👏', '🎉', '🙏', '🔥'];
  TW.EMOJI = { cats };

  /* a few text shortcuts people type out of habit */
  const SHORT = [
    [/(^|\s)<3(?=\s|$)/g, '$1❤️'],
    [/(^|\s):\)(?=\s|$)/g, '$1🙂'],
    [/(^|\s):-\)(?=\s|$)/g, '$1🙂'],
    [/(^|\s):D(?=\s|$)/g, '$1😄'],
    [/(^|\s):\((?=\s|$)/g, '$1🙁'],
    [/(^|\s);\)(?=\s|$)/g, '$1😉'],
    [/(^|\s):P(?=\s|$)/gi, '$1😛'],
    [/(^|\s):o(?=\s|$)/gi, '$1😮'],
    [/(^|\s):'\((?=\s|$)/g, '$1😢'],
    [/:thumbsup:/g, '👍'], [/:clap:/g, '👏'], [/:fire:/g, '🔥'], [/:tada:/g, '🎉'],
    [/:pray:/g, '🙏'], [/:heart:/g, '❤️'], [/:smile:/g, '😄'], [/:joy:/g, '😂'], [/:wave:/g, '👋'],
  ];
  TW.emojify = (text) => SHORT.reduce((t, [re, rep]) => t.replace(re, rep), String(text));

  function recent() {
    const r = TW.store.get('emoji.recent', []);
    return Array.isArray(r) ? r.filter((x) => typeof x === 'string').slice(0, 16) : [];
  }
  function remember(e) {
    const r = [e, ...recent().filter((x) => x !== e)].slice(0, 16);
    TW.store.set('emoji.recent', r);
  }

  /** Emoji picker panel. onPick(emoji) is called for every tap. */
  TW.emojiPicker = ({ onPick, compact = false }) => {
    const grid = h('div', { class: 'emoji-grid', role: 'listbox', 'aria-label': 'Emojis' });
    const tabs = h('div', { class: 'emoji-tabs', role: 'tablist' });
    let active = recent().length ? 'recent' : 'smile';

    const pick = (e) => {
      remember(e);
      onPick(e);
    };
    function render() {
      TW.clear(grid);
      const list = active === 'recent' ? recent() : (cats.find((c) => c.id === active) || cats[0]).list;
      if (!list.length) grid.append(h('div', { class: 'muted pad' }, 'Emojis you use will show here.'));
      for (const e of list) {
        grid.append(h('button', { type: 'button', class: 'emoji-btn', role: 'option', 'aria-label': 'Emoji ' + e, onclick: () => pick(e) }, e));
      }
      for (const b of tabs.children) b.classList.toggle('on', b.dataset.id === active);
    }
    const tabDefs = [{ id: 'recent', icon: '🕘', name: 'Recent' }, ...cats];
    for (const c of tabDefs) {
      tabs.append(h('button', {
        type: 'button', class: 'emoji-tab', role: 'tab', title: c.name, 'aria-label': c.name, dataset: { id: c.id },
        onclick: () => { active = c.id; render(); },
      }, c.icon));
    }
    render();
    return h('div', { class: 'emoji-picker' + (compact ? ' compact' : '') }, tabs, grid);
  };
})(window);
