/* TalkWorld AI - AI help: "explain this simply" and "summarize this meeting".
 *
 * Words are sent only when the person asks, after one agreement pop-up that names the service. The summary reads the
 * final captions and public chat that this device has seen (private messages never). Nothing is saved.
 */
(function (global) {
  'use strict';
  const TW = global.TW;
  const { h } = TW;
  const Room = TW.Room;

  const KEEP = 500; // lines remembered on this device, in memory only
  const MAX_SEND = 8000; // what the server accepts

  /** The newest whole lines that fit: { text, cut } */
  function transcriptText(lines, max = MAX_SEND) {
    let size = -1; // no newline before the first line
    let from = lines.length;
    while (from > 0 && size + lines[from - 1].length + 1 <= max) size += lines[--from].length + 1;
    return { text: lines.slice(from).join('\n'), cut: from > 0 };
  }
  TW.aiTranscriptText = transcriptText;

  if (!Room) return; // (unit tests load only the part above)

  const ERRORS = {
    quota: 'Today’s free AI limit is used up. It resets later',
    rate_limited: 'Too many AI requests. Please wait a few minutes',
    disabled: 'AI help is switched off on this server',
    bad_session: 'Your session expired. Please join again',
    removed: 'Your session expired. Please join again',
    network: 'No internet connection. Please try again',
  };
  const errorText = (e) => ERRORS[e && e.code] || 'The AI is not answering right now. Please try again';

  const X = {
    aiInit() {
      if (this.ai) return this.ai;
      const cfg = this.cfgAssist || {};
      this.ai = {
        server: Boolean(cfg.enabled) && typeof this.backend.assist === 'function' && this.j.mode !== 'local',
        ok: TW.store.get('ai.ok', false) === true,
        lines: [],
        lastOther: '',
        busy: false,
      };
      return this.ai;
    },

    aiAvailable() { return this.aiInit().server; },

    /** remembers one thing said or typed, for "explain what was just said" and the summary */
    aiNote(name, text, fromOther) {
      const a = this.aiInit();
      const clean = String(text || '').replace(/\s+/g, ' ').trim();
      if (!clean) return;
      a.lines.push((String(name || 'Guest').slice(0, 40) + ': ' + clean).slice(0, 400));
      if (a.lines.length > KEEP) a.lines.shift();
      if (fromOther) a.lastOther = clean.slice(0, 1000);
    },

    /* ================= the agreement pop-up ================= */
    aiConsent() {
      const a = this.aiInit();
      if (a.ok) return Promise.resolve(true);
      return new Promise((resolve) => {
        let answered = false;
        const answer = (v) => { if (answered) return; answered = true; resolve(v); };
        TW.modal({
          title: '🤖 Use AI help?',
          body: h('div', { class: 'tr-consent' },
            h('p', null, 'The words you choose (one message, or this meeting’s captions and public chat for a summary) are sent through this TalkWorld server to Cloudflare Workers AI. Private messages are never sent.'),
            h('p', { class: 'muted' }, 'AI can be wrong. For important things, ask the person.')),
          actions: [
            { label: 'Not now', kind: 'ghost', onClick: () => answer(false) },
            { label: 'OK, use AI', kind: 'primary', onClick: () => { a.ok = true; TW.store.set('ai.ok', true); answer(true); } },
          ],
          onClose: () => setTimeout(() => answer(false), 0), // runs after a button's own handler, so OK wins
        });
      });
    },

    /** a window that says what it is doing, then shows the answer */
    aiWindow(title, waiting) {
      const body = h('div', { class: 'ai-answer', 'aria-live': 'polite' }, h('p', { class: 'muted' }, waiting));
      TW.modal({ title, body, actions: [{ label: 'Close', kind: 'ghost' }] });
      return { show: (...nodes) => body.replaceChildren(...nodes.filter(Boolean)) };
    },

    aiFooter(plain, lang) {
      return h('div', { class: 'msg-acts' },
        TW.env.tts && this.speak ? h('button', { type: 'button', class: 'linkbtn', onclick: () => this.speak(plain, lang) }, '🔊 ' + TW.t('Listen')) : null,
        h('button', {
          type: 'button', class: 'linkbtn', onclick: async () => {
            const ok = await TW.copyText(plain);
            this.toast(ok ? '📋 Copied' : 'Could not copy.', ok ? 'good' : 'warn');
          },
        }, '📋 ' + TW.t('Copy')));
    },

    /* ================= explain ================= */
    async aiExplain(text) {
      const a = this.aiInit();
      if (!a.server || a.busy || !(await this.aiConsent())) return;
      a.busy = true;
      const win = this.aiWindow('🤔 Simple explanation', 'Thinking…');
      try {
        const r = await this.backend.assist(this.meetingId, this.j.session, { task: 'explain', text, to: this.self.lang });
        const words = r.words || [];
        const plain = [r.explanation, ...words.map((w) => w.word + ': ' + w.meaning)].join('\n');
        win.show(
          h('blockquote', { class: 'ai-quote', 'data-notr': '1' }, text.length > 200 ? text.slice(0, 200) + '…' : text),
          h('p', { 'data-notr': '1' }, r.explanation),
          words.length ? h('ul', { 'data-notr': '1' }, words.map((w) => h('li', null, h('b', null, w.word), ' — ' + w.meaning))) : null,
          this.aiFooter(plain, r.lang));
      } catch (e) {
        win.show(h('p', { class: 'note warn' }, errorText(e)));
      }
      a.busy = false;
    },

    aiExplainLast() {
      const a = this.aiInit();
      if (!a.lastOther) { this.toast('🤔 Nothing to explain yet. Ask others to turn on captions (📝), or tap Explain on a chat message', 'warn', 6000); return; }
      this.aiExplain(a.lastOther);
    },

    /* ================= summary ================= */
    async aiSummary() {
      const a = this.aiInit();
      if (!a.server) return;
      const { text, cut } = transcriptText(a.lines);
      if (!text) { this.toast('📋 Nothing to summarize yet. Turn on captions (📝) or use the chat first', 'warn', 5000); return; }
      if (a.busy || !(await this.aiConsent())) return;
      a.busy = true;
      const win = this.aiWindow('📋 Meeting summary', 'Reading the meeting…');
      try {
        const r = await this.backend.assist(this.meetingId, this.j.session, { task: 'summary', text, to: this.self.lang });
        const sections = [['Topics', r.topics || []], ['Decisions', r.decisions || []], ['Next steps', r.next || []]].filter(([, list]) => list.length);
        const plain = sections.map(([title, list]) => TW.t(title) + ':\n' + list.map((x) => '- ' + x).join('\n')).join('\n\n');
        win.show(
          ...sections.flatMap(([title, list]) => [h('div', { class: 'section-title' }, title), h('ul', { 'data-notr': '1' }, list.map((x) => h('li', null, x)))]),
          h('p', { class: 'muted' }, cut ? 'Made from the newest captions and chat on this device.' : 'Made from the captions and chat on this device.'),
          this.aiFooter(plain, r.lang),
          this.isHost && this.meeting.history && TW.account ? TW.account.saveSummaryButton(this.meetingId, plain) : null);
      } catch (e) {
        win.show(h('p', { class: 'note warn' }, errorText(e)));
      }
      a.busy = false;
    },

    /* ================= chat ================= */
    aiMsgExtras(el, m) {
      if (m.sys || m.self || !this.aiAvailable()) return;
      el.append(h('div', { class: 'msg-acts' }, h('button', { type: 'button', class: 'linkbtn', onclick: () => this.aiExplain(m.text) }, '🤔 ' + TW.t('Explain'))));
    },

    /** the AI buttons in the "Help me understand" panel */
    aiHelpSection() {
      if (!this.aiAvailable()) return [];
      return [
        h('div', { class: 'section-title' }, '🤖 AI help'),
        h('div', { class: 'helpchips' },
          h('button', { type: 'button', class: 'btn', onclick: () => this.aiExplainLast() }, '🤔 Explain what was just said'),
          h('button', { type: 'button', class: 'btn', onclick: () => this.aiSummary() }, '📋 Summarize this meeting')),
      ];
    },
  };

  for (const k of Object.getOwnPropertyNames(X)) Object.defineProperty(Room.prototype, k, Object.getOwnPropertyDescriptor(X, k));
})(window);
