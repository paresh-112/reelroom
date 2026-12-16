"use client";

import { createSignaling, type PeerInfo, type Signaling } from "./signaling";
import {
  AUDIO_BITRATE,
  DEFAULT_ICE,
  MIC_CONSTRAINTS,
  PRESETS,
  cameraConstraints,
  screenOptions,
  type Quality,
} from "./media";

/**
 * The whole call, without any UI. Peer-to-peer mesh: with 3 people each phone talks to the other two
 * directly, so nothing goes through a paid media server. TURN is only used when a direct path is blocked.
 */

type Role = "mic" | "cam" | "screenVideo" | "screenAudio";
const ROLES: Role[] = ["mic", "cam", "screenVideo", "screenAudio"];

export type Meta = {
  v: number;
  name: string;
  camOn: boolean;
  micOn: boolean;
  sharing: boolean;
  hidden: boolean; // their app is in the background: don't send them video
  camId: string;
  screenId: string;
};

type Msg =
  | { t: "sdp"; sdp: RTCSessionDescriptionInit }
  | { t: "ice"; ice: RTCIceCandidateInit }
  | { t: "meta"; meta: Meta }
  | { t: "reset" };

export type PeerView = {
  id: string;
  name: string;
  connection: RTCPeerConnectionState;
  relayed: boolean;
  camOn: boolean;
  micOn: boolean;
  sharing: boolean;
  speaking: boolean;
  voiceVolume: number;
  camStream: MediaStream | null;
  screenStream: MediaStream | null;
};

export type CallView = {
  joined: boolean;
  online: boolean;
  signaling: "supabase" | "local" | null;
  turn: boolean;
  camOn: boolean;
  micOn: boolean;
  sharing: boolean;
  facing: "user" | "environment";
  quality: Quality;
  micBoost: number; // 1 = 100%
  reelsVolume: number; // 1 = 100%
  duck: boolean; // lower reels when someone talks
  audioBlocked: boolean;
  localCam: MediaStream | null;
  localScreen: MediaStream | null;
  peers: PeerView[];
  error: string | null;
};

type AudioRoute = { el: HTMLAudioElement; src?: MediaStreamAudioSourceNode; kind: "voice" | "screen" };

class Peer {
  pc!: RTCPeerConnection;
  dc!: RTCDataChannel;
  polite: boolean;
  makingOffer = false;
  ignoreOffer = false;
  senders: Partial<Record<Role, RTCRtpSender>> = {};
  queue: Promise<void> = Promise.resolve();
  streams = new Map<string, MediaStream>();
  pendingAudio: { track: MediaStreamTrack; streamId: string }[] = [];
  audio = new Map<string, AudioRoute>(); // by track id
  meta: Meta | null = null;
  name: string;
  voiceVolume = 1;
  voiceGain: GainNode | null = null;
  screenGain: GainNode | null = null;
  analyser: AnalyserNode | null = null;
  speaking = false;
  lastVoiceAt = 0;
  relayed = false;
  disconnectedTimer: ReturnType<typeof setTimeout> | null = null;
  connectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    public id: string,
    name: string,
    selfId: string,
  ) {
    this.name = name;
    this.polite = selfId < id;
  }
}

const LS = {
  get(k: string, d: number) {
    if (typeof localStorage === "undefined") return d;
    const v = Number(localStorage.getItem(`reelroom:${k}`));
    return Number.isFinite(v) && localStorage.getItem(`reelroom:${k}`) !== null ? v : d;
  },
  set(k: string, v: number | string) {
    try {
      localStorage.setItem(`reelroom:${k}`, String(v));
    } catch {}
  },
};

export class Call {
  readonly selfId = crypto.randomUUID();
  private signaling: Signaling | null = null;
  private peers = new Map<string, Peer>();
  private listeners = new Set<() => void>();
  private view: CallView;
  private iceServers: RTCIceServer[] = DEFAULT_ICE;
  private iceFetchedAt = 0;
  private metaVersion = 0;

  // Outgoing media
  private camOut = new MediaStream(); // carries mic + camera
  private screenOut = new MediaStream(); // carries screen video + screen audio
  private rawMic: MediaStreamTrack | null = null;
  private boostedMic: MediaStreamTrack | null = null;
  private micGain: GainNode | null = null;
  private camTrack: MediaStreamTrack | null = null;
  private screenVideo: MediaStreamTrack | null = null;
  private screenAudio: MediaStreamTrack | null = null;

  // Audio mixing
  private ctx: AudioContext | null = null;
  private duckFactor = 1;
  private loop: ReturnType<typeof setInterval> | null = null;
  private wakeLock: { release(): Promise<void> } | null = null;

  constructor(
    private roomId: string,
    private name: string,
  ) {
    const saver = typeof localStorage !== "undefined" && localStorage.getItem("reelroom:quality") === "saver";
    this.view = {
      joined: false,
      online: false,
      signaling: null,
      turn: false,
      camOn: false,
      micOn: false,
      sharing: false,
      facing: "user",
      quality: saver ? "saver" : "normal",
      micBoost: LS.get("micBoost", 1),
      reelsVolume: LS.get("reelsVolume", 1),
      duck: LS.get("duck", 1) === 1,
      audioBlocked: false,
      localCam: null,
      localScreen: null,
      peers: [],
      error: null,
    };
  }

  // ---------- store plumbing for React ----------
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getView = () => this.view;
  private emit(patch: Partial<CallView> = {}) {
    this.view = { ...this.view, ...patch, peers: [...this.peers.values()].map((p) => this.peerView(p)) };
    for (const fn of this.listeners) fn();
  }
  private peerView(p: Peer): PeerView {
    const m = p.meta;
    return {
      id: p.id,
      name: m?.name ?? p.name,
      connection: p.pc?.connectionState ?? "new",
      relayed: p.relayed,
      camOn: !!m?.camOn,
      micOn: !!m?.micOn,
      sharing: !!m?.sharing,
      speaking: p.speaking,
      voiceVolume: p.voiceVolume,
      camStream: m ? (p.streams.get(m.camId) ?? null) : null,
      screenStream: m && m.sharing ? (p.streams.get(m.screenId) ?? null) : null,
    };
  }

  // ---------- join / leave ----------
  /** Must be called from a click/tap so the browser allows sound. */
  async join(opts: { cam: boolean; mic: boolean }) {
    try {
      this.ctx = new AudioContext({ latencyHint: "playback" });
      await this.ctx.resume();
    } catch {
      this.ctx = null;
    }

    await this.refreshIce();

    if (opts.mic) await this.setMic(true);
    if (opts.cam) await this.setCam(true);

    this.signaling = createSignaling(this.roomId, { id: this.selfId, name: this.name }, {
      onPeers: (list) => this.onPeers(list),
      onMessage: (from, data) => this.onMessage(from, data as Msg),
      onStatus: (online) => this.emit({ online }),
    });
    this.emit({ joined: true, signaling: this.signaling.kind });
    await this.signaling.join();

    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("pagehide", this.onPageHide);
    this.loop = setInterval(() => this.tick(), 200);
    (window as unknown as { __reelroom?: Call }).__reelroom = this; // for debugging in the browser console
    void this.keepAwake();
  }

  leave() {
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("pagehide", this.onPageHide);
    if (this.loop) clearInterval(this.loop);
    for (const p of this.peers.values()) this.closePeer(p);
    this.peers.clear();
    this.signaling?.leave();
    this.signaling = null;
    for (const t of [this.rawMic, this.boostedMic, this.camTrack, this.screenVideo, this.screenAudio]) t?.stop();
    this.rawMic = this.boostedMic = this.camTrack = this.screenVideo = this.screenAudio = null;
    void this.ctx?.close();
    this.ctx = null;
    void this.wakeLock?.release().catch(() => {});
    this.wakeLock = null;
    this.emit({ joined: false, camOn: false, micOn: false, sharing: false, localCam: null, localScreen: null });
  }

  private onPageHide = () => this.signaling?.leave();

  private onVisibility = () => {
    const visible = document.visibilityState === "visible";
    if (visible) {
      void this.ctx?.resume();
      void this.keepAwake();
    }
    this.broadcastMeta(); // tells friends to pause/resume sending us video
  };

  private async keepAwake() {
    try {
      const wl = (navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<{ release(): Promise<void> }> } })
        .wakeLock;
      if (wl && document.visibilityState === "visible") this.wakeLock = await wl.request("screen");
    } catch {}
  }

  private async refreshIce() {
    try {
      const res = await fetch("/api/ice", { cache: "no-store" });
      const json = (await res.json()) as { iceServers: RTCIceServer[]; turn: boolean };
      if (json.iceServers?.length) this.iceServers = json.iceServers;
      this.iceFetchedAt = Date.now();
      this.emit({ turn: json.turn });
    } catch {
      this.iceServers = DEFAULT_ICE;
    }
  }

  /** Debug: which incoming sounds are routed where. */
  debugAudio() {
    return [...this.peers.values()].map((p) => ({
      name: p.name,
      routes: [...p.audio.values()].map((r) => r.kind),
      pending: p.pendingAudio.length,
      connection: p.pc.connectionState,
      relayed: p.relayed,
    }));
  }

  // ---------- local controls ----------
  async setMic(on: boolean) {
    try {
      if (on && !this.rawMic) {
        const s = await navigator.mediaDevices.getUserMedia({ audio: MIC_CONSTRAINTS });
        this.rawMic = s.getAudioTracks()[0];
        this.buildBoost();
      }
      if (this.rawMic) this.rawMic.enabled = on;
      if (this.boostedMic) this.boostedMic.enabled = on;
      this.emit({ micOn: on, error: null });
    } catch {
      this.emit({ micOn: false, error: "Microphone blocked. Allow mic access in your browser settings." });
    }
    this.syncAll();
  }

  private buildBoost() {
    if (!this.ctx || !this.rawMic || this.boostedMic) return;
    const src = this.ctx.createMediaStreamSource(new MediaStream([this.rawMic]));
    const gain = this.ctx.createGain();
    gain.gain.value = this.view.micBoost;
    // Limiter so a boosted voice gets louder without crackling.
    const limiter = this.ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 3;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.15;
    const dest = this.ctx.createMediaStreamDestination();
    src.connect(gain).connect(limiter).connect(dest);
    this.micGain = gain;
    this.boostedMic = dest.stream.getAudioTracks()[0];
    this.boostedMic.enabled = this.rawMic.enabled;
  }

  setMicBoost(v: number) {
    LS.set("micBoost", v);
    if (this.micGain && this.ctx) this.micGain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
    this.emit({ micBoost: v });
    this.syncAll(); // switches between the plain and the boosted mic track
  }

  async setCam(on: boolean) {
    try {
      if (on && !this.camTrack) {
        const s = await navigator.mediaDevices.getUserMedia({
          video: cameraConstraints(this.view.quality, this.view.facing),
        });
        this.camTrack = s.getVideoTracks()[0];
        this.camTrack.contentHint = "motion";
      } else if (!on && this.camTrack) {
        // Really stop the camera (light off) to save battery, not just hide it.
        this.camTrack.stop();
        this.camTrack = null;
      }
      this.emit({ camOn: !!this.camTrack, localCam: this.camTrack ? new MediaStream([this.camTrack]) : null, error: null });
    } catch {
      this.emit({ camOn: false, error: "Camera blocked. Allow camera access in your browser settings." });
    }
    this.syncAll();
  }

  async flipCamera() {
    const facing = this.view.facing === "user" ? "environment" : "user";
    this.view = { ...this.view, facing };
    if (this.camTrack) {
      this.camTrack.stop();
      this.camTrack = null;
      await this.setCam(true);
    } else this.emit();
  }

  async startShare() {
    try {
      const s = await navigator.mediaDevices.getDisplayMedia(screenOptions(this.view.quality));
      this.screenVideo = s.getVideoTracks()[0] ?? null;
      this.screenAudio = s.getAudioTracks()[0] ?? null;
      if (this.screenVideo) {
        this.screenVideo.contentHint = "motion"; // reels are video: keep them smooth
        this.screenVideo.onended = () => this.stopShare();
      }
      this.emit({
        sharing: true,
        localScreen: this.screenVideo ? new MediaStream([this.screenVideo]) : null,
        error: this.screenAudio
          ? null
          : "Sharing without sound. To share reels sound, pick a Chrome tab and turn on “Share tab audio”.",
      });
      this.syncAll();
    } catch {
      // User pressed cancel in the picker: nothing to do.
    }
  }

  stopShare() {
    this.screenVideo?.stop();
    this.screenAudio?.stop();
    this.screenVideo = this.screenAudio = null;
    this.emit({ sharing: false, localScreen: null });
    this.syncAll();
  }

  async setQuality(q: Quality) {
    LS.set("quality", q);
    this.view = { ...this.view, quality: q };
    const c = PRESETS[q];
    await this.camTrack?.applyConstraints(cameraConstraints(q, this.view.facing)).catch(() => {});
    await this.screenVideo
      ?.applyConstraints({ width: { max: c.screen.width }, height: { max: c.screen.height }, frameRate: { max: c.screen.frameRate } })
      .catch(() => {});
    for (const p of this.peers.values()) this.applyEncodings(p);
    this.emit();
  }

  // ---------- receive-side mixing ----------
  setReelsVolume(v: number) {
    LS.set("reelsVolume", v);
    this.emit({ reelsVolume: v });
    this.applyVolumes();
  }

  setDuck(on: boolean) {
    LS.set("duck", on ? 1 : 0);
    this.emit({ duck: on });
  }

  setVoiceVolume(peerId: string, v: number) {
    const p = this.peers.get(peerId);
    if (!p) return;
    p.voiceVolume = v;
    this.applyVolumes();
    this.emit();
  }

  async unlockAudio() {
    await this.ctx?.resume().catch(() => {});
    for (const p of this.peers.values()) for (const r of p.audio.values()) await r.el.play().catch(() => {});
    this.emit({ audioBlocked: this.ctx ? this.ctx.state !== "running" : false });
  }

  private applyVolumes() {
    const now = this.ctx?.currentTime ?? 0;
    for (const p of this.peers.values()) {
      p.voiceGain?.gain.setTargetAtTime(p.voiceVolume, now, 0.05);
      p.screenGain?.gain.setTargetAtTime(this.view.reelsVolume * this.duckFactor, now, 0.12);
      if (!this.ctx) {
        // No Web Audio: plain volume, max 100%.
        for (const r of p.audio.values())
          r.el.volume = Math.min(1, r.kind === "voice" ? p.voiceVolume : this.view.reelsVolume * this.duckFactor);
      }
    }
  }

  /** Runs 5x a second: who is talking, and lower the reels while they do. */
  private tick() {
    if (!this.ctx) return;
    const buf = new Float32Array(512);
    let anyone = false;
    let changed = false;
    const now = performance.now();
    for (const p of this.peers.values()) {
      if (!p.analyser || !p.meta?.micOn) {
        if (p.speaking) {
          p.speaking = false;
          changed = true;
        }
        continue;
      }
      p.analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      if (rms > 0.02) p.lastVoiceAt = now;
      const speaking = now - p.lastVoiceAt < 700;
      if (speaking !== p.speaking) {
        p.speaking = speaking;
        changed = true;
      }
      anyone ||= speaking;
    }
    const target = this.view.duck && anyone ? 0.3 : 1;
    if (target !== this.duckFactor) {
      this.duckFactor = target;
      this.applyVolumes();
    }
    const blocked = this.ctx.state !== "running" && document.visibilityState === "visible" && this.peers.size > 0;
    if (blocked !== this.view.audioBlocked) this.emit({ audioBlocked: blocked });
    else if (changed) this.emit();
  }

  private routeAudio(p: Peer, track: MediaStreamTrack, streamId: string) {
    if (p.audio.has(track.id)) return;
    const kind = !p.meta ? null : streamId === p.meta.camId ? "voice" : streamId === p.meta.screenId ? "screen" : null;
    if (!kind) {
      p.pendingAudio.push({ track, streamId });
      return;
    }
    const el = new Audio();
    el.autoplay = true;
    el.srcObject = new MediaStream([track]);
    const route: AudioRoute = { el, kind };
    if (this.ctx) {
      // Chrome only feeds WebRTC audio into Web Audio if a (muted) element is also playing it.
      el.muted = true;
      const src = this.ctx.createMediaStreamSource(new MediaStream([track]));
      route.src = src;
      if (kind === "voice") {
        if (!p.voiceGain || !p.analyser) {
          // voice -> analyser (who is talking) -> volume -> speakers
          p.analyser = Object.assign(this.ctx.createAnalyser(), { fftSize: 512 });
          p.voiceGain = this.ctx.createGain();
          p.analyser.connect(p.voiceGain).connect(this.ctx.destination);
        }
        src.connect(p.analyser);
      } else {
        if (!p.screenGain) {
          p.screenGain = this.ctx.createGain();
          p.screenGain.connect(this.ctx.destination);
        }
        src.connect(p.screenGain);
      }
    }
    el.play().catch(() => this.emit({ audioBlocked: true }));
    p.audio.set(track.id, route);
    this.applyVolumes();
  }

  // ---------- peers ----------
  private onPeers(list: PeerInfo[]) {
    const ids = new Set(list.map((p) => p.id));
    for (const info of list) {
      const p = this.peers.get(info.id);
      if (p) p.name = info.name;
      else this.addPeer(info.id, info.name);
    }
    for (const [id, p] of this.peers) {
      if (!ids.has(id)) {
        this.closePeer(p);
        this.peers.delete(id);
      }
    }
    this.emit();
  }

  private addPeer(id: string, name: string) {
    const p = new Peer(id, name, this.selfId);
    this.peers.set(id, p);
    this.setupPc(p);
    return p;
  }

  private setupPc(p: Peer) {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers, bundlePolicy: "max-bundle" });
    p.pc = pc;
    p.senders = {};
    p.makingOffer = p.ignoreOffer = false;

    // Same channel id on both sides: no glare, and the call connects even before anyone has a camera on.
    p.dc = pc.createDataChannel("meta", { negotiated: true, id: 0 });
    p.dc.onopen = () => this.sendMeta(p);
    p.dc.onmessage = (e) => {
      try {
        this.handleMeta(p, (JSON.parse(e.data) as { meta: Meta }).meta);
      } catch {}
    };

    pc.onnegotiationneeded = async () => {
      try {
        p.makingOffer = true;
        await pc.setLocalDescription();
        this.send(p.id, { t: "sdp", sdp: pc.localDescription!.toJSON() });
      } catch (e) {
        console.warn("offer failed", e);
      } finally {
        p.makingOffer = false;
      }
    };

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) this.send(p.id, { t: "ice", ice: candidate.toJSON() });
    };

    pc.ontrack = (ev) => {
      const stream = ev.streams[0];
      if (!stream) return;
      p.streams.set(stream.id, stream);
      if (ev.track.kind === "audio") this.routeAudio(p, ev.track, stream.id);
      ev.track.onunmute = () => this.emit();
      this.emit();
    };

    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      if (s === "connected") {
        if (p.connectTimer) clearTimeout(p.connectTimer);
        if (p.disconnectedTimer) clearTimeout(p.disconnectedTimer);
        this.applyEncodings(p);
        void this.detectRelay(p);
      } else if (s === "disconnected") {
        // Wi-Fi to mobile data switch etc. Give it a few seconds, then try a new path.
        p.disconnectedTimer = setTimeout(() => this.restartIce(p), 5000);
      } else if (s === "failed") {
        this.restartIce(p);
      }
      this.emit();
    };

    // If we never connect (lost message, odd network), start this connection over.
    p.connectTimer = setTimeout(() => {
      if (pc.connectionState !== "connected" && this.peers.get(p.id) === p && !p.polite) this.resetPeer(p, true);
    }, 20000);

    this.syncSenders(p);
  }

  private async restartIce(p: Peer) {
    if (p.pc.connectionState === "connected") return;
    if (Date.now() - this.iceFetchedAt > 12 * 3600_000) {
      await this.refreshIce();
      p.pc.setConfiguration({ iceServers: this.iceServers, bundlePolicy: "max-bundle" });
    }
    p.pc.restartIce();
  }

  private resetPeer(p: Peer, tellThem: boolean) {
    this.closePc(p);
    p.streams.clear();
    p.pendingAudio = [];
    if (tellThem) this.send(p.id, { t: "reset" });
    this.setupPc(p);
    this.emit();
  }

  private closePc(p: Peer) {
    if (p.connectTimer) clearTimeout(p.connectTimer);
    if (p.disconnectedTimer) clearTimeout(p.disconnectedTimer);
    for (const r of p.audio.values()) {
      r.src?.disconnect();
      r.el.srcObject = null;
    }
    p.audio.clear();
    p.voiceGain?.disconnect();
    p.screenGain?.disconnect();
    p.analyser?.disconnect();
    p.voiceGain = p.screenGain = p.analyser = null;
    p.pc?.close();
  }

  private closePeer(p: Peer) {
    this.closePc(p);
  }

  private async detectRelay(p: Peer) {
    try {
      const stats = await p.pc.getStats();
      let relayed = false;
      stats.forEach((r) => {
        if (r.type === "candidate-pair" && r.nominated && r.state === "succeeded") {
          const local = stats.get(r.localCandidateId);
          if (local?.candidateType === "relay") relayed = true;
        }
      });
      if (p.relayed !== relayed) {
        p.relayed = relayed;
        this.applyEncodings(p); // relayed: use data-saver bitrates so the free relay quota lasts
      }
      this.emit();
    } catch {}
  }

  private send(to: string, msg: Msg) {
    this.signaling?.send(to, msg);
  }

  private onMessage(from: string, msg: Msg) {
    let p = this.peers.get(from);
    if (!p) p = this.addPeer(from, "Friend"); // message arrived before presence did
    const peer = p;
    // Handle one message at a time per friend, in order.
    peer.queue = peer.queue.then(() => this.handle(peer, msg)).catch((e) => console.warn("signal error", e));
  }

  private async handle(p: Peer, msg: Msg) {
    const pc = p.pc;
    if (msg.t === "sdp") {
      const offerCollision = msg.sdp.type === "offer" && (p.makingOffer || pc.signalingState !== "stable");
      p.ignoreOffer = !p.polite && offerCollision;
      if (p.ignoreOffer) return;
      await pc.setRemoteDescription(msg.sdp);
      if (msg.sdp.type === "offer") {
        await pc.setLocalDescription();
        this.send(p.id, { t: "sdp", sdp: pc.localDescription!.toJSON() });
      }
      this.applyEncodings(p); // new tracks only get their bitrate limits once negotiated
    } else if (msg.t === "ice") {
      try {
        await pc.addIceCandidate(msg.ice);
      } catch (e) {
        if (!p.ignoreOffer) console.warn("ice failed", e);
      }
    } else if (msg.t === "meta") {
      this.handleMeta(p, msg.meta);
    } else if (msg.t === "reset") {
      this.resetPeer(p, false);
    }
  }

  private handleMeta(p: Peer, meta: Meta) {
    if (p.meta && meta.v <= p.meta.v && meta.camId === p.meta.camId) return;
    const wasHidden = p.meta?.hidden;
    p.meta = meta;
    p.name = meta.name;
    const pending = p.pendingAudio;
    p.pendingAudio = [];
    for (const a of pending) this.routeAudio(p, a.track, a.streamId);
    if (wasHidden !== meta.hidden) this.syncSenders(p);
    this.emit();
  }

  // ---------- outgoing tracks ----------
  private myMeta(): Meta {
    return {
      v: ++this.metaVersion,
      name: this.name,
      camOn: !!this.camTrack,
      micOn: !!this.rawMic?.enabled,
      sharing: !!this.screenVideo,
      hidden: typeof document !== "undefined" && document.visibilityState === "hidden",
      camId: this.camOut.id,
      screenId: this.screenOut.id,
    };
  }

  private sendMeta(p: Peer, meta = this.myMeta()) {
    if (p.dc?.readyState === "open") p.dc.send(JSON.stringify({ meta }));
    else this.send(p.id, { t: "meta", meta });
  }

  private broadcastMeta() {
    const meta = this.myMeta();
    for (const p of this.peers.values()) this.sendMeta(p, meta);
  }

  private localTrack(role: Role): MediaStreamTrack | null {
    switch (role) {
      case "mic":
        // Plain mic at 100% (cheapest); boosted copy only when the slider is above 100%.
        return this.view.micBoost > 1.01 && this.boostedMic ? this.boostedMic : this.rawMic;
      case "cam":
        return this.camTrack;
      case "screenVideo":
        return this.screenVideo;
      case "screenAudio":
        return this.screenAudio;
    }
  }

  private syncAll() {
    for (const p of this.peers.values()) this.syncSenders(p);
    this.broadcastMeta();
  }

  private syncSenders(p: Peer) {
    if (!p.pc || p.pc.signalingState === "closed") return;
    for (const role of ROLES) {
      const isVideo = role === "cam" || role === "screenVideo";
      // Friend's app is in the background: stop sending them video, keep the sound.
      const want = isVideo && p.meta?.hidden ? null : this.localTrack(role);
      const sender = p.senders[role];
      const stream = role === "mic" || role === "cam" ? this.camOut : this.screenOut;
      if (sender) {
        if (sender.track !== want) void sender.replaceTrack(want).catch(() => {});
      } else if (want) {
        p.senders[role] = p.pc.addTrack(want, stream);
      }
    }
    this.applyEncodings(p);
  }

  private applyEncodings(p: Peer) {
    // Through the free backup relay, always send at data-saver quality to stay inside its monthly quota.
    const preset = PRESETS[p.relayed ? "saver" : this.view.quality];
    const limits: Record<Role, { maxBitrate: number; maxFramerate?: number }> = {
      mic: { maxBitrate: AUDIO_BITRATE.mic },
      screenAudio: { maxBitrate: AUDIO_BITRATE.screen },
      cam: { maxBitrate: preset.cam.maxBitrate, maxFramerate: preset.cam.frameRate },
      screenVideo: { maxBitrate: preset.screen.maxBitrate, maxFramerate: preset.screen.frameRate },
    };
    for (const role of ROLES) {
      const sender = p.senders[role];
      if (!sender) continue;
      try {
        const params = sender.getParameters();
        if (!params.encodings?.length) continue; // not negotiated yet; retried on "connected"
        params.encodings[0] = { ...params.encodings[0], ...limits[role] };
        if (role === "screenVideo")
          (params as RTCRtpSendParameters & { degradationPreference?: string }).degradationPreference = "maintain-framerate";
        void sender.setParameters(params).catch(() => {});
      } catch {}
    }
  }
}
