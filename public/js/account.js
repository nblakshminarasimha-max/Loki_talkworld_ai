/* TalkWorld AI - accounts (optional): sign in, meeting history, tracked invitations, account settings, admin.
 * Guests never need one. The sign-in is remembered in this browser; the server checks it on every request. */
(function (global) {
  'use strict';
  const TW = global.TW;
  const { h } = TW;

  const saved = () => TW.store.get('account', null) || {};
  const field = (label, input) => h('label', { class: 'field' }, h('span', null, label), input);
  const chip = (label, n) => h('span', { class: 'chip' }, h('span', null, label), h('b', { 'data-notr': '1' }, ' ' + n));
  const when = (ts) => new Date(ts).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  const copied = async (text) => {
    const ok = await TW.copyText(text);
    TW.toast(ok ? '📋 Copied' : 'Could not copy.', ok ? 'good' : 'warn');
  };

  const A = {
    enabled: false,
    backend: null,
    user: null,
    paintBar: null,
    onChange: null,

    token: () => saved().token || '',
    headers() {
      const t = A.enabled ? A.token() : '';
      return t ? { 'x-account-token': t } : {};
    },
    request(method, path, body) {
      return A.backend.request(method, path, { body, headers: A.headers(), timeout: 20000 });
    },

    keep(token, user) {
      const same = JSON.stringify(user) === JSON.stringify(A.user);
      TW.store.set('account', { token, user });
      A.user = user;
      if (!same) A.changed();
    },
    forget() {
      TW.store.del('account');
      A.user = null;
      A.changed();
    },
    changed() {
      if (A.paintBar) A.paintBar();
      if (A.onChange) A.onChange(A.user);
    },

    /** an old or switched-off sign-in: forget it and say so */
    expired(e) {
      if (!e || e.code !== 'signed_out') return false;
      A.forget();
      TW.toast('👤 Signed out. Please sign in again.', 'warn', 5000);
      return true;
    },

    init(backend, cfg) {
      A.backend = backend;
      A.enabled = Boolean(cfg && cfg.accounts && cfg.accounts.enabled) && typeof backend.request === 'function';
      A.user = A.enabled ? saved().user || null : null;
      if (A.enabled && A.token()) A.check();
    },

    check() {
      return A.request('GET', '/api/account/me').then((r) => A.keep(A.token(), r.user), (e) => { A.expired(e); });
    },

    /* ================= the button on the first screen ================= */
    bar() {
      if (!A.enabled) return null;
      const box = h('div', { class: 'accountbar' });
      A.paintBar = () => box.replaceChildren(...(A.user
        ? [h('button', { type: 'button', class: 'btn small', 'data-notr': '1', onclick: (e) => A.menu(e.currentTarget) }, '👤 ' + A.user.name + ' ▾')]
        : [h('button', { type: 'button', class: 'btn small', onclick: () => A.signIn() }, '👤 Sign in'),
          h('span', { class: 'muted hint' }, 'Optional: keeps your meeting history')]));
      A.paintBar();
      return box;
    },

    menu(anchor) {
      TW.menu(anchor, [
        { label: '🗂️ My meetings', onClick: () => A.history() },
        { label: '⚙️ Account', onClick: () => A.settings() },
        ...(A.user && A.user.isAdmin ? [{ label: '🛠️ Admin', onClick: () => A.admin() }] : []),
        'hr',
        { label: '🚪 Sign out', onClick: () => { A.forget(); TW.toast('👋 Signed out', 'info'); } },
      ]);
    },

    /** runs a form action: buttons are off while it works, a problem is shown under the fields */
    async submit(modal, err, fn) {
      const buttons = [...modal.box.querySelectorAll('.btn')];
      if (buttons.some((b) => b.disabled)) return;
      buttons.forEach((b) => { b.disabled = true; });
      err.textContent = '';
      try {
        await fn();
      } catch (e) {
        if (!A.expired(e)) err.textContent = '⚠️ ' + (e.message || 'Something went wrong. Please try again.');
      }
      buttons.forEach((b) => { b.disabled = false; });
    },

    form(go, ...nodes) {
      return h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); go(); } },
        ...nodes, h('button', { type: 'submit', class: 'hidden', 'aria-hidden': 'true', tabindex: '-1' }));
    },

    /* ================= sign in, sign up, forgot password ================= */
    signIn() {
      const email = h('input', { class: 'input', type: 'email', autocomplete: 'email', maxlength: 254 });
      const pass = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', maxlength: 128 });
      const err = h('div', { class: 'err', role: 'alert' });
      let m = null;
      const go = () => A.submit(m, err, async () => {
        const r = await A.request('POST', '/api/account/login', { email: email.value, password: pass.value });
        m.close();
        A.keep(r.token, r.user);
        TW.toast('✅ Signed in', 'good');
      });
      const body = A.form(go, field('Email', email), field('Password', pass), err,
        h('div', { class: 'row wrap' },
          h('button', { type: 'button', class: 'linkbtn', onclick: () => { m.close(); A.signUp(); } }, '✨ Create an account'),
          h('button', { type: 'button', class: 'linkbtn', onclick: () => { m.close(); A.recover(); } }, 'Forgot password?')));
      m = TW.modal({ title: '👤 Sign in', body, actions: [{ label: 'Sign in', kind: 'primary', keepOpen: true, onClick: go }, { label: 'Cancel', kind: 'ghost' }] });
    },

    signUp() {
      const name = h('input', { class: 'input', autocomplete: 'name', maxlength: 40, value: TW.store.get('name', '') });
      const email = h('input', { class: 'input', type: 'email', autocomplete: 'email', maxlength: 254 });
      const pass = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', maxlength: 128 });
      const err = h('div', { class: 'err', role: 'alert' });
      let m = null;
      const go = () => A.submit(m, err, async () => {
        const r = await A.request('POST', '/api/account/register', { name: name.value, email: email.value, password: pass.value });
        m.close();
        A.keep(r.token, r.user);
        A.showCode(r.recoveryCode);
      });
      const body = A.form(go, field('Your name', name), field('Email', email), field('Password (at least 8 characters)', pass), err,
        h('p', { class: 'note' }, 'We keep your name, email, your password as a scrambled code, your meeting history and your invitations. You can delete your account any time.'),
        h('button', { type: 'button', class: 'linkbtn', onclick: () => { m.close(); A.signIn(); } }, 'I already have an account'));
      m = TW.modal({ title: '✨ Create your account', body, actions: [{ label: 'Create account', kind: 'primary', keepOpen: true, onClick: go }, { label: 'Cancel', kind: 'ghost' }] });
    },

    recover() {
      const email = h('input', { class: 'input', type: 'email', autocomplete: 'email', maxlength: 254 });
      const code = h('input', { class: 'input', autocomplete: 'off', maxlength: 40, placeholder: 'XXXXX-XXXXX-XXXXX-XXXXX', autocapitalize: 'characters' });
      const pass = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', maxlength: 128 });
      const err = h('div', { class: 'err', role: 'alert' });
      let m = null;
      const go = () => A.submit(m, err, async () => {
        const r = await A.request('POST', '/api/account/recover', { email: email.value, recoveryCode: code.value, newPassword: pass.value });
        m.close();
        A.keep(r.token, r.user);
        A.showCode(r.recoveryCode);
      });
      const body = A.form(go, h('p', { class: 'muted' }, 'Use the recovery code you saved when you made the account.'),
        field('Email', email), field('Recovery code', code), field('New password (at least 8 characters)', pass), err);
      m = TW.modal({ title: '🔑 Reset password', body, actions: [{ label: 'Set new password', kind: 'primary', keepOpen: true, onClick: go }, { label: 'Cancel', kind: 'ghost' }] });
    },

    showCode(code) {
      TW.modal({
        title: '🔑 Save your recovery code',
        sticky: true,
        body: h('div', null,
          h('p', null, 'If you forget your password, this code is the only way back in. Write it down or save it somewhere safe. We cannot send it by email.'),
          h('div', { class: 'code-box', 'data-notr': '1' }, code),
          h('button', { type: 'button', class: 'btn block', onclick: () => copied(code) }, '📋 Copy code')),
        actions: [{ label: 'I saved it', kind: 'primary' }],
      });
    },

    confirm(question, yes, fn) {
      TW.modal({
        title: question,
        body: h('div'),
        actions: [{ label: yes, kind: 'danger', onClick: fn }, { label: 'Cancel', kind: 'ghost' }],
      });
    },

    /* ================= my meetings ================= */
    history() {
      const list = h('div', { 'aria-live': 'polite' }, h('p', { class: 'muted' }, 'Loading…'));
      let m = null;
      const load = async () => {
        try {
          const r = await A.request('GET', '/api/history');
          list.replaceChildren(...(r.meetings.length
            ? r.meetings.map((x) => A.historyItem(x, () => m.close(), load))
            : [h('p', { class: 'muted' }, 'No meetings yet. Meetings you start while signed in appear here.')]));
        } catch (e) {
          if (A.expired(e)) m.close();
          else list.replaceChildren(h('p', { class: 'note warn' }, e.message));
        }
      };
      m = TW.modal({ title: '🗂️ My meetings', body: list, actions: [{ label: 'Close', kind: 'ghost' }] });
      load();
    },

    historyItem(x, close, reload) {
      const open = !x.endedAt && Date.now() - x.createdAt < 48 * 3600 * 1000;
      return h('div', { class: 'hist' },
        h('div', { class: 'hist-title', 'data-notr': '1' }, x.title),
        h('div', { class: 'muted hist-meta', 'data-notr': '1' }, when(x.createdAt) + ' · ' + x.id),
        x.participants.length
          ? h('div', { class: 'hist-people' }, '👥 ', h('span', { 'data-notr': '1' }, x.participants.join(', ')))
          : h('div', { class: 'muted' }, 'Nobody has joined'),
        x.invites ? h('div', { class: 'row wrap' }, chip('📨 Invited', x.invites), chip('✅ Joined', x.joined)) : null,
        x.summary ? h('details', null, h('summary', null, '📋 Summary'), h('div', { class: 'hist-summary', 'data-notr': '1' }, x.summary)) : null,
        h('div', { class: 'row wrap' },
          open ? h('button', { type: 'button', class: 'btn small', onclick: () => { close(); TW.app.go(x.id); } }, '➡️ Open') : null,
          h('button', {
            type: 'button', class: 'btn small ghost', onclick: () => A.confirm('Delete this meeting from your history?', 'Delete', async () => {
              try { await A.request('DELETE', '/api/history/' + encodeURIComponent(x.id)); } catch (e) { if (!A.expired(e)) TW.toast(e.message, 'warn'); }
              reload();
            }),
          }, '🗑️ Delete')));
    },

    saveSummaryButton(meetingId, text) {
      if (!A.user) return null;
      const b = h('button', {
        type: 'button', class: 'linkbtn', onclick: async () => {
          b.disabled = true;
          try {
            await A.request('POST', '/api/history/' + encodeURIComponent(meetingId) + '/summary', { summary: text });
            TW.toast('💾 Saved to your history', 'good');
          } catch (e) {
            b.disabled = false;
            if (!A.expired(e)) TW.toast(e.message, 'warn', 5000);
          }
        },
      }, '💾 ' + TW.t('Save to my history'));
      return b;
    },

    /* ================= tracked invitations (in the meeting's invite panel) ================= */
    inviteSection(meeting) {
      if (!A.user || !meeting.history) return null;
      const url = '/api/meetings/' + encodeURIComponent(meeting.id) + '/invites';
      const label = h('input', { class: 'input', maxlength: 60, placeholder: 'Name (for example Ravi)', 'aria-label': 'Name (for example Ravi)' });
      const err = h('div', { class: 'err', role: 'alert' });
      const list = h('div', { 'aria-live': 'polite' });
      const box = h('div', { class: 'invites' });
      const share = (x) => 'You are invited to “' + meeting.title + '” on TalkWorld AI 🌍\nJoin: ' + location.origin + x.link + (meeting.hasPassword ? '\n🔒 Password needed — ask the host.' : '');
      const status = (x) => (x.joinedAt
        ? h('div', { class: 'inv-status good' }, h('span', null, '✅ Joined'), h('span', { 'data-notr': '1' }, ' · ' + x.joinedName + ' · ' + TW.fmtTime(x.joinedAt)))
        : h('div', { class: 'inv-status' }, x.openedAt ? '👀 Opened' : '⏳ Not opened yet'));
      const row = (x) => h('div', { class: 'inv' },
        h('div', { class: 'grow' }, h('div', { class: 'pname', 'data-notr': '1' }, x.label), status(x)),
        h('button', { type: 'button', class: 'btn small', 'aria-label': 'Copy link', onclick: () => copied(share(x)) }, '📋'),
        h('button', { type: 'button', class: 'btn small', 'aria-label': 'WhatsApp', onclick: () => { if (!TW.openExternal('https://wa.me/?text=' + encodeURIComponent(share(x)))) copied(share(x)); } }, '💬'));
      const load = async () => {
        try {
          const r = await A.request('GET', url);
          list.replaceChildren(...(r.invites.length ? r.invites.map(row) : [h('p', { class: 'muted' }, 'No tracked links yet.')]));
        } catch (e) {
          if (A.expired(e) || e.status === 403) box.remove();
          else list.replaceChildren(h('p', { class: 'note warn' }, e.message));
        }
      };
      const add = async () => {
        err.textContent = '';
        try {
          await A.request('POST', url, { label: label.value });
          label.value = '';
          await load();
        } catch (e) {
          if (!A.expired(e)) err.textContent = '⚠️ ' + e.message;
        }
      };
      label.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
      box.append(
        h('div', { class: 'section-title' }, '📨 Tracked invitations'),
        h('p', { class: 'muted hint' }, 'Make one link for each person to see who opened it and who joined.'),
        h('div', { class: 'row' }, label, h('button', { type: 'button', class: 'btn primary small', onclick: add }, '➕ Create link')),
        err, list,
        h('button', { type: 'button', class: 'btn small ghost', onclick: load }, '🔄 Refresh'));
      load();
      return box;
    },

    /* ================= account settings ================= */
    settings() {
      const cur = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', maxlength: 128 });
      const next = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', maxlength: 128 });
      const err = h('div', { class: 'err', role: 'alert' });
      let m = null;
      const need = () => {
        if (cur.value) return true;
        err.textContent = '🔒 Type your current password first.';
        cur.focus();
        return false;
      };
      const change = () => need() && A.submit(m, err, async () => {
        const r = await A.request('POST', '/api/account/password', { current: cur.value, newPassword: next.value });
        A.keep(r.token, A.user);
        cur.value = '';
        next.value = '';
        TW.toast('✅ Password changed', 'good');
      });
      const newCode = () => need() && A.submit(m, err, async () => {
        const r = await A.request('POST', '/api/account/recovery-code', { password: cur.value });
        m.close();
        A.showCode(r.recoveryCode);
      });
      const everywhere = () => A.submit(m, err, async () => {
        await A.request('POST', '/api/account/logout-all', {});
        m.close();
        A.forget();
        TW.toast('👋 Signed out on all devices', 'good');
      });
      const remove = () => need() && A.confirm('Delete your account? Your history, invitations and saved meeting links go with it. This cannot be undone.', 'Delete my account', async () => {
        try {
          await A.request('POST', '/api/account/delete', { password: cur.value });
          m.close();
          A.forget();
          TW.toast('🗑️ Account deleted', 'good');
        } catch (e) {
          if (!A.expired(e)) err.textContent = '⚠️ ' + e.message;
        }
      });
      const btn = (label, onclick, kind = '') => h('button', { type: 'button', class: 'btn block ' + kind, onclick }, label);
      const body = h('div', { class: 'stack' },
        h('p', { class: 'muted', 'data-notr': '1' }, A.user.email),
        field('Current password', cur),
        field('New password (at least 8 characters)', next),
        err,
        btn('🔒 Change password', change, 'primary'),
        btn('🔑 New recovery code', newCode),
        btn('📵 Sign out on all devices', everywhere),
        btn('🗑️ Delete my account', remove, 'danger'));
      m = TW.modal({ title: '⚙️ Account', body, actions: [{ label: 'Close', kind: 'ghost' }] });
    },

    /* ================= admin ================= */
    admin() {
      const box = h('div', { 'aria-live': 'polite' }, h('p', { class: 'muted' }, 'Loading…'));
      let m = null;
      const load = async () => {
        try {
          const [s, u] = await Promise.all([A.request('GET', '/api/admin/stats'), A.request('GET', '/api/admin/users')]);
          box.replaceChildren(
            h('div', { class: 'row wrap' }, chip('👤 Users', s.users), chip('🎥 Meetings', s.meetings), chip('📨 Invitations', s.invites), chip('🔗 Saved links', s.rooms)),
            ...u.users.map((x) => h('div', { class: 'inv' },
              h('div', { class: 'grow' },
                h('div', { class: 'pname', 'data-notr': '1' }, (x.isAdmin ? '🛠️ ' : '') + x.name),
                h('div', { class: 'muted hist-meta', 'data-notr': '1' }, x.email + ' · ' + when(x.createdAt)),
                x.disabled ? h('div', { class: 'inv-status' }, '⛔ Turned off') : null),
              x.isAdmin ? null : h('button', {
                type: 'button', class: 'btn small ' + (x.disabled ? '' : 'danger'), onclick: async () => {
                  try { await A.request('POST', '/api/admin/users/' + encodeURIComponent(x.id) + '/disabled', { disabled: !x.disabled }); } catch (e) { if (!A.expired(e)) TW.toast(e.message, 'warn'); }
                  load();
                },
              }, x.disabled ? 'Turn on' : 'Turn off'))));
        } catch (e) {
          if (A.expired(e)) m.close();
          else box.replaceChildren(h('p', { class: 'note warn' }, e.message));
        }
      };
      m = TW.modal({ title: '🛠️ Admin', body: box, actions: [{ label: 'Close', kind: 'ghost' }] });
      load();
    },
  };

  TW.account = A;
})(window);
