/* TalkWorld AI - turns the host's meeting record (a list of events) into summaries, a text file and a CSV.
 * Pure functions: no page access, so they can be tested on their own.
 * Event: { t:ms, k:'join'|'leave'|'chat'|'dm'|'move'|'note', id, n, role?, text?, to?, tn?, len?, g? }
 * Private messages: only WHO wrote to WHOM, when, and how long - the words are never part of the record. */
(function (global) {
  'use strict';
  const TW = global.TW || (global.TW = {});

  const pad = (n) => String(n).padStart(2, '0');
  const day = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const clock = (d) => pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  const stamp = (t) => { const d = new Date(t); return day(d) + ' ' + clock(d); };

  function duration(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    const hh = Math.floor(s / 3600);
    const mm = Math.floor((s % 3600) / 60);
    return hh ? hh + 'h ' + pad(mm) + 'm' : mm ? mm + 'm ' + pad(s % 60) + 's' : s + 's';
  }

  /** Who was here, who wrote to everyone, and who privately wrote to whom. */
  function summarize(events, now = Date.now()) {
    const people = new Map();
    const pairs = new Map();
    let publicCount = 0;
    const nameOf = (id, fallback) => (people.get(id) && people.get(id).name) || fallback || 'Someone';
    const person = (e) => {
      let p = people.get(e.id);
      if (!p) { p = { id: e.id, name: e.n || 'Someone', role: 'guest', joinedAt: null, leftAt: null, joins: 0, chats: 0, dmsSent: 0, dmsGot: 0 }; people.set(e.id, p); }
      return p;
    };
    for (const e of events || []) {
      if (!e || !e.k) continue;
      if (e.k === 'join') {
        const p = person(e);
        p.name = e.n || p.name;
        p.role = e.role === 'host' ? 'host' : 'guest';
        if (p.joinedAt == null) p.joinedAt = e.t;
        p.leftAt = null;
        p.joins += 1;
      } else if (e.k === 'leave') {
        person(e).leftAt = e.t;
      } else if (e.k === 'chat') {
        person(e).chats += 1;
        publicCount += 1;
      } else if (e.k === 'dm') {
        const a = person(e);
        a.dmsSent += 1;
        const key = e.id + '>' + e.to;
        let pr = pairs.get(key);
        if (!pr) { pr = { from: e.id, fromName: a.name, to: e.to, toName: e.tn || '', count: 0, chars: 0, first: e.t, last: e.t }; pairs.set(key, pr); }
        pr.count += 1;
        pr.chars += Number(e.len) || 0;
        pr.last = e.t;
        if (e.tn) pr.toName = e.tn;
        const b = people.get(e.to);
        if (b) b.dmsGot += 1;
      }
    }
    for (const pr of pairs.values()) {
      pr.toName = nameOf(pr.to, pr.toName);
      pr.fromName = nameOf(pr.from, pr.fromName);
    }
    // One line per two people: "Asha <-> Ravi", with the count each way.
    const convos = new Map();
    for (const pr of pairs.values()) {
      const key = pr.from < pr.to ? pr.from + '|' + pr.to : pr.to + '|' + pr.from;
      let c = convos.get(key);
      if (!c) {
        // show the two names in alphabetical order so the same pair always reads the same way
        const swap = pr.fromName.localeCompare(pr.toName) > 0 || (pr.fromName === pr.toName && pr.from > pr.to);
        const [x, y] = swap ? [pr.to, pr.from] : [pr.from, pr.to];
        c = { a: x, b: y, aName: swap ? pr.toName : pr.fromName, bName: swap ? pr.fromName : pr.toName, aToB: 0, bToA: 0, total: 0, first: pr.first, last: pr.last };
        convos.set(key, c);
      }
      const x = c.a;
      if (pr.from === x) c.aToB += pr.count; else c.bToA += pr.count;
      c.total += pr.count;
      c.first = Math.min(c.first, pr.first);
      c.last = Math.max(c.last, pr.last);
    }
    const list = [...people.values()].sort((p, q) => (p.joinedAt == null ? Infinity : p.joinedAt) - (q.joinedAt == null ? Infinity : q.joinedAt));
    for (const p of list) p.online = p.joinedAt != null && p.leftAt == null;
    return {
      people: list,
      pairs: [...pairs.values()].sort((p, q) => q.count - p.count),
      convos: [...convos.values()].sort((p, q) => q.total - p.total),
      publicCount,
      privateCount: [...pairs.values()].reduce((n, p) => n + p.count, 0),
      now,
    };
  }

  const WHAT = {
    join: (e) => 'joined' + (e.role === 'host' ? ' as host' : ''),
    leave: () => 'left',
    chat: () => 'wrote to everyone',
    dm: (e) => 'sent a private message to ' + (e.tn || 'someone'),
    move: (e) => 'was moved to ' + (e.text || 'a group'),
    note: () => 'note',
  };

  function toText({ meeting, startedAt, events, now = Date.now() }) {
    const s = summarize(events, now);
    const m = meeting || {};
    const out = [];
    out.push('TalkWorld AI - meeting record');
    out.push('Meeting: ' + (m.title || '') + (m.id ? '  (' + m.id + ')' : ''));
    if (startedAt) out.push('Created: ' + stamp(startedAt));
    out.push('Saved:   ' + stamp(now));
    out.push('Everyone in the meeting was told that this record is kept. Private message text is NOT saved: only who wrote to whom, when, and how long.');
    out.push('');
    out.push('PEOPLE (' + s.people.length + ')');
    if (!s.people.length) out.push('  nobody recorded yet');
    for (const p of s.people) {
      const stay = p.joinedAt == null ? '' : p.leftAt != null ? ', stayed ' + duration(p.leftAt - p.joinedAt) : ', no leave time recorded (still here or the connection was lost)';
      out.push('  - ' + p.name + (p.role === 'host' ? ' (host)' : '') + (p.joinedAt != null ? ': joined ' + clock(new Date(p.joinedAt)) : '') + (p.leftAt != null ? ', left ' + clock(new Date(p.leftAt)) : '') + stay
        + ' | public messages: ' + p.chats + ' | private sent: ' + p.dmsSent + ', received: ' + p.dmsGot);
    }
    out.push('');
    out.push('WHO CHATTED PRIVATELY WITH WHOM');
    if (!s.convos.length) out.push('  no private messages');
    for (const c of s.convos) {
      out.push('  - ' + c.aName + ' <-> ' + c.bName + ': ' + c.total + ' message' + (c.total === 1 ? '' : 's') + ' (' + c.aName + ' -> ' + c.bName + ' ' + c.aToB + ', ' + c.bName + ' -> ' + c.aName + ' ' + c.bToA + '), '
        + clock(new Date(c.first)) + ' to ' + clock(new Date(c.last)));
    }
    out.push('');
    out.push('PUBLIC CHAT: ' + s.publicCount + ' message' + (s.publicCount === 1 ? '' : 's'));
    out.push('');
    out.push('TIMELINE');
    let lastDay = '';
    for (const e of events || []) {
      if (!e || !e.k) continue;
      const d = new Date(e.t);
      if (day(d) !== lastDay) { lastDay = day(d); out.push('  ' + lastDay); }
      const who = e.k === 'note' ? '' : (e.n || 'Someone') + ' ';
      let line;
      if (e.k === 'chat') line = who + 'wrote: ' + e.text;
      else if (e.k === 'dm') line = who + WHAT.dm(e) + ' (' + (Number(e.len) || 0) + ' characters, text not saved)';
      else if (e.k === 'note') line = '* ' + (e.text || '');
      else if (e.k === 'move') line = (e.n || 'Someone') + ' ' + WHAT.move(e);
      else line = who + (WHAT[e.k] ? WHAT[e.k](e) : e.k);
      out.push('  [' + clock(d) + '] ' + line);
    }
    return out.join('\n') + '\n';
  }

  /** One spreadsheet cell. Text typed by guests can start with = + - @ which spreadsheets run as formulas: neutralise that. */
  function cell(v) {
    let s = String(v == null ? '' : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCsv({ events }) {
    const rows = [['date', 'time', 'event', 'person', 'with', 'details']];
    for (const e of events || []) {
      if (!e || !e.k) continue;
      const d = new Date(e.t);
      let kind;
      let other = '';
      let detail = '';
      if (e.k === 'join') { kind = 'joined'; detail = e.role === 'host' ? 'host' : 'guest'; }
      else if (e.k === 'leave') kind = 'left';
      else if (e.k === 'chat') { kind = 'public chat'; other = 'Everyone'; detail = e.text || ''; }
      else if (e.k === 'dm') { kind = 'private message'; other = e.tn || ''; detail = (Number(e.len) || 0) + ' characters (text not saved)'; }
      else if (e.k === 'move') { kind = 'moved to group'; detail = e.text || ''; }
      else { kind = e.k === 'note' ? 'note' : e.k; detail = e.text || ''; }
      rows.push([day(d), clock(d), kind, e.k === 'note' ? '' : e.n || '', other, detail]);
    }
    return '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
  }

  TW.recordlog = { summarize, toText, toCsv, duration, stamp, clock };
})(typeof window !== 'undefined' ? window : globalThis);
