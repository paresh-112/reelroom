"use client";

import { createSignaling, type PeerInfo, type Rec, type Signaling } from "./signaling";
import * as C from "./crypto";
import { lsDel, lsGet, lsSet, type Identity } from "./crypto";

/**
 * Room security that sits above signaling (see README "Security").
 *  - The room id carries the fingerprint of the host's public key, so the host cannot be impersonated.
 *  - Guests "knock" (signed presence); only the host can admit, by sending the room key wrapped for that guest.
 *  - After admission every signaling message is AES-GCM encrypted with the room key; removing someone rotates the key.
 * Nothing here is trusted from the network until a signature or an authentication tag has been checked.
 */

export const MAX_PEOPLE = 4;
/** Couple rooms are for two: the host and one partner (the Android phone-share participant doesn't count). */
export const MAX_COUPLE = 2;
const GRACE_MS = 30_000;
const PLAIN = new Set(["sdp", "ice", "meta", "reset"]);

export type DenyReason = "declined" | "locked" | "removed" | "full";
export type Phase = "connecting" | "waiting" | "admitted" | "denied" | "kicked" | "ended";
export type Knock = { key: string; name: string; id: string; ek: string };
export type SecureView = {
  role: "host" | "guest";
  phase: Phase;
  reason: DenyReason | "";
  hostPresent: boolean;
  hostName: string;
  pending: Knock[];
  trusted: { id: string; name: string }[];
  banned: { id: string; name: string }[];
  locked: boolean;
  epoch: number;
};
export type SecureHandlers = {
  onPeers: (peers: PeerInfo[]) => void;
  onMessage: (from: string, msg: { t: string; [k: string]: unknown }) => void;
  onStatus: (online: boolean) => void;
  onState: (v: SecureView) => void;
};

// ---------------------------------------------------------------- host records (trusted / banned / lock / theme)

export type HostRec = { trusted: Record<string, string>; banned: Record<string, string>; lock: boolean; theme: string };
export function loadHostRec(roomId: string): HostRec {
  try {
    const j = JSON.parse(lsGet(`host:${roomId}`) || "{}") as Partial<HostRec>;
    return { trusted: j.trusted ?? {}, banned: j.banned ?? {}, lock: !!j.lock, theme: j.theme ?? "" };
  } catch {
    return { trusted: {}, banned: {}, lock: false, theme: "" };
  }
}
export const saveHostRec = (roomId: string, r: HostRec) => lsSet(`host:${roomId}`, JSON.stringify(r));

type KeyRec = { ep: number; raw: Uint8Array; key: CryptoKey };
type Member = { name: string; ek: string; host: boolean; id?: string; ks?: string; screenOnly: boolean; owner: string };
const s = (v: unknown) => (typeof v === "string" ? v : "");
const clean = (v: unknown, d = "Friend") => (s(v).replace(/[\u0000-\u001f]/g, "").trim().slice(0, 24) || d);

export class SecureRoom {
  private sig!: Signaling;
  private cur: KeyRec | null = null;
  private prev: (KeyRec & { until: number; allow: Set<string> }) | null = null;
  private dropped = new Set<string>();
  private members = new Map<string, Member>();
  private knocks = new Map<string, Knock>();
  private decided = new Map<string, { ek: string; admit: boolean; reason?: DenyReason; at: number; tries: number }>();
  private ids = new Map<string, { id: string; name: string }>(); // host: identity of each admitted guest
  private latest: PeerInfo[] = [];
  private hostPub = "";
  private hostName = "";
  private hostPresent = false;
  private eph: { priv: CryptoKey; pub: string } | null = null;
  private knockSig = "";
  private hostSig = "";
  private rec: HostRec;
  private stash: { d: Rec; at: number } | null = null; // a key message that arrived before the host was verified
  private future: { from: string; d: Rec; at: number }[] = []; // encrypted for an epoch we don't have yet
  private closed = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private q: Promise<unknown> = Promise.resolve();
  private sq: Promise<unknown> = Promise.resolve();
  private queued = false;
  private phase: Phase = "connecting";
  private reason: DenyReason | "" = "";
  private lastPeers = "";
  private lastView = "";
  private fp: string;

  constructor(
    private roomId: string,
    private selfId: string,
    private name: string,
    readonly role: "host" | "guest",
    private ident: Identity,
    private h: SecureHandlers,
    /** Most people in the room, host included. The host enforces it when admitting. */
    private maxPeople = MAX_PEOPLE,
  ) {
    this.rec = loadHostRec(roomId);
    this.fp = C.parseRoomId(roomId)?.fp ?? "";
    this.name = clean(name, role === "host" ? "Host" : "Friend");
  }

  get signalingKind() {
    return this.sig?.kind ?? null;
  }

  // ---------------------------------------------------------------- lifecycle
  async join() {
    if (this.role === "host") {
      this.cur = await this.loadOrCreateKey();
      this.hostPub = this.ident.pub;
      this.hostSig = await C.sign(this.ident.priv, `host|${this.roomId}|${this.selfId}`);
      this.phase = "admitted";
    } else {
      this.eph = await C.ecdhPair();
      this.knockSig = await C.sign(this.ident.priv, `knock|${this.roomId}|${this.selfId}|${this.eph.pub}`);
      this.phase = "waiting";
    }
    this.sig = await createSignaling(this.roomId, { id: this.selfId, data: await this.presenceData() }, {
      onPeers: (l) => {
        this.latest = l;
        this.schedule();
      },
      onMessage: (from, d) => this.enqueue(() => this.onSignal(from, d as Rec)),
      onStatus: this.h.onStatus,
    });
    await this.sig.join();
    this.timer = setInterval(() => this.schedule(), 2500);
    this.emitState();
  }

  leave() {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.sig?.leave();
  }

  /** Terminal state for a guest: wipe keys, stop signaling. */
  private finish(phase: Phase, reason: DenyReason | "" = "") {
    this.phase = phase;
    this.reason = reason;
    this.cur = this.prev = null;
    this.leave();
    this.emitState();
  }

  private async loadOrCreateKey(): Promise<KeyRec> {
    try {
      const j = JSON.parse(lsGet(`rk:${this.roomId}`) || "null") as { ep: number; k: string } | null;
      if (j && Number.isInteger(j.ep) && j.ep > 0 && j.k) {
        const raw = C.unb64u(j.k);
        if (raw.length === 32) return { ep: j.ep, raw, key: await C.aesKey(raw) };
      }
    } catch {}
    const raw = C.rand(32);
    const k = { ep: 1, raw, key: await C.aesKey(raw) };
    this.persistKey(k);
    return k;
  }
  private persistKey(k: KeyRec) {
    lsSet(`rk:${this.roomId}`, JSON.stringify({ ep: k.ep, k: C.b64u(k.raw) }));
  }

  // ---------------------------------------------------------------- queue
  private enqueue(fn: () => Promise<void>) {
    this.q = this.q.then(fn).catch((e) => console.warn("secure", e));
  }
  private task<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.q.then(fn);
    this.q = run.catch((e) => console.warn("secure", e));
    return run;
  }
  private schedule() {
    if (this.queued || this.closed) return;
    this.queued = true;
    this.enqueue(async () => {
      this.queued = false;
      await this.process();
    });
  }

  // ---------------------------------------------------------------- presence
  private async memberFields(ek: string) {
    const cur = this.cur!;
    const blob = this.role === "host" ? { name: this.name } : { name: this.name, id: this.ident.pub, ks: this.knockSig };
    const n = await C.seal(cur.key, C.te.encode(JSON.stringify(blob)), `${this.roomId}|n|${this.selfId}|${cur.ep}`);
    return { ep: cur.ep, ap: await C.tag(cur.raw, `present|${this.selfId}|${ek}`), n: `${n.iv}.${n.ct}` };
  }
  private async presenceData(): Promise<Rec> {
    if (this.role === "host")
      return { host: true, name: this.name, id: this.ident.pub, ks: this.hostSig, ...(await this.memberFields("")) };
    if (!this.cur) return { name: this.name, id: this.ident.pub, ek: this.eph!.pub, ks: this.knockSig };
    return { ...(await this.memberFields(this.eph!.pub)), ek: this.eph!.pub };
  }
  private async publish() {
    this.sig.updatePresence(await this.presenceData());
  }

  private keyFor(ep: number, from: string): KeyRec | null {
    if (this.cur && ep === this.cur.ep) return this.cur;
    if (this.prev && ep === this.prev.ep && Date.now() < this.prev.until && this.prev.allow.has(from) && !this.dropped.has(from))
      return this.prev;
    return null;
  }

  private sigCache = new Map<string, boolean>();
  private async verifyC(pub: string, sig: string, text: string) {
    const ck = `${pub}|${sig}|${text}`;
    let r = this.sigCache.get(ck);
    if (r === undefined) {
      r = await C.verify(pub, sig, text);
      if (this.sigCache.size > 300) this.sigCache.clear();
      this.sigCache.set(ck, r);
    }
    return r;
  }

  private async classify(key: string, m: Rec) {
    const out: { host?: { name: string; pub: string }; member?: Member; knock?: Knock } = {};
    const id = s(m.id);
    if (m.host === true && id && s(m.ks)) {
      try {
        if ((await C.fpOf(C.unb64u(id))) === this.fp && (await this.verifyC(id, s(m.ks), `host|${this.roomId}|${key}`)))
          out.host = { name: clean(m.name, "Host"), pub: id };
      } catch {}
    }
    if (this.cur && typeof m.ep === "number" && s(m.ap) && s(m.n)) {
      const kr = this.keyFor(m.ep, key);
      const ek = s(m.ek);
      if (kr && C.ctEq(await C.tag(kr.raw, `present|${key}|${ek}`), s(m.ap))) {
        const [iv, ct] = s(m.n).split(".");
        const pt = iv && ct ? await C.open(kr.key, iv, ct, `${this.roomId}|n|${key}|${m.ep}`) : null;
        if (pt) {
          try {
            const b = JSON.parse(C.td.decode(pt)) as Rec;
            // screenOnly/owner (the Android app's phone-share participant) are believed only from the decrypted, authenticated blob.
            out.member = { name: clean(b.name), ek, host: !!out.host, id: s(b.id) || undefined, ks: s(b.ks) || undefined, screenOnly: b.screenOnly === true, owner: s(b.owner) };
          } catch {}
        }
      }
    }
    if (!out.member && !m.host && id && s(m.ek) && s(m.ks) && (await this.verifyC(id, s(m.ks), `knock|${this.roomId}|${key}|${s(m.ek)}`)))
      out.knock = { key, name: clean(m.name), id, ek: s(m.ek) };
    return out;
  }

  private async process() {
    if (this.closed) return;
    const now = Date.now();
    if (this.prev && now > this.prev.until) this.prev = null;
    const members = new Map<string, Member>();
    const knocks = new Map<string, Knock>();
    let host: { name: string; pub: string; key: string } | null = null;
    for (const info of this.latest) {
      const key = info.id;
      if (key === this.selfId) continue;
      for (const m of info.metas ?? []) {
        const r = await this.classify(key, m);
        if (r.host && !host) host = { ...r.host, key };
        if (r.member && !this.dropped.has(key) && !members.has(key)) members.set(key, r.member);
        if (r.knock && !knocks.has(key)) knocks.set(key, r.knock);
      }
    }
    if (this.closed) return;
    this.members = members;
    if (this.role === "guest") {
      this.hostPresent = !!host;
      if (host) {
        this.hostPub = host.pub;
        this.hostName = host.name;
        if (this.stash && now - this.stash.at < 15000) {
          const st = this.stash;
          this.stash = null;
          await this.onKey(st.d);
        }
      }
    } else {
      this.hostPresent = true;
      this.knocks = knocks;
      // Remember who each admitted guest is (needed to ban them if they are removed), after a host refresh too.
      for (const [k, m] of members)
        if (!this.ids.has(k) && m.id && m.ks && (await this.verifyC(m.id, m.ks, `knock|${this.roomId}|${k}|${m.ek}`)))
          this.ids.set(k, { id: m.id, name: m.name });
      await this.hostDecide();
      for (const [k, d] of this.decided) if (now - d.at > 60_000 && !this.latest.some((p) => p.id === k)) this.decided.delete(k);
    }
    const peers: PeerInfo[] = this.cur
      ? [...members].map(([id, m]) => ({ id, name: m.name, host: m.host, screenOnly: m.screenOnly, owner: m.owner || undefined }))
      : [];
    const pj = JSON.stringify(peers);
    if (pj !== this.lastPeers) {
      this.lastPeers = pj;
      this.h.onPeers(peers);
    }
    this.emitState();
  }

  /** Admitted people (a phone-share participant belongs to its owner, it is not a person). */
  private peopleCount() {
    return [...this.members.values()].filter((m) => !m.screenOnly).length;
  }

  /** For the Android share peer. null until we hold a key. */
  roomKey(): { epoch: number; key: string; rm: string[] } | null {
    return this.cur ? { epoch: this.cur.ep, key: C.b64u(this.cur.raw), rm: [...this.dropped] } : null;
  }

  // ---------------------------------------------------------------- host: decisions
  private async hostDecide() {
    const now = Date.now();
    const pending: Knock[] = [];
    const inflight = [...this.decided].filter(([k, d]) => d.admit && !this.members.has(k) && now - d.at < 20_000).length;
    let people = 1 + this.peopleCount() + inflight;
    for (const k of this.knocks.values()) {
      const d = this.decided.get(k.key);
      if (d && d.ek === k.ek) {
        if (!this.members.has(k.key) && now - d.at > 3000 * (d.tries + 1) && d.tries < 5) {
          d.tries++;
          if (d.admit) await this.sendKey(k.key, k.ek);
          else await this.sendDeny(k, d.reason ?? "declined");
        }
        continue;
      }
      if (this.rec.banned[k.id]) await this.deny(k, "removed");
      else if (people >= this.maxPeople) await this.deny(k, "full");
      else if (this.rec.trusted[k.id]) {
        people++;
        await this.admitKnock(k);
      } else if (this.rec.lock) await this.deny(k, "locked");
      else pending.push(k);
    }
    this.pendingList = pending;
  }
  private pendingList: Knock[] = [];

  private async sendDeny(k: { key: string; ek: string }, reason: DenyReason) {
    const sig = await C.sign(this.ident.priv, `deny|${this.roomId}|${k.key}|${reason}|${k.ek}`);
    this.sig.send(k.key, { t: "deny", reason, sig });
  }
  private async deny(k: { key: string; ek: string }, reason: DenyReason) {
    this.decided.set(k.key, { ek: k.ek, admit: false, reason, at: Date.now(), tries: 0 });
    await this.sendDeny(k, reason);
  }
  private async admitKnock(k: Knock) {
    this.decided.set(k.key, { ek: k.ek, admit: true, at: Date.now(), tries: 0 });
    this.ids.set(k.key, { id: k.id, name: k.name });
    await this.sendKey(k.key, k.ek);
  }

  /** Send the room key, wrapped for one guest and signed by the host. Also used to rekey after a removal. */
  private async sendKey(to: string, ek: string, rm: string[] = []) {
    const cur = this.cur;
    if (!cur) return;
    try {
      const eph = await C.ecdhPair();
      const wk = await C.wrapKey(eph.priv, ek, `reelroom-key|${this.roomId}|${to}|${cur.ep}`);
      const w = await C.seal(wk, C.te.encode(JSON.stringify({ k: C.b64u(cur.raw), rm })), `key|${this.roomId}|${to}|${cur.ep}`);
      const sig = await C.sign(this.ident.priv, `key|${this.roomId}|${to}|${ek}|${eph.pub}|${w.iv}|${w.ct}|${cur.ep}`);
      this.sig.send(to, { t: "key", ep: cur.ep, hek: eph.pub, iv: w.iv, wrapped: w.ct, sig });
    } catch (e) {
      console.warn("key send failed", e);
    }
  }

  // ---------------------------------------------------------------- host: public actions
  admit(key: string, remember: boolean) {
    return this.task(async () => {
      const k = this.knocks.get(key);
      if (this.role !== "host" || !k) return;
      const d = this.decided.get(key);
      if (d && d.ek === k.ek) return;
      if (1 + this.peopleCount() >= this.maxPeople) await this.deny(k, "full");
      else {
        if (remember) {
          this.rec.trusted[k.id] = k.name;
          saveHostRec(this.roomId, this.rec);
        }
        await this.admitKnock(k);
      }
      this.pendingList = this.pendingList.filter((p) => p.key !== key);
      this.emitState();
    });
  }
  decline(key: string) {
    return this.task(async () => {
      const k = this.knocks.get(key);
      if (this.role !== "host" || !k) return;
      await this.deny(k, "declined");
      this.pendingList = this.pendingList.filter((p) => p.key !== key);
      this.emitState();
    });
  }
  kick(key: string) {
    return this.task(async () => {
      const m = this.members.get(key);
      if (this.role !== "host" || !this.cur || !m || m.host) return;
      if (m.ek) {
        const sig = await C.sign(this.ident.priv, `kicked|${this.roomId}|${key}|${m.ek}`);
        this.sig.send(key, { t: "kicked", sig });
      }
      const who = this.ids.get(key);
      if (who) {
        this.rec.banned[who.id] = who.name;
        delete this.rec.trusted[who.id];
        saveHostRec(this.roomId, this.rec);
      }
      this.dropped.add(key);
      this.members.delete(key);
      // New room key: the removed person can't read anything sent from now on.
      const old = this.cur;
      const raw = C.rand(32);
      const next: KeyRec = { ep: old.ep + 1, raw, key: await C.aesKey(raw) };
      const remaining = [...this.members.keys()];
      this.prev = { ...old, until: Date.now() + GRACE_MS, allow: new Set(remaining) };
      this.cur = next;
      this.persistKey(next);
      for (const k of remaining) {
        const ek = this.members.get(k)!.ek;
        if (ek) await this.sendKey(k, ek, [key]);
      }
      await this.publish();
      await this.process();
    });
  }
  revoke(id: string) {
    if (this.role !== "host") return;
    delete this.rec.trusted[id];
    saveHostRec(this.roomId, this.rec);
    this.emitState();
  }
  allowAgain(id: string) {
    if (this.role !== "host") return;
    delete this.rec.banned[id];
    saveHostRec(this.roomId, this.rec);
    this.emitState();
  }
  setLock(on: boolean) {
    if (this.role !== "host") return;
    this.rec.lock = on;
    saveHostRec(this.roomId, this.rec);
    this.schedule();
    this.emitState();
  }
  setTheme(t: string) {
    if (this.role !== "host") return;
    this.rec.theme = t;
    saveHostRec(this.roomId, this.rec);
  }
  endRoom() {
    return this.task(async () => {
      if (this.role !== "host" || !this.cur) return;
      const sig = await C.sign(this.ident.priv, `ended|${this.roomId}|${this.cur.ep}`);
      for (const k of this.members.keys()) await this.sendNow(k, { t: "ended", sig });
      lsDel(`rk:${this.roomId}`); // the next time the host opens this link, a fresh room key is made
    });
  }

  // ---------------------------------------------------------------- messages
  send(to: string, msg: unknown) {
    this.sq = this.sq.then(() => this.sendNow(to, msg)).catch(() => {});
  }
  private async sendNow(to: string, msg: unknown) {
    const r = this.cur;
    if (!r || this.closed) return;
    const { iv, ct } = await C.seal(r.key, C.te.encode(JSON.stringify(msg)), `${this.roomId}|${this.selfId}|${to}|${r.ep}`);
    this.sig.send(to, { ep: r.ep, iv, ct });
  }

  private async onSignal(from: string, d: Rec) {
    if (!d || typeof d !== "object") return;
    if (d.t === "key") return this.onKey(d);
    if (d.t === "deny") return this.onDeny(d);
    if (d.t === "kicked") return this.onKicked(d);
    if (Number.isInteger(d.ep) && s(d.iv) && s(d.ct)) return this.onEnc(from, d, true);
  }

  // Guest side of the handshake: everything below is ignored unless the verified host signed it.
  private async onKey(d: Rec) {
    if (this.role !== "guest" || !this.eph || this.closed) return;
    const ep = d.ep as number;
    if (!Number.isInteger(ep) || ep < 1 || (this.cur && ep <= this.cur.ep)) return; // replays never move the epoch back
    if (!this.hostPub) {
      this.stash = { d, at: Date.now() };
      return;
    }
    const hek = s(d.hek), iv = s(d.iv), wrapped = s(d.wrapped);
    if (!hek || !iv || !wrapped) return;
    if (!(await C.verify(this.hostPub, s(d.sig), `key|${this.roomId}|${this.selfId}|${this.eph.pub}|${hek}|${iv}|${wrapped}|${ep}`))) return;
    try {
      const wk = await C.wrapKey(this.eph.priv, hek, `reelroom-key|${this.roomId}|${this.selfId}|${ep}`);
      const pt = await C.open(wk, iv, wrapped, `key|${this.roomId}|${this.selfId}|${ep}`);
      if (!pt) return;
      const j = JSON.parse(C.td.decode(pt)) as { k: string; rm?: string[] };
      const raw = C.unb64u(j.k);
      if (raw.length !== 32) return;
      const old = this.cur;
      const rm = Array.isArray(j.rm) ? j.rm.filter((x) => typeof x === "string") : [];
      for (const x of rm) this.dropped.add(x);
      if (old) this.prev = { ...old, until: Date.now() + GRACE_MS, allow: new Set([...this.members.keys()].filter((k) => !rm.includes(k))) };
      this.cur = { ep, raw, key: await C.aesKey(raw) };
      this.phase = "admitted";
      await this.publish();
      this.schedule();
      const f = this.future;
      this.future = [];
      for (const x of f) await this.onEnc(x.from, x.d, false);
      this.emitState();
    } catch (e) {
      console.warn("key rejected", e);
    }
  }
  private async onDeny(d: Rec) {
    const reason = s(d.reason) as DenyReason;
    if (this.role !== "guest" || this.phase !== "waiting" || !this.hostPub || !this.eph) return;
    if (!["declined", "locked", "removed", "full"].includes(reason)) return;
    if (!(await C.verify(this.hostPub, s(d.sig), `deny|${this.roomId}|${this.selfId}|${reason}|${this.eph.pub}`))) return;
    this.finish("denied", reason);
  }
  private async onKicked(d: Rec) {
    if (this.role !== "guest" || this.phase !== "admitted" || !this.hostPub || !this.eph) return;
    if (!(await C.verify(this.hostPub, s(d.sig), `kicked|${this.roomId}|${this.selfId}|${this.eph.pub}`))) return;
    this.finish("kicked", "removed");
  }

  private async onEnc(from: string, d: Rec, mayBuffer: boolean) {
    if (this.closed || this.dropped.has(from)) return;
    const ep = d.ep as number;
    const kr = this.keyFor(ep, from);
    if (!kr) {
      // Maybe the key message for a newer epoch is still being verified: keep it for a few seconds.
      if (mayBuffer && (!this.cur || ep > this.cur.ep) && this.future.length < 40) this.future.push({ from, d, at: Date.now() });
      this.future = this.future.filter((x) => Date.now() - x.at < 8000);
      return;
    }
    const pt = await C.open(kr.key, s(d.iv), s(d.ct), `${this.roomId}|${from}|${this.selfId}|${ep}`);
    if (!pt) return; // wrong key or tampered: dropped silently
    let msg: { t?: string; [k: string]: unknown };
    try {
      msg = JSON.parse(C.td.decode(pt));
    } catch {
      return;
    }
    if (msg.t === "ended") {
      if (this.role === "guest" && this.hostPub && (await C.verify(this.hostPub, s(msg.sig), `ended|${this.roomId}|${ep}`))) this.finish("ended");
    } else if (typeof msg.t === "string" && PLAIN.has(msg.t)) this.h.onMessage(from, msg as { t: string });
  }

  // ---------------------------------------------------------------- state for the UI
  private emitState() {
    const v: SecureView = {
      role: this.role,
      phase: this.phase,
      reason: this.reason,
      hostPresent: this.hostPresent,
      hostName: this.hostName,
      pending: this.role === "host" ? this.pendingList : [],
      trusted: this.role === "host" ? Object.entries(this.rec.trusted).map(([id, name]) => ({ id, name })) : [],
      banned: this.role === "host" ? Object.entries(this.rec.banned).map(([id, name]) => ({ id, name })) : [],
      locked: this.rec.lock,
      epoch: this.cur?.ep ?? 0,
    };
    const j = JSON.stringify(v);
    if (j === this.lastView) return;
    this.lastView = j;
    this.h.onState(v);
  }

  /** For tests / debugging. */
  debug() {
    return { phase: this.phase, epoch: this.cur?.ep ?? 0, members: [...this.members.keys()], dropped: [...this.dropped], knocks: [...this.knocks.keys()], hostPresent: this.hostPresent };
  }
}
