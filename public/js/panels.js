/* TalkWorld AI - side panels: chat, people, groups, invite, settings, help. */
(function (global) {
  'use strict';
  const TW = global.TW;
  const { h } = TW;
  const Room = TW.Room;
  const DATA_MODES = Room.DATA_MODES;

  const P = {
    /* ================= panel frame ================= */
    openPanel(name, opts = {}) {
      if (this.exited) return;
      if (this.panelName === name && !opts.to && !opts.emoji && !opts.voice) { this.closePanel(); return; }
      this.closePanel(true);
      const builders = { chat: this.buildChat, people: this.buildPeople, groups: this.buildGroups, invite: this.buildInvite, settings: this.buildSettings, help: this.buildHelp, record: this.buildRecord };
      const titles = { chat: '💬 Chat', people: '👥 People', groups: '🧩 Groups', invite: '🔗 Invite people', settings: '⚙️ Settings', help: '🙋 Help me understand', record: '📒 Meeting record' };
      const api = builders[name].call(this, opts);
      const close = h('button', { type: 'button', class: 'iconbtn', 'aria-label': 'Close panel', onclick: () => this.closePanel() }, '✕');
      this.panel = h('aside', { class: 'panel', role: 'complementary', 'aria-label': titles[name] },
        h('header', null, h('div', { class: 'grow' }, titles[name]), close), api.body, api.footer || null);
      this.panelName = name;
      this.panelApi = api;
      this.main.append(this.panel);
      if (name === 'chat') { this.chat.unread = 0; this.scrollChat(); }
      if (api.focus) setTimeout(() => api.focus(), 50);
      this.updateControls();
    },

    closePanel() {
      if (this.panel) this.panel.remove();
      this.panel = null;
      this.panelName = '';
      this.panelApi = null;
      this.chatList = null;
      this.chatBody = null;
      this.updateControls();
    },

    refreshPanel() {
      if (this.panelApi && this.panelApi.refresh) {
        try { this.panelApi.refresh(); } catch (e) { console.error('[TW] panel refresh failed', e); }
      }
    },

    /* ================= more menu ================= */
    openMore() {
      const items = [];
      if (TW.env.display) items.push({ label: this.my.screen ? '🛑 Stop sharing screen' : '🖥️ Share screen', onClick: () => this.toggleScreen() });
      items.push({ label: this.my.hand ? '👇 Lower hand' : '✋ Raise hand', onClick: () => this.toggleHand() });
      items.push({ label: '🙋 Help me understand', onClick: () => this.openPanel('help') });
      items.push('hr');
      if (this.openEffects) items.push({ label: '✨ Effects and stickers', onClick: () => this.openEffects() });
      if (this.openLook) items.push({ label: '🎨 My look', onClick: () => this.openLook() });
      if (this.filesOn && this.filesOn() && TW.voice.canRecord()) items.push({ label: '🎙️ Voice message', onClick: () => this.openPanel('chat', { voice: true }) });
      if (this.trAvailable && this.trAvailable() && TW.env.tts) items.push({ label: '🗣️ Hear others in my language', onClick: () => this.voiceTranslate() });
      items.push('hr');
      items.push({ label: '🔗 Invite people', onClick: () => this.openPanel('invite') });
      items.push({ label: '🧩 Groups' + (this.groupInfo ? ' (' + this.groupInfo.name + ')' : ''), onClick: () => this.openPanel('groups') });
      if (this.hostApi) items.push({ label: '📒 Meeting record', onClick: () => this.openPanel('record') });
      items.push('hr');
      items.push({ label: this.my.audioOnly ? '📹 Turn video back on (leave audio-only)' : '📴 Audio only (save data)', onClick: () => this.applyDataMode(this.my.audioOnly ? 'auto' : 'audio') });
      if (TW.env.speech) items.push({ label: this.my.captions ? '📝 Captions: on' : '📝 Live captions (beta)', onClick: () => this.setCaptions(!this.my.captions) });
      if (this.trAvailable && this.trAvailable()) items.push({ label: this.trActive() ? '🌐 Translation: on' : '🌐 Translate for me (beta)', onClick: () => this.toggleTranslate() });
      if (this.aiAvailable && this.aiAvailable()) items.push({ label: '📋 AI summary', onClick: () => this.aiSummary() });
      if (this.my.cam && (TW.env.mobile || TW.env.touch)) items.push({ label: '🔄 Flip camera', onClick: () => this.flipCamera() });
      items.push('hr');
      items.push({ label: '💾 Save chat to a file', onClick: () => this.saveChat() });
      items.push({ label: '📋 Copy chat', onClick: () => this.copyChat() });
      if (TW.canRecord && TW.canRecord() && (this.canRecordVideo() || this.recording)) items.push({ label: this.recording ? '⏹ Stop recording' : '🔴 Record meeting (saved on your device)', onClick: () => this.toggleRecording() });
      items.push('hr');
      items.push({ label: '⚙️ Settings', onClick: () => this.openPanel('settings') });
      if (TW.env.fullscreen) items.push({ label: '⛶ Full screen', onClick: () => this.toggleFullscreen() });
      TW.menu(this.b.more, items);
    },

    /* ================= chat ================= */
    onChat(m) {
      if (m.mid) {
        this.seenMids = this.seenMids || new Set();
        if (this.seenMids.has(m.mid)) return;
        this.seenMids.add(m.mid);
        if (this.seenMids.size > 500) this.seenMids.delete(this.seenMids.values().next().value);
      }
      const msg = { from: m.from, name: m.name, text: m.text || '', ts: m.ts, dm: m.dm };
      if (m.file && TW.voice) msg.file = TW.voice.clean(m.file) || undefined;
      if (!msg.text && !msg.file) return;
      this.addMsg(msg);
      if (msg.text && this.trAutoChat) this.trAutoChat(msg);
    },

    addMsg(msg) {
      // public words only, for the AI summary (assist.js): never system lines or private messages
      if (!msg.sys && !msg.dm && msg.text && this.aiNote) this.aiNote(msg.self ? this.self.name : msg.name, msg.text, !msg.self);
      this.chat.msgs.push(msg);
      if (this.chat.msgs.length > 300) this.chat.msgs.shift();
      if (this.chatList) {
        this.chatList.append(this.msgEl(msg));
        this.scrollChat();
      } else if (!msg.sys && !msg.self) {
        this.chat.unread += 1;
        this.toast('💬 ' + msg.name + (msg.dm ? ' (private)' : '') + ': ' + (msg.file ? TW.voice.describe(msg.file) : String(msg.text)).slice(0, 70));
        this.updateControls();
      }
    },

    scrollChat() {
      if (this.chatBody) this.chatBody.scrollTop = this.chatBody.scrollHeight;
    },

    msgEl(m) {
      if (m.sys) return h('div', { class: 'msg sys' }, m.text);
      const el = h('div', { class: 'msg' + (m.self ? ' me' : '') + (m.dm ? ' dm' : '') },
        h('div', { class: 'who' }, h('span', null, m.self ? (TW.t ? TW.t('You') : 'You') : m.name), m.dm ? h('span', null, m.self ? '🔒 to ' + (m.toName || 'one person') : '🔒 private') : null, h('span', null, TW.fmtTime(m.ts))),
        m.file && this.fileEl ? this.fileEl(m.file) : h('div', null, TW.linkify(m.text)));
      if (m.text && this.trMsgExtras) this.trMsgExtras(el, m);
      if (m.text && this.aiMsgExtras) this.aiMsgExtras(el, m);
      return el;
    },

    buildChat(opts) {
      const list = h('div', { class: 'msgs', 'aria-live': 'polite' });
      this.chatList = list;
      for (const m of this.chat.msgs.slice(-150)) list.append(this.msgEl(m));
      const body = h('div', { class: 'body' }, list);
      this.chatBody = body;
      const to = h('select', { class: 'input', 'aria-label': 'Send to', style: { minHeight: '38px', padding: '4px 10px', marginBottom: '8px' } });
      const fillTo = () => {
        const cur = to.value || this.chat.to || '';
        to.replaceChildren(h('option', { value: '' }, '👥 Everyone'));
        for (const p of this.peerList()) to.append(h('option', { value: p.id }, '🔒 ' + p.name + ' (private)'));
        to.value = [...to.options].some((o) => o.value === cur) ? cur : '';
        this.chat.to = to.value;
      };
      if (opts.to) this.chat.to = opts.to;
      fillTo();
      to.addEventListener('change', () => { this.chat.to = to.value; });
      const input = h('textarea', { class: 'input', rows: 1, maxlength: 1000, placeholder: 'Type a message… 😊', 'aria-label': 'Message' });
      const send = () => {
        const raw = input.value.trim();
        if (!raw) return;
        const now = Date.now();
        this.chatTimes = (this.chatTimes || []).filter((t) => now - t < 5000);
        if (this.chatTimes.length >= 6) { this.toast('Slow down a little 🙂', 'warn'); return; }
        this.chatTimes.push(now);
        const text = TW.emojify(raw).slice(0, 1000);
        const target = to.value || '';
        const mid = TW.uid(10);
        this.seenMids = this.seenMids || new Set();
        this.seenMids.add(mid);
        this.transport.sendChat({ text, mid, to: target || undefined });
        // the meeting record gets the public words; for a private message only who it went to and how long it was
        this.reportLog(target ? { type: 'dm', to: target, len: text.length } : { type: 'chat', text });
        this.addMsg({ self: true, name: 'You', text, ts: now, dm: Boolean(target), toName: target ? this.nameOf(target) : '' });
        input.value = '';
        input.style.height = '';
        input.focus();
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
      input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(120, input.scrollHeight) + 'px'; });
      let picker = null;
      const insert = (e) => {
        const s = input.selectionStart == null ? input.value.length : input.selectionStart;
        input.setRangeText(e, s, input.selectionEnd == null ? s : input.selectionEnd, 'end');
        input.focus();
      };
      const emojiBtn = h('button', { type: 'button', class: 'iconbtn', 'aria-label': 'Emoji', title: 'Emoji', onclick: () => togglePicker() }, '😊');
      const sendBtn = h('button', { type: 'button', class: 'btn primary small', onclick: send, 'aria-label': 'Send message' }, '➤');
      const tools = this.chatTools ? this.chatTools(to, () => chatform) : { attach: null, mic: null };
      const chatform = h('div', { class: 'chatform' }, emojiBtn, tools.attach, input, tools.mic, sendBtn);
      const footer = h('footer', null, to,
        this.logOn() ? h('div', { class: 'rec-hint' }, '📒 The host keeps a record of who writes to whom. Private message text is never saved.') : null,
        chatform);
      const togglePicker = (force) => {
        if (picker) { picker.remove(); picker = null; if (!force) return; }
        if (force === false) return;
        picker = TW.emojiPicker({ onPick: insert });
        footer.append(picker);
      };
      if (opts.emoji) setTimeout(() => togglePicker(true), 0);
      if (opts.voice && tools.mic) setTimeout(() => tools.mic.click(), 60);
      return { body, footer, focus: () => input.focus({ preventScroll: true }), refresh: fillTo };
    },

    /* ================= people ================= */
    buildPeople() {
      const pendingEl = h('div');
      const hostBox = h('div');
      const listEl = h('div');
      const elsewhereEl = h('div');
      const body = h('div', { class: 'body' });
      let lockCb;
      let waitCb;

      if (this.hostApi) {
        lockCb = h('input', { type: 'checkbox', onchange: () => this.hostCall(() => this.hostApi.settings({ locked: lockCb.checked }), lockCb.checked ? '🔒 Meeting locked' : '🔓 Meeting unlocked') });
        waitCb = h('input', { type: 'checkbox', onchange: () => this.hostCall(() => this.hostApi.settings({ waitingRoom: waitCb.checked }), waitCb.checked ? '🚪 Waiting room on' : '🚪 Waiting room off') });
        hostBox.append(
          h('div', { class: 'section-title' }, '👑 Host controls'),
          h('label', { class: 'check' }, lockCb, h('span', null, '🔒 Lock meeting (no new people)')),
          h('label', { class: 'check' }, waitCb, h('span', null, '🚪 Waiting room (I admit people)')),
          h('div', { class: 'row wrap' },
            h('button', { type: 'button', class: 'btn small', onclick: () => this.hostCall(() => this.hostApi.mute({ all: true }), '🔇 Muted everyone') }, '🔇 Mute all'),
            h('button', { type: 'button', class: 'btn small', onclick: () => this.openPanel('groups') }, '🧩 Groups'),
            h('button', { type: 'button', class: 'btn small', onclick: () => this.openPanel('record') }, '📒 Meeting record')),
        );
      }
      body.append(pendingEl, hostBox, h('div', { class: 'section-title', id: 'here-title' }, 'In this room'), listEl, elsewhereEl);

      const personRow = (id, name, { self, role, st, peer }) => {
        const acts = h('div', { class: 'acts' });
        if (!self) acts.append(h('button', { type: 'button', class: 'iconbtn', title: 'Message ' + name, 'aria-label': 'Message ' + name, onclick: () => this.openPanel('chat', { to: id }) }, '💬'));
        if (this.hostApi && !self) {
          acts.append(
            h('button', { type: 'button', class: 'iconbtn', title: 'Mute ' + name, 'aria-label': 'Mute ' + name, onclick: () => this.hostMute(id) }, '🔇'),
            h('button', { type: 'button', class: 'iconbtn', title: 'Remove ' + name, 'aria-label': 'Remove ' + name, onclick: () => this.hostRemove(id) }, '🚫'),
          );
        }
        const sub = [st.mic ? '🎤' : '🔇', st.cam ? '📹' : '📷', st.screen ? '🖥️' : '', st.hand ? '✋' : '', st.audioOnly ? '📴' : '', st.lang ? '🌐 ' + TW.langName(st.lang).split(' ')[0] : '', peer && peer.quality === 'poor' ? '📶⚠️' : ''].filter(Boolean).join(' ');
        return h('div', { class: 'person' }, TW.avatar(name, id),
          h('div', { class: 'grow' }, h('div', { class: 'pname' }, (role === 'host' ? '👑 ' : '') + name + (self ? ' (You)' : '')), h('div', { class: 'sub' }, sub)), acts);
      };

      const refresh = () => {
        if (this.hostApi && this.hostState) {
          lockCb.checked = Boolean(this.hostState.meeting.locked);
          waitCb.checked = Boolean(this.hostState.meeting.waitingRoom);
          const pend = this.hostState.pending;
          pendingEl.replaceChildren(...(pend.length ? [h('div', { class: 'section-title' }, '🚪 Waiting to join (' + pend.length + ')'), ...pend.map((p) => h('div', { class: 'person' }, TW.avatar(p.name, p.requestId),
            h('div', { class: 'grow' }, h('div', { class: 'pname' }, p.name), h('div', { class: 'sub' }, '🌐 ' + TW.langName(p.lang).split(' ')[0])),
            h('div', { class: 'acts' },
              h('button', { type: 'button', class: 'btn small primary', onclick: () => this.hostCall(() => this.hostApi.admit({ requestId: p.requestId, allow: true }), '✅ Admitted ' + p.name) }, '✅ Admit'),
              h('button', { type: 'button', class: 'btn small', onclick: () => this.hostCall(() => this.hostApi.admit({ requestId: p.requestId, allow: false })) }, '❌')))) ] : []));
        }
        const peers = this.peerList();
        const rows = [personRow(this.self.id, this.self.name, { self: true, role: this.self.role, st: { mic: this.my.mic, cam: this.my.cam, screen: this.my.screen, hand: this.my.hand, audioOnly: this.my.audioOnly, lang: this.self.lang } })];
        for (const p of peers) rows.push(personRow(p.id, p.name, { self: false, role: p.role, st: p.state, peer: p }));
        listEl.replaceChildren(...rows);
        body.querySelector('#here-title').textContent = 'In this room (' + rows.length + ')';
        if (this.hostApi && this.hostState) {
          const here = new Set([this.self.id, ...peers.map((p) => p.id)]);
          const away = this.hostState.participants.filter((p) => !here.has(p.identity));
          elsewhereEl.replaceChildren(...(away.length ? [h('div', { class: 'section-title' }, '🧩 In other rooms (' + away.length + ')'),
            ...away.map((p) => h('div', { class: 'person' }, TW.avatar(p.name, p.identity), h('div', { class: 'grow' }, h('div', { class: 'pname' }, p.name), h('div', { class: 'sub' }, p.where ? 'In ' + this.groupName(p.where) : 'Main room'))))] : []));
        }
      };
      refresh();
      if (this.hostApi) this.pollHost();
      return { body, refresh };
    },

    groupName(gid) {
      const g = this.hostState && this.hostState.groups.find((x) => x.id === gid);
      return g ? g.name : gid;
    },

    /* ================= groups ================= */
    buildGroups() {
      const body = h('div', { class: 'body' });
      if (!this.hostApi) {
        const view = h('div');
        body.append(view);
        const refresh = () => {
          const g = this.groupInfo;
          view.replaceChildren(g
            ? h('div', null, h('p', null, '👥 You are in ', h('b', null, g.name), '.'), h('button', { type: 'button', class: 'btn block', onclick: () => this.moveTo(null).catch((e) => this.toast('⚠️ ' + e.message, 'bad')) }, '🏠 Back to the main room'))
            : h('div', { class: 'note' }, '🧩 The host can split everyone into small groups. You will be moved automatically when it starts.'));
        };
        refresh();
        return { body, refresh };
      }

      const count = h('input', { class: 'input', type: 'number', min: 1, max: 10, value: '2', 'aria-label': 'Number of groups', style: { width: '90px' } });
      const mins = h('select', { class: 'input', 'aria-label': 'Time limit' }, [['', 'No timer'], ['5', '5 min'], ['10', '10 min'], ['15', '15 min'], ['30', '30 min']].map(([v, l]) => h('option', { value: v }, '⏱️ ' + l)));
      const statusEl = h('div', { class: 'note' });
      const listEl = h('div');
      const bcast = h('input', { class: 'input', placeholder: '📣 Message to all groups…', maxlength: 300, 'aria-label': 'Broadcast message' });
      const create = (assign) => this.hostCall(() => this.hostApi.groups({ count: Number(count.value) || 2, assign }), '🧩 Groups created');
      const openBtn = h('button', { type: 'button', class: 'btn primary block', onclick: () => this.hostCall(() => this.hostApi.breakoutOpen({ minutes: Number(mins.value) || undefined }), '🚀 Groups started') }, '🚀 Start group rooms');
      const recallBtn = h('button', { type: 'button', class: 'btn block', onclick: () => this.hostCall(() => this.hostApi.breakoutRecall(), '🔁 Bringing everyone back') }, '🔁 Bring everyone back');
      body.append(
        h('div', { class: 'note' }, '🧩 Split people into small group rooms. Each group has its own video and chat. You can visit any group.'),
        h('div', { class: 'section-title' }, '1. Make groups'),
        h('div', { class: 'row wrap' }, count, h('button', { type: 'button', class: 'btn small primary', onclick: () => create('auto') }, '🎲 Auto-split people'), h('button', { type: 'button', class: 'btn small', onclick: () => create('none') }, '📝 Empty groups')),
        h('div', { class: 'section-title' }, '2. Check who is where'), statusEl, listEl,
        h('div', { class: 'section-title' }, '3. Start'), mins, h('div', { style: { height: '8px' } }), openBtn, h('div', { style: { height: '8px' } }), recallBtn,
        h('div', { class: 'section-title' }, '📣 Announce'),
        h('div', { class: 'row' }, bcast, h('button', { type: 'button', class: 'btn small primary', onclick: async () => { const t = bcast.value.trim(); if (!t) return; const r = await this.hostCall(() => this.hostApi.broadcast({ text: t }), '📣 Sent'); if (r) bcast.value = ''; } }, 'Send')),
      );
      const refresh = () => {
        const st = this.hostState;
        if (!st) { statusEl.textContent = 'Loading…'; return; }
        statusEl.textContent = st.groups.length ? (st.breakoutOpen ? '🟢 Group rooms are running.' : '⚪ Groups are ready. Press Start when you are ready.') : 'No groups yet. Make some above.';
        openBtn.disabled = !st.groups.length || st.breakoutOpen;
        recallBtn.disabled = !st.breakoutOpen;
        const byId = new Map(st.participants.map((p) => [p.identity, p]));
        const rows = [];
        if (this.groupId) rows.push(h('button', { type: 'button', class: 'btn block small', onclick: () => this.moveTo(null).catch((e) => this.toast('⚠️ ' + e.message, 'bad')) }, '🏠 Go to the main room'));
        for (const g of st.groups) {
          const members = g.members.map((id) => byId.get(id)).filter(Boolean);
          const visit = h('button', { type: 'button', class: 'btn small', disabled: this.groupId === g.id, onclick: () => this.moveTo({ id: g.id, name: g.name }).catch((e) => this.toast('⚠️ ' + e.message, 'bad')) }, this.groupId === g.id ? '📍 You are here' : '👀 Visit');
          rows.push(h('div', { class: 'card', style: { padding: '10px', marginBottom: '8px', borderRadius: '16px' } },
            h('div', { class: 'row' }, h('b', { class: 'grow' }, '👥 ' + g.name + ' (' + members.length + ')'), visit),
            ...members.map((p) => this.groupMemberRow(p, st))));
        }
        const unassigned = st.participants.filter((p) => p.role !== 'host' && !p.group);
        if (st.groups.length && unassigned.length) {
          rows.push(h('div', { class: 'card', style: { padding: '10px', borderRadius: '16px' } }, h('b', null, '⏳ Not in a group (' + unassigned.length + ')'), ...unassigned.map((p) => this.groupMemberRow(p, st))));
        }
        listEl.replaceChildren(...rows);
      };
      refresh();
      this.pollHost();
      return { body, refresh };
    },

    groupMemberRow(p, st) {
      const sel = h('select', { class: 'input', 'aria-label': 'Move ' + p.name, style: { minHeight: '34px', padding: '2px 8px', width: 'auto' }, onchange: () => this.hostCall(() => this.hostApi.assign({ identity: p.identity, group: sel.value || null })) },
        h('option', { value: '' }, '— none —'), ...st.groups.map((g) => h('option', { value: g.id }, g.name)));
      sel.value = p.group || '';
      return h('div', { class: 'person' }, h('div', { class: 'grow pname' }, p.name), sel);
    },

    /* ================= invite ================= */
    inviteText() {
      const m = this.meeting;
      return (this.self.name === m.hostName || this.isHost ? m.hostName : this.self.name) + ' invites you to “' + m.title + '” on TalkWorld AI 🌍\nJoin: ' + this.link + '\nMeeting code: ' + m.id + (m.hasPassword ? '\n🔒 Password needed — ask the host.' : '');
    },

    buildInvite() {
      const m = this.meeting;
      const text = this.inviteText();
      const linkInput = h('input', { class: 'input', readOnly: true, value: this.link, 'aria-label': 'Meeting link', onfocus: (e) => e.target.select() });
      const copy = async (what, label) => { const ok = await TW.copyText(what); this.toast(ok ? '📋 ' + label + ' copied' : 'Could not copy. Select the text and copy it manually.', ok ? 'good' : 'warn'); if (!ok) linkInput.select(); };
      const open = (url) => { if (!TW.openExternal(url)) copy(this.link, 'Link'); };
      const qr = TW.qrDataUrl(this.link);
      const q = encodeURIComponent;
      const buttons = [
        h('button', { type: 'button', class: 'btn', onclick: () => open('https://wa.me/?text=' + q(text)) }, '💬 WhatsApp'),
        h('button', { type: 'button', class: 'btn', onclick: () => open('https://t.me/share/url?url=' + q(this.link) + '&text=' + q('Join my TalkWorld AI meeting: ' + m.title)) }, '✈️ Telegram'),
        h('button', { type: 'button', class: 'btn', onclick: () => open('mailto:?subject=' + q('Join: ' + m.title) + '&body=' + q(text)) }, '✉️ Email'),
        h('button', { type: 'button', class: 'btn', onclick: () => copy(text, 'Invite message') }, '📋 Copy invite'),
        h('button', { type: 'button', class: 'btn', onclick: () => { const ok = TW.download('talkworld-' + m.id + '.ics', TW.makeIcs({ title: m.title, link: this.link, start: m.scheduledFor || Date.now() }), 'text/calendar'); this.toast(ok ? '📅 Calendar file saved' : 'Could not save the file.', ok ? 'good' : 'warn'); } }, '📅 Add to calendar'),
      ];
      if (TW.env.share) buttons.unshift(h('button', { type: 'button', class: 'btn primary', onclick: () => navigator.share({ title: m.title, text, url: this.link }).catch(() => {}) }, '📤 Share…'));
      const body = h('div', { class: 'body' },
        h('div', { class: 'field' }, h('span', null, '🔗 Meeting link'), h('div', { class: 'row' }, linkInput, h('button', { type: 'button', class: 'btn primary small', onclick: () => copy(this.link, 'Link') }, '📋 Copy'))),
        h('div', { class: 'row wrap' }, h('span', { class: 'chip' }, '🔑 Code: ' + m.id), m.hasPassword ? h('span', { class: 'chip' }, '🔒 Password') : null, m.waitingRoom ? h('span', { class: 'chip' }, '🚪 Waiting room') : null),
        qr ? h('div', { class: 'qr' }, h('img', { src: qr, alt: 'QR code for the meeting link', width: 168, height: 168 })) : null,
        qr ? h('div', { class: 'muted', style: { textAlign: 'center', fontSize: '13px' } }, '📱 Scan with a phone camera') : null,
        h('div', { class: 'section-title' }, 'Share'), h('div', { class: 'share-grid' }, buttons),
        TW.share ? h('details', { class: 'more' }, h('summary', null, '📲 Send to a phone number'), TW.share.phoneBox(text)) : null,
        this.j.mode === 'local' ? h('div', { class: 'note warn', style: { marginTop: '12px' } }, '⚠️ Demo mode: this link only works in this same browser (other tabs). To invite people on other devices, run the TalkWorld server and share its https:// link.') : null,
        m.hasPassword ? h('div', { class: 'note', style: { marginTop: '12px' } }, '🔒 The password is not included in the message. Send it separately.') : null,
        this.isHost && TW.account ? TW.account.inviteSection(m) : null,
      );
      return { body };
    },

    /* ================= settings ================= */
    buildSettings() {
      const body = h('div', { class: 'body' });
      const sel = (id, label) => h('label', { class: 'field' }, h('span', null, label), h('select', { class: 'input', id }));
      const micSel = sel('set-mic', '🎤 Microphone');
      const camSel = sel('set-cam', '📹 Camera');
      const spkSel = sel('set-spk', '🔈 Speaker');
      const fill = async () => {
        const d = await this.media.devices();
        const put = (wrap, list, cur, kind) => {
          const s = wrap.querySelector('select');
          s.replaceChildren(h('option', { value: '' }, 'Default'), ...list.map((x, i) => h('option', { value: x.id }, x.label || kind + ' ' + (i + 1))));
          s.value = list.some((x) => x.id === cur) ? cur : '';
        };
        put(micSel, d.mic, this.media.deviceIds.mic, 'Microphone');
        put(camSel, d.cam, this.media.deviceIds.cam, 'Camera');
        put(spkSel, d.speaker, this.media.deviceIds.speaker, 'Speaker');
        spkSel.classList.toggle('hidden', !d.speaker.length || !('setSinkId' in HTMLMediaElement.prototype));
      };
      micSel.addEventListener('change', async (e) => { this.media.setDevice('mic', e.target.value); if (this.my.mic) { this.media.stop('mic'); await this.setMic(true); } });
      camSel.addEventListener('change', async (e) => { this.media.setDevice('cam', e.target.value); if (this.my.cam) { this.media.stop('cam'); await this.setCam(true); } });
      spkSel.addEventListener('change', (e) => { this.media.setDevice('speaker', e.target.value); for (const a of this.audios.values()) this.media.applySink(a); });
      fill();

      const dataSel = h('select', { class: 'input', 'aria-label': 'Data usage', onchange: (e) => this.applyDataMode(e.target.value) },
        Object.entries(DATA_MODES).map(([k, v]) => h('option', { value: k, selected: this.my.data === k }, v.label)));
      const dataNote = h('div', { class: 'muted', style: { fontSize: '13px' } }, DATA_MODES[this.my.data].mb);
      dataSel.addEventListener('change', () => { dataNote.textContent = DATA_MODES[dataSel.value].mb; });

      const cb = (label, checked, onchange) => { const i = h('input', { type: 'checkbox', checked, onchange: () => onchange(i.checked) }); return h('label', { class: 'check' }, i, h('span', null, label)); };
      const lang = h('select', { class: 'input', 'aria-label': 'My language', onchange: (e) => { this.self.lang = e.target.value; TW.store.set('lang', this.self.lang); this.transport.setState('lang', this.self.lang); if (this.recog) { this.stopCaptions(); this.startCaptions(); } } },
        TW.LANGS.map(([c, n]) => h('option', { value: c, selected: c === this.self.lang }, n)));
      const layout = h('select', { class: 'input', 'aria-label': 'Layout', onchange: (e) => { this.layoutPref = e.target.value; TW.store.set('layout', this.layoutPref); this.scheduleRender(); } },
        [['auto', '✨ Auto'], ['grid', '▦ Grid'], ['speaker', '🔍 Speaker view']].map(([v, l]) => h('option', { value: v, selected: this.layoutPref === v }, l)));

      const modeName = this.j.mode === 'livekit' ? (this.cfgProvider === 'cloud' ? 'LiveKit Cloud' : 'LiveKit') : this.j.mode === 'local' ? 'Demo (this browser only)' : 'Direct peer-to-peer';
      body.append(
        micSel, camSel, spkSel,
        h('div', { class: 'section-title' }, '📶 Data'), dataSel, dataNote,
        h('div', { class: 'section-title' }, '🎛️ Audio & video'),
        cb('🔊 Noise suppression & echo cancel', this.media.audioOpts.noiseSuppression, async (v) => { this.media.audioOpts = { echoCancellation: v, noiseSuppression: v, autoGainControl: v }; if (this.my.mic) { this.media.stop('mic'); await this.setMic(true); } }),
        cb('🪞 Mirror my video', this.my.mirror, (v) => { this.my.mirror = v; TW.store.set('mirror', v); this.scheduleRender(); }),
        h('label', { class: 'field' }, h('span', null, '▦ Layout'), layout),
        h('div', { class: 'section-title' }, '🌐 Language'),
        h('label', { class: 'field' }, h('span', null, 'I speak'), lang),
        TW.i18n ? h('label', { class: 'field' }, h('span', null, 'Interface language'), TW.i18n.picker()) : null,
        TW.env.speech ? cb('📝 Live captions of my voice (beta)', this.my.captions, (v) => this.setCaptions(v)) : null,
        TW.env.speech ? h('div', { class: 'note' }, '📝 Captions use your browser’s speech service, which may send your voice to its provider (for example Google in Chrome). Others see the text.') : null,
        ...(this.trSettings ? this.trSettings() : []),
        h('div', { class: 'section-title' }, 'ℹ️ About this meeting'),
        h('div', { class: 'kv' }, h('span', { class: 'muted' }, 'Media'), h('span', null, modeName), h('span', { class: 'muted' }, 'Code'), h('span', null, this.meeting.id), h('span', { class: 'muted' }, 'People here'), h('span', null, String(this.peerList().length + 1))),
        h('div', { style: { height: '10px' } }),
        h('button', { type: 'button', class: 'btn small block', onclick: async () => { const ok = await TW.copyText(this.diagnostics()); this.toast(ok ? '📋 Diagnostics copied' : 'Could not copy.', ok ? 'good' : 'warn'); } }, '🩺 Copy diagnostics (for support)'),
      );
      return { body };
    },

    diagnostics() {
      return JSON.stringify({
        app: 'TalkWorld AI', mode: this.j.mode, transport: this.transport && this.transport.kind, meeting: this.meetingId, group: this.groupId,
        peers: this.peerList().map((p) => ({ conn: p.conn, quality: p.quality, cam: p.state.cam, mic: p.state.mic })),
        my: this.my, env: TW.env, errors: TW.errors.slice(-8), ua: navigator.userAgent,
      }, null, 2);
    },

    /* ================= help me understand ================= */
    sendHelp(text, emoji) {
      const t = '🙋 ' + text;
      const mid = TW.uid(10);
      this.seenMids = this.seenMids || new Set();
      this.seenMids.add(mid);
      this.transport.sendChat({ text: t, mid });
      this.reportLog({ type: 'chat', text: t });
      this.addMsg({ self: true, name: 'You', text: t, ts: Date.now() });
      this.sendReaction(emoji);
      this.toast('📣 Sent to everyone', 'good');
    },

    buildHelp() {
      const lang = TW.langName(this.self.lang).split(' ')[0];
      const choices = [
        ['🔁', 'Please repeat that'], ['🐢', 'Please speak a little slower'], ['💡', 'Please explain in simple words'],
        ['🌐', 'I need help in ' + lang + ' — can someone translate?'], ['🔊', 'I cannot hear you well'], ['🖥️', 'I cannot see the shared screen'], ['❓', 'I have a question'],
      ];
      const body = h('div', { class: 'body' },
        h('div', { class: 'note' }, '🙋 Tap one to quietly tell everyone what you need. These signals are sent as a chat message and an emoji.'),
        h('div', { class: 'section-title' }, 'I need…'),
        h('div', { class: 'helpchips' }, choices.map(([e, t]) => h('button', { type: 'button', class: 'btn', onclick: () => this.sendHelp(t, e) }, e + ' ' + t))),
        ...(this.aiHelpSection ? this.aiHelpSection() : []),
        h('div', { class: 'section-title' }, '⌨️ Keyboard shortcuts'),
        h('div', { class: 'kv' }, ...[['M', 'Mic on/off'], ['V', 'Camera on/off'], ['S', 'Share screen'], ['H', 'Raise hand'], ['E', 'Reactions'], ['C', 'Chat'], ['P', 'People'], ['I', 'Invite'], ['F', 'Full screen'], ['Esc', 'Close panel']]
          .flatMap(([k, v]) => [h('span', { class: 'kbd' }, k), h('span', null, v)])),
      );
      return { body };
    },
  };

  Object.assign(Room.prototype, P);
})(window);
