import { AccessToken, RoomServiceClient, DataPacket_Kind, TrackType } from 'livekit-server-sdk';

const TIMEOUT_MS = 8000;

function withTimeout(promise, ms = TIMEOUT_MS) {
  let t;
  const timeout = new Promise((_, reject) => {
    t = setTimeout(() => reject(Object.assign(new Error('LiveKit request timed out'), { code: 'timeout' })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}

function isNotFound(e) {
  const msg = String(e?.message || '');
  return e?.status === 404 || e?.code === 'not_found' || /not found|does not exist|no such/i.test(msg);
}

/**
 * LiveKit mode (LiveKit Cloud or a self-hosted LiveKit server).
 * The server never touches media; it signs tokens and calls the admin API.
 */
export class LiveKitAdapter {
  constructor({ cfg, client = null, timeoutMs = TIMEOUT_MS }) {
    this.cfg = cfg;
    this.timeoutMs = timeoutMs;
    this.mode = 'livekit';
    this.provider = cfg.provider;
    this.capacity = cfg.lkMaxParticipants;
    const httpUrl = cfg.livekit.url.replace(/^ws/i, 'http');
    this.client = client || new RoomServiceClient(httpUrl, cfg.livekit.apiKey, cfg.livekit.apiSecret, { requestTimeout: 8, failover: false });
  }

  async issue({ meeting, identity, name, role, lang, room }) {
    const at = new AccessToken(this.cfg.livekit.apiKey, this.cfg.livekit.apiSecret, {
      identity,
      name,
      ttl: this.cfg.tokenTtlSec,
      metadata: JSON.stringify({ lang, role }),
    });
    at.addGrant({
      room,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });
    return { token: await at.toJwt(), url: this.cfg.livekit.publicUrl, rtc: null };
  }

  t(promise) {
    return withTimeout(promise, this.timeoutMs);
  }

  /** Participants in a room. A room that does not exist yet is simply empty. */
  async list(room) {
    try {
      const ps = await this.t(this.client.listParticipants(room));
      return ps.map((p) => {
        let meta = {};
        try {
          meta = JSON.parse(p.metadata || '{}');
        } catch {
          /* ignore */
        }
        const audio = (p.tracks || []).find((t) => t.type === TrackType.AUDIO);
        const video = (p.tracks || []).find((t) => t.type === TrackType.VIDEO);
        return {
          identity: p.identity,
          name: p.name || p.identity,
          role: p.identity.startsWith('h_') ? 'host' : 'guest',
          lang: meta.lang || 'en',
          mic: Boolean(audio && !audio.muted),
          cam: Boolean(video && !video.muted),
          hand: false,
        };
      });
    } catch (e) {
      if (isNotFound(e)) return [];
      throw e;
    }
  }

  async count(room) {
    try {
      return (await this.list(room)).length;
    } catch {
      return 0; // unknown: do not block people from joining
    }
  }

  async mute(room, identity) {
    try {
      const p = await this.t(this.client.getParticipant(room, identity));
      for (const t of p.tracks || []) {
        if (t.type === TrackType.AUDIO && !t.muted) {
          await this.t(this.client.mutePublishedTrack(room, identity, t.sid, true));
        }
      }
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
    await this.sendCtl(room, identity, { type: 'mute' }).catch(() => {});
  }

  async remove(room, identity) {
    try {
      await this.t(this.client.removeParticipant(room, identity));
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
  }

  async endRoom(room) {
    await this.sendCtl(room, null, { type: 'ended' }).catch(() => {});
    try {
      await this.t(this.client.deleteRoom(room));
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
  }

  async sendCtl(room, identity, msg) {
    const data = new TextEncoder().encode(JSON.stringify(msg));
    const options = { topic: 'tw-ctl' };
    if (identity) options.destinationIdentities = [identity];
    try {
      await this.t(this.client.sendData(room, data, DataPacket_Kind.RELIABLE, options));
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
  }

  async close() {}
}
