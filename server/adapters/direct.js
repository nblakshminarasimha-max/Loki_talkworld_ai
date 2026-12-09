import { signJwt } from '../security.js';

/**
 * Direct mode: no media server. Browsers connect to each other (WebRTC mesh)
 * and this server only relays signaling over a WebSocket.
 */
export class DirectAdapter {
  constructor({ cfg, hub }) {
    this.cfg = cfg;
    this.hub = hub;
    this.mode = 'direct';
    this.provider = null;
    this.capacity = cfg.meshMax;
  }

  async issue({ meeting, identity, name, role, lang, room }) {
    const ticket = signJwt(
      {
        k: 'ws',
        m: meeting.id,
        id: identity,
        n: name,
        r: role,
        l: lang,
        room,
        exp: Math.floor(Date.now() / 1000) + 120,
      },
      this.cfg.appSecret,
    );
    return { token: ticket, url: '/ws', rtc: { iceServers: this.cfg.iceServers } };
  }

  async count(room) {
    return this.hub.count(room);
  }

  async list(room) {
    return this.hub.list(room);
  }

  async mute(room, identity) {
    this.hub.sendCtl(room, identity, { type: 'mute' });
  }

  async remove(room, identity) {
    this.hub.kick(room, identity);
  }

  async endRoom(room) {
    this.hub.endRoom(room);
  }

  async sendCtl(room, identity, msg) {
    this.hub.sendCtl(room, identity, msg);
  }

  async close() {
    this.hub.close();
  }
}
