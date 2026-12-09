// Unit tests for the browser-side LiveKit transport, run in Node against a FAKE livekit-client.
// This checks OUR logic (events, state, trust rules, publishing). It does not prove the real
// LiveKit server works - for that, run `npm run doctor` and a real call (see README).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ---------- fake browser + fake livekit-client ---------- */
class FakeTrack { constructor(kind) { this.kind = kind; this.id = Math.random().toString(36).slice(2); } }
class FakeStream {
  constructor() { this.tracks = []; }
  getTracks() { return [...this.tracks]; }
  addTrack(t) { if (!this.tracks.includes(t)) this.tracks.push(t); }
  removeTrack(t) { this.tracks = this.tracks.filter((x) => x !== t); }
}

const Source = { Camera: 'camera', Microphone: 'microphone', ScreenShare: 'screen_share', ScreenShareAudio: 'screen_share_audio' };
const RoomEvent = Object.fromEntries([
  'ParticipantConnected', 'ParticipantDisconnected', 'TrackPublished', 'TrackUnpublished', 'TrackSubscribed',
  'TrackUnsubscribed', 'TrackMuted', 'TrackUnmuted', 'ActiveSpeakersChanged', 'DataReceived', 'ConnectionQualityChanged',
  'Reconnecting', 'SignalReconnecting', 'Reconnected', 'Disconnected',
].map((k) => [k, k]));
const DisconnectReason = { PARTICIPANT_REMOVED: 5, ROOM_DELETED: 6, DUPLICATE_IDENTITY: 2, SERVER_SHUTDOWN: 4 };
const VideoQuality = { LOW: 'low', MEDIUM: 'medium', HIGH: 'high' };

function pub(source, kind, { muted = false, track = null } = {}) {
  const p = { source, kind, isMuted: muted, track, subscribed: true, quality: null };
  p.setSubscribed = (v) => { p.subscribed = v; };
  p.setVideoQuality = (q) => { p.quality = q; };
  return p;
}
function participant(identity, name, pubs = [], metadata = '{}') {
  return { identity, name, metadata, audioLevel: 0, trackPublications: new Map(pubs.map((x, i) => [String(i), x])) };
}

class FakeRoom {
  constructor(opts) {
    this.opts = opts;
    this.handlers = {};
    this.remoteParticipants = new Map();
    this.published = [];
    this.unpublished = [];
    this.data = [];
    this.disconnected = false;
    FakeRoom.last = this;
    this.localParticipant = {
      identity: 'u_me', name: 'Me', audioLevel: 0.5,
      publishData: async (bytes, o) => { this.data.push({ json: JSON.parse(new TextDecoder().decode(bytes)), ...o }); },
      publishTrack: async (track, o) => { this.published.push({ track, ...o }); },
      unpublishTrack: async (track, stop) => { this.unpublished.push({ track, stop }); },
    };
  }
  on(ev, fn) { (this.handlers[ev] ||= []).push(fn); return this; }
  fire(ev, ...args) { for (const fn of this.handlers[ev] || []) fn(...args); }
  async connect(url, token, opts) { this.connectArgs = { url, token, opts }; }
  disconnect(stop) { this.disconnected = true; this.stopArg = stop; }
}

function load({ withLk = true } = {}) {
  const sandbox = {
    console, TextEncoder, TextDecoder, setTimeout, clearTimeout, Date, JSON, Math, Map, Set, Promise,
    MediaStream: FakeStream,
    navigator: {},
    addEventListener() {},
    location: { origin: 'https://x.test', protocol: 'https:' },
    LivekitClient: withLk ? { Room: FakeRoom, RoomEvent, Track: { Source }, VideoQuality, DisconnectReason } : undefined,
  };
  sandbox.window = sandbox;
  sandbox.global = sandbox;
  vm.createContext(sandbox);
  for (const f of ['public/js/util.js', 'public/js/livekit.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), sandbox, { filename: f });
  }
  return sandbox.TW;
}

async function connected(TW, remote = []) {
  const t = new TW.LiveKitTransport({ url: 'wss://lk.test', token: 'tok', selfId: 'u_me' });
  const events = [];
  for (const name of ['peer', 'status', 'chat', 'react', 'cap', 'ctl', 'closed', 'speaking', 'quality', 'tracks', 'publish-error']) {
    t.on(name, (e) => events.push([name, e]));
  }
  const pre = FakeRoom; // eslint-disable-line no-unused-vars
  const p = t.connect();
  // remote participants that were already in the room when we joined
  FakeRoom.last.remoteParticipants = new Map(remote.map((r) => [r.identity, r]));
  await p;
  return { t, room: FakeRoom.last, events };
}
const kinds = (events, name) => events.filter((e) => e[0] === name).map((e) => e[1]);

/* ---------- tests ---------- */
test('connect: uses the token, turns adaptiveStream off, reports open', async () => {
  const TW = load();
  const { t, room, events } = await connected(TW);
  assert.equal(room.connectArgs.url, 'wss://lk.test');
  assert.equal(room.connectArgs.token, 'tok');
  assert.equal(room.opts.adaptiveStream, false);
  assert.equal(kinds(events, 'status').at(-1).state, 'open');
  assert.equal(t.selfId, 'u_me');
});

test('connect: a missing library gives a friendly error, not a crash', async () => {
  const TW = load({ withLk: false });
  const t = new TW.LiveKitTransport({ url: 'wss://x', token: 't', selfId: 'u_me' });
  await assert.rejects(() => t.connect(), /did not load/);
});

test('people already in the room appear; roles come from the identity prefix', async () => {
  const TW = load();
  const { t } = await connected(TW, [participant('h_host', 'Hostess', [], '{"lang":"te"}'), participant('u_bob', 'Bob')]);
  const list = t.list();
  assert.equal(list.length, 2);
  const host = t.getPeer('h_host');
  assert.equal(host.role, 'host');
  assert.equal(host.lang, 'te');
  assert.equal(t.getPeer('u_bob').role, 'guest');
});

test('join / leave events and cleanup', async () => {
  const TW = load();
  const { t, room, events } = await connected(TW);
  const p = participant('u_amy', 'Amy');
  room.fire('ParticipantConnected', p);
  assert.equal(t.getPeer('u_amy').name, 'Amy');
  assert.ok(kinds(events, 'peer').some((e) => e.type === 'join' && e.peer.id === 'u_amy'));
  // we tell the newcomer our shared state (hand/lang...) so they see it straight away
  assert.ok(room.data.some((d) => d.topic === 'tw-state' && d.destinationIdentities?.[0] === 'u_amy'));
  room.fire('ParticipantDisconnected', p);
  assert.equal(t.getPeer('u_amy'), null);
  assert.ok(kinds(events, 'peer').some((e) => e.type === 'leave' && e.peer.id === 'u_amy'));
});

test('mic / cam / screen flags follow published tracks and mute', async () => {
  const TW = load();
  const mic = pub(Source.Microphone, 'audio');
  const cam = pub(Source.Camera, 'video');
  const p = participant('u_bob', 'Bob', [mic, cam]);
  const { t, room } = await connected(TW, [p]);
  const s = () => t.getPeer('u_bob').state;
  assert.deepEqual([s().mic, s().cam, s().screen], [true, true, false]);
  cam.isMuted = true;
  room.fire('TrackMuted', cam, p);
  assert.equal(s().cam, false);
  cam.isMuted = false;
  room.fire('TrackUnmuted', cam, p);
  assert.equal(s().cam, true);
  const scr = pub(Source.ScreenShare, 'video');
  p.trackPublications.set('9', scr);
  room.fire('TrackPublished', scr, p);
  assert.equal(s().screen, true);
  p.trackPublications.delete('9');
  room.fire('TrackUnpublished', scr, p);
  assert.equal(s().screen, false);
});

test('subscribed tracks land in the right stream (camera vs screen) and are replaced, not stacked', async () => {
  const TW = load();
  const camPub = pub(Source.Camera, 'video');
  const scrPub = pub(Source.ScreenShare, 'video');
  const p = participant('u_bob', 'Bob', [camPub, scrPub]);
  const { t, room, events } = await connected(TW, [p]);
  const v1 = new FakeTrack('video');
  const v2 = new FakeTrack('video');
  const s1 = new FakeTrack('video');
  room.fire('TrackSubscribed', { mediaStreamTrack: v1 }, camPub, p);
  room.fire('TrackSubscribed', { mediaStreamTrack: s1 }, scrPub, p);
  const peer = t.getPeer('u_bob');
  assert.deepEqual(peer.stream.getTracks(), [v1]);
  assert.deepEqual(peer.screenStream.getTracks(), [s1]);
  room.fire('TrackSubscribed', { mediaStreamTrack: v2 }, camPub, p);
  assert.deepEqual(peer.stream.getTracks(), [v2], 'new camera track replaces the old one');
  room.fire('TrackUnsubscribed', { mediaStreamTrack: v2 }, camPub, p);
  assert.deepEqual(peer.stream.getTracks(), []);
  assert.ok(kinds(events, 'tracks').length >= 1);
});

test('chat, reactions and captions arrive from participants (and are clamped)', async () => {
  const TW = load();
  const bob = participant('u_bob', 'Bob');
  const { room, events } = await connected(TW, [bob]);
  const send = (topic, obj, who = bob) => room.fire('DataReceived', new TextEncoder().encode(JSON.stringify(obj)), who, 0, topic);
  send('tw-chat', { text: 'hello 😀', mid: 'm1' });
  send('tw-chat', { text: 'psst', mid: 'm2', dm: true });
  send('tw-react', { emoji: '🎉' });
  send('tw-cap', { text: 'namaste', final: true });
  send('tw-chat', { text: 'x'.repeat(5000), mid: 'm3' });
  const chats = kinds(events, 'chat');
  assert.equal(chats[0].text, 'hello 😀');
  assert.equal(chats[0].from, 'u_bob');
  assert.equal(chats[1].dm, true);
  assert.equal(chats[2].text.length, 1000);
  assert.equal(kinds(events, 'react')[0].emoji, '🎉');
  assert.deepEqual([kinds(events, 'cap')[0].text, kinds(events, 'cap')[0].final], ['namaste', true]);
});

test('SECURITY: control commands are accepted only from the server, never from a participant', async () => {
  const TW = load();
  const evil = participant('u_evil', 'Evil');
  const { room, events } = await connected(TW, [evil]);
  const bytes = new TextEncoder().encode(JSON.stringify({ type: 'breakout', room: 'X', token: 'stolen' }));
  room.fire('DataReceived', bytes, evil, 0, 'tw-ctl');
  assert.equal(kinds(events, 'ctl').length, 0, 'participant-sent ctl is ignored');
  room.fire('DataReceived', bytes, undefined, 0, 'tw-ctl');
  assert.equal(kinds(events, 'ctl').length, 1, 'server-sent ctl is delivered');
  // data with no participant on any other topic is ignored too
  room.fire('DataReceived', new TextEncoder().encode('{"text":"hi"}'), undefined, 0, 'tw-chat');
  assert.equal(kinds(events, 'chat').length, 0);
});

test('garbage data does not throw', async () => {
  const TW = load();
  const { room } = await connected(TW, [participant('u_bob', 'Bob')]);
  assert.doesNotThrow(() => room.fire('DataReceived', new Uint8Array([1, 2, 3]), { identity: 'u_bob' }, 0, 'tw-chat'));
  assert.doesNotThrow(() => room.fire('DataReceived', new TextEncoder().encode('null'), { identity: 'u_bob' }, 0, 'tw-chat'));
});

test('shared state (hand / language) is received and applied; unknown fields are ignored', async () => {
  const TW = load();
  const bob = participant('u_bob', 'Bob');
  const { t, room } = await connected(TW, [bob]);
  const send = (obj) => room.fire('DataReceived', new TextEncoder().encode(JSON.stringify(obj)), bob, 0, 'tw-state');
  send({ hand: true, lang: 'hi', mic: true, admin: true });
  const peer = t.getPeer('u_bob');
  assert.equal(peer.state.hand, true);
  assert.equal(peer.lang, 'hi');
  assert.equal(peer.state.mic, false, 'mic comes from the real track, not from a message');
  assert.equal('admin' in peer.state, false);
});

test('sending: chat (public + private), reactions, captions, state use the right topics', async () => {
  const TW = load();
  const { t, room } = await connected(TW);
  room.data.length = 0;
  await t.sendChat({ text: 'hi', mid: 'a' });
  await t.sendChat({ text: 'secret', mid: 'b', to: 'u_bob' });
  await t.sendReaction('👍');
  await t.sendCaption('hello', false);
  t.setState('hand', true);
  await Promise.resolve();
  const by = (topic) => room.data.filter((d) => d.topic === topic);
  assert.equal(by('tw-chat')[0].destinationIdentities, undefined);
  assert.equal(JSON.stringify(by('tw-chat')[1].destinationIdentities), '["u_bob"]');
  assert.equal(by('tw-chat')[1].json.dm, true);
  assert.equal(by('tw-react')[0].json.emoji, '👍');
  assert.equal(by('tw-cap')[0].json.text, 'hello');
  assert.equal(by('tw-state').at(-1).json.hand, true);
  assert.ok(room.data.every((d) => d.reliable === true));
});

test('publishing my camera / mic / screen with the right sources; replace and stop', async () => {
  const TW = load();
  const { t, room } = await connected(TW);
  const mic = new FakeTrack('audio');
  const cam = new FakeTrack('video');
  const cam2 = new FakeTrack('video');
  await t.setLocalTrack('mic', mic);
  await t.setLocalTrack('cam', cam);
  assert.equal(room.published[0].source, 'microphone');
  assert.equal(room.published[0].dtx, true);
  assert.equal(room.published[1].source, 'camera');
  assert.equal(room.published[1].simulcast, true);
  await t.setLocalTrack('cam', cam2);
  assert.equal(room.unpublished.at(-1).track, cam, 'old camera track is unpublished');
  assert.equal(room.published.at(-1).track, cam2);
  assert.equal(room.unpublished.at(-1).stop, false, 'we never let LiveKit stop a track we own');
  await t.setLocalTrack('cam', null);
  assert.equal(room.unpublished.at(-1).track, cam2);
  await t.setLocalTrack('screen', new FakeTrack('video'));
  assert.equal(room.published.at(-1).source, 'screen_share');
  // setting the same track twice does nothing
  const n = room.published.length;
  await t.setLocalTrack('mic', mic);
  assert.equal(room.published.length, n);
});

test('a failed publish is reported, and later publishes still work', async () => {
  const TW = load();
  const { t, room, events } = await connected(TW);
  const orig = room.localParticipant.publishTrack;
  room.localParticipant.publishTrack = async () => { throw new Error('boom'); };
  await t.setLocalTrack('cam', new FakeTrack('video'));
  assert.equal(kinds(events, 'publish-error').length, 1);
  room.localParticipant.publishTrack = orig;
  await t.setLocalTrack('mic', new FakeTrack('audio'));
  assert.equal(room.published.at(-1).source, 'microphone');
});

test('data saver: receive preference controls camera subscriptions and quality', async () => {
  const TW = load();
  const cam = pub(Source.Camera, 'video');
  const mic = pub(Source.Microphone, 'audio');
  const scr = pub(Source.ScreenShare, 'video');
  const p = participant('u_bob', 'Bob', [cam, mic, scr]);
  const { t } = await connected(TW, [p]);
  assert.equal(cam.quality, 'high');
  t.setRecvPref('low');
  assert.equal(cam.quality, 'low');
  t.setRecvPref('off');
  assert.equal(cam.subscribed, false);
  assert.equal(mic.subscribed, true, 'audio stays on');
  assert.equal(scr.subscribed, true, 'screen share stays on');
  t.setRecvPref('auto');
  assert.equal(cam.subscribed, true);
});

test('why the connection closed is explained in plain words', async () => {
  const cases = [
    [DisconnectReason.PARTICIPANT_REMOVED, 'removed', /removed/],
    [DisconnectReason.ROOM_DELETED, 'ended', /ended/],
    [DisconnectReason.DUPLICATE_IDENTITY, 'replaced', /another device/],
    [DisconnectReason.SERVER_SHUTDOWN, 'lost', /restarted/],
    [undefined, 'lost', /lost/],
  ];
  for (const [reason, why, re] of cases) {
    const TW = load();
    const { room, events } = await connected(TW);
    room.fire('Disconnected', reason);
    const c = kinds(events, 'closed')[0];
    assert.equal(c.reason, why);
    assert.match(c.message, re);
  }
});

test('leaving on purpose does not look like a dropped connection', async () => {
  const TW = load();
  const { t, room, events } = await connected(TW, [participant('u_bob', 'Bob')]);
  t.disconnect();
  assert.equal(room.disconnected, true);
  assert.equal(room.stopArg, false, 'tracks are not stopped here; the app owns them');
  room.fire('Disconnected', undefined);
  assert.equal(kinds(events, 'closed').length, 0);
  assert.equal(t.list().length, 0);
});

test('reconnecting is surfaced and state is re-announced afterwards', async () => {
  const TW = load();
  const { room, events } = await connected(TW);
  room.data.length = 0;
  room.fire('Reconnecting');
  room.fire('Reconnected');
  const st = kinds(events, 'status').map((s) => s.state);
  assert.deepEqual(st.slice(-2), ['reconnecting', 'open']);
  assert.ok(room.data.some((d) => d.topic === 'tw-state'));
});

test('speaking, quality and audio level feeds', async () => {
  const TW = load();
  const bob = participant('u_bob', 'Bob');
  bob.audioLevel = 0.7;
  const { t, room, events } = await connected(TW, [bob]);
  room.fire('ActiveSpeakersChanged', [{ identity: 'u_bob' }]);
  assert.deepEqual([...kinds(events, 'speaking')[0]], ['u_bob']);
  room.fire('ConnectionQualityChanged', 'poor', room.localParticipant);
  assert.equal(t.netQuality, 'poor');
  room.fire('ConnectionQualityChanged', 'excellent', bob);
  assert.equal(t.getPeer('u_bob').quality, 'good');
  assert.equal(t.levelOf('u_bob'), 0.7);
  assert.equal(t.levelOf('u_me'), 0.5);
});
