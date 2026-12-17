"use client";

import { createClient, type RealtimeChannel } from "@supabase/supabase-js";
import { loadSupabaseConfig } from "./runtimeConfig";

/**
 * Signaling only carries the small "how do I reach you" messages (offers, answers, ICE candidates).
 * Video and audio never go through it: they flow directly between phones/laptops (or via TURN).
 */

export type Rec = Record<string, unknown>;

export type PeerInfo = {
  id: string;
  name: string;
  /** Raw presence payloads of this participant (usually one). Untrusted until the security layer verifies them. */
  metas?: Rec[];
  /** Set by the security layer: this is the room host (signature checked). */
  host?: boolean;
  /** The Android app's screen-share participant (no camera/mic, just the shared screen). */
  screenOnly?: boolean;
  /** For screenOnly: the participant whose phone is sharing. */
  owner?: string;
};

export type SelfInfo = { id: string; data: Rec };

export type SignalHandlers = {
  /** Full list of other people currently in the room (called on every change). */
  onPeers: (peers: PeerInfo[]) => void;
  /** A message addressed to us. */
  onMessage: (from: string, data: unknown) => void;
  /** Connection to the signaling service went up or down. */
  onStatus?: (online: boolean) => void;
};

export interface Signaling {
  readonly kind: "supabase" | "local";
  join(): Promise<void>;
  send(to: string, data: unknown): void;
  /** Replace what everyone sees about us (Supabase: track again; local: next heartbeat). */
  updatePresence(payload: Rec): void;
  leave(): void;
}

type Envelope = { from: string; to: string; data: unknown };

export async function createSignaling(roomId: string, self: SelfInfo, handlers: SignalHandlers): Promise<Signaling> {
  // Supabase settings come from the server (/api/config), not from the build.
  const sb = await loadSupabaseConfig();
  if (sb) return new SupabaseSignaling(sb.url, sb.anonKey, roomId, self, handlers);
  // No Supabase keys: only works between tabs of the same browser. Handy for testing.
  return new LocalSignaling(roomId, self, handlers);
}

class SupabaseSignaling implements Signaling {
  readonly kind = "supabase" as const;
  private channel: RealtimeChannel | null = null;
  private client;

  constructor(
    url: string,
    key: string,
    private roomId: string,
    private self: SelfInfo,
    private handlers: SignalHandlers,
  ) {
    this.client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      realtime: { params: { eventsPerSecond: 20 } },
    });
  }

  async join() {
    const channel = this.client.channel(`reelroom:${this.roomId}`, {
      config: { presence: { key: this.self.id }, broadcast: { self: false, ack: false } },
    });
    this.channel = channel;

    channel.on("presence", { event: "sync" }, () => {
      const state = channel.presenceState<Rec>();
      const peers: PeerInfo[] = [];
      for (const [id, metas] of Object.entries(state)) {
        if (id === this.self.id) continue;
        const m = metas[0];
        peers.push({ id, name: String(m?.name ?? "Friend"), metas, screenOnly: !!m?.screenOnly, owner: m?.owner as string | undefined });
      }
      this.handlers.onPeers(peers);
    });

    channel.on("broadcast", { event: "signal" }, ({ payload }) => {
      const msg = payload as Envelope;
      if (msg?.to === this.self.id) this.handlers.onMessage(msg.from, msg.data);
    });

    await new Promise<void>((resolve) => {
      let resolved = false;
      channel.subscribe(async (status) => {
        if (status === "SUBSCRIBED") {
          this.handlers.onStatus?.(true);
          await channel.track(this.self.data);
          this.heartbeat();
          if (!resolved) {
            resolved = true;
            resolve();
          }
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          // supabase-js rejoins on its own; we just report it.
          this.handlers.onStatus?.(false);
        }
      });
    });
  }

  /**
   * Free Supabase projects pause after a week without database activity, and Realtime alone may not
   * count. One tiny write per join keeps the project awake. Needs the table from README (optional).
   * It never stores the room id: the room link is a secret, and this table is readable with the public key.
   */
  private heartbeat() {
    void this.client
      .from("reelroom_heartbeat")
      .upsert({ room: "ping", seen_at: new Date().toISOString() })
      .then(() => {}, () => {});
  }

  send(to: string, data: unknown) {
    const payload: Envelope = { from: this.self.id, to, data };
    void this.channel?.send({ type: "broadcast", event: "signal", payload });
  }

  updatePresence(payload: Rec) {
    this.self.data = payload;
    void this.channel?.track(payload);
  }

  leave() {
    if (this.channel) {
      void this.channel.untrack();
      void this.client.removeChannel(this.channel);
      this.channel = null;
    }
  }
}

/** Same-browser fallback using BroadcastChannel, with a tiny heartbeat for presence. */
class LocalSignaling implements Signaling {
  readonly kind = "local" as const;
  private bc: BroadcastChannel | null = null;
  private seen = new Map<string, { data: Rec; json: string; at: number }>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private roomId: string,
    private self: SelfInfo,
    private handlers: SignalHandlers,
  ) {}

  async join() {
    const bc = new BroadcastChannel(`reelroom:${this.roomId}`);
    this.bc = bc;
    bc.onmessage = (ev) => {
      const m = ev.data as
        | { t: "here"; id: string; data: Rec }
        | { t: "bye"; id: string }
        | { t: "sig"; from: string; to: string; data: unknown };
      if (m.t === "here" && m.id !== this.self.id) {
        const old = this.seen.get(m.id);
        const json = JSON.stringify(m.data);
        this.seen.set(m.id, { data: m.data, json, at: Date.now() });
        if (!old || old.json !== json) {
          this.emit();
          if (!old) this.ping(); // let the newcomer see us straight away
        }
      } else if (m.t === "bye") {
        if (this.seen.delete(m.id)) this.emit();
      } else if (m.t === "sig" && m.to === this.self.id) {
        this.handlers.onMessage(m.from, m.data);
      }
    };
    this.handlers.onStatus?.(true);
    this.ping();
    this.timer = setInterval(() => {
      this.ping();
      const cutoff = Date.now() - 8000;
      let changed = false;
      for (const [id, v] of this.seen) {
        if (v.at < cutoff) {
          this.seen.delete(id);
          changed = true;
        }
      }
      if (changed) this.emit();
    }, 3000);
  }

  private ping() {
    this.bc?.postMessage({ t: "here", id: this.self.id, data: this.self.data });
  }

  updatePresence(payload: Rec) {
    this.self.data = payload;
    this.ping();
  }

  private emit() {
    this.handlers.onPeers([...this.seen].map(([id, v]) => ({ id, name: String(v.data.name ?? "Friend"), metas: [v.data] })));
  }

  send(to: string, data: unknown) {
    this.bc?.postMessage({ t: "sig", from: this.self.id, to, data });
  }

  leave() {
    if (this.timer) clearInterval(this.timer);
    this.bc?.postMessage({ t: "bye", id: this.self.id });
    this.bc?.close();
    this.bc = null;
  }
}
