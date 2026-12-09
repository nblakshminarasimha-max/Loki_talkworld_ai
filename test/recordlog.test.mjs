import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx = { TW: {}, console };
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('../public/js/recordlog.js', import.meta.url), 'utf8'), ctx);
const R = ctx.TW.recordlog;
const T0 = new Date(2026, 11, 8, 10, 0, 0).getTime();
const ev = [
  { t: T0, k: 'join', id: 'h_1', n: 'Hostess', role: 'host' },
  { t: T0 + 5000, k: 'join', id: 'u_a', n: 'Asha', role: 'guest' },
  { t: T0 + 9000, k: 'join', id: 'u_r', n: 'Ravi', role: 'guest' },
  { t: T0 + 20000, k: 'chat', id: 'u_a', n: 'Asha', text: 'hello, "everyone"' },
  { t: T0 + 30000, k: 'dm', id: 'u_a', n: 'Asha', to: 'u_r', tn: 'Ravi', len: 12 },
  { t: T0 + 40000, k: 'dm', id: 'u_r', n: 'Ravi', to: 'u_a', tn: 'Asha', len: 5 },
  { t: T0 + 50000, k: 'dm', id: 'u_a', n: 'Asha', to: 'u_r', tn: 'Ravi', len: 7 },
  { t: T0 + 60000, k: 'chat', id: 'u_r', n: 'Ravi', text: '=HYPERLINK("http://evil","x")' },
  { t: T0 + 70000, k: 'move', id: 'u_r', n: 'Ravi', text: 'Group 1' },
  { t: T0 + 80000, k: 'leave', id: 'u_a', n: 'Asha' },
  { t: T0 + 90000, k: 'note', text: 'The host ended the meeting for everyone.' },
];

test('summary counts people, public chat and who wrote to whom', () => {
  const s = R.summarize(ev, T0 + 100000);
  assert.equal(s.people.length, 3);
  assert.equal(s.publicCount, 2);
  assert.equal(s.privateCount, 3);
  const asha = s.people.find((p) => p.id === 'u_a');
  assert.equal(asha.chats, 1);
  assert.equal(asha.dmsSent, 2);
  assert.equal(asha.dmsGot, 1);
  assert.equal(asha.leftAt, T0 + 80000);
  assert.equal(asha.online, false);
  assert.equal(s.people.find((p) => p.id === 'u_r').online, true);
  assert.equal(s.people[0].name, 'Hostess');
});

test('one conversation line per two people, with the count each way', () => {
  const s = R.summarize(ev);
  assert.equal(s.convos.length, 1);
  const c = s.convos[0];
  assert.equal(c.total, 3);
  assert.equal(c.aToB + c.bToA, 3);
  assert.equal(Math.max(c.aToB, c.bToA), 2);
  assert.equal(s.pairs.length, 2);
  assert.equal(s.pairs[0].count, 2);
  assert.equal(s.pairs[0].chars, 19);
});

test('rejoining with the same identity clears the left time', () => {
  const s = R.summarize([
    { t: 1, k: 'join', id: 'a', n: 'A' }, { t: 2, k: 'leave', id: 'a', n: 'A' }, { t: 3, k: 'join', id: 'a', n: 'A' },
  ]);
  assert.equal(s.people[0].joins, 2);
  assert.equal(s.people[0].leftAt, null);
  assert.equal(s.people[0].online, true);
});

test('text report is readable and says clearly that private text is not saved', () => {
  const txt = R.toText({ meeting: { id: 'TW-ABC123', title: 'Class' }, startedAt: T0 - 1000, events: ev, now: T0 + 100000 });
  assert.match(txt, /meeting record/);
  assert.match(txt, /TW-ABC123/);
  assert.match(txt, /Asha <-> Ravi: 3 messages/);
  assert.match(txt, /Private message text is NOT saved/);
  assert.match(txt, /Asha sent a private message to Ravi \(12 characters, text not saved\)/);
  assert.match(txt, /Asha wrote: hello, "everyone"/);
  assert.match(txt, /\[10:01:30\] Hostess|\[10:00:00\] Hostess joined as host/);
  assert.match(txt, /Ravi was moved to Group 1/);
  assert.match(txt, /\* The host ended the meeting for everyone\./);
});

test('csv: BOM for Excel, quotes escaped, spreadsheet formulas neutralised', () => {
  const csv = R.toCsv({ events: ev });
  assert.equal(csv.charCodeAt(0), 0xfeff);
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines[0], 'date,time,event,person,with,details');
  assert.ok(lines.some((l) => l.includes('"hello, ""everyone"""')));
  const risky = lines.find((l) => l.includes('HYPERLINK'));
  assert.ok(risky.includes(`"'=HYPERLINK(""http://evil"",""x"")"`), risky);
  assert.ok(lines.some((l) => /private message,Asha,Ravi,12 characters \(text not saved\)/.test(l)));
  assert.ok(lines.some((l) => /,note,,,/.test(l)));
});

test('empty and odd input never throws', () => {
  assert.equal(R.summarize(undefined).people.length, 0);
  assert.ok(R.toText({ events: [null, {}, { t: 1, k: 'x', id: 'q' }] }).includes('TIMELINE'));
  assert.equal(R.toCsv({ events: [] }).slice(1), 'date,time,event,person,with,details\r\n');
  assert.equal(R.duration(3600000 + 125000), '1h 02m');
  assert.equal(R.duration(1000), '1s');
});
