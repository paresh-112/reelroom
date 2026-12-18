"use client";

import type { PeerInfo } from "./signaling";
import { MAX_PEOPLE, SecureRoom, type SecureView } from "./secure";
import type { Identity } from "./crypto";
import { android, isAndroidApp, type AndroidEvent } from "./androidBridge";
import { supabaseConfigNow } from "./runtimeConfig";
import { DUCK_HOLD_MS, DUCK_LEVEL, Ducker, storedDuckStrength, type DuckStrength } from "./duck";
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
  shareAt: number; // when their share started; the newest share takes over
  interrupted: boolean; // another call took their mic or camera for now (either; older versions only send this)
  voicePaused?: boolean; // their mic is taken by a call (camera may still be live). Missing from older versions.
  camPaused?: boolean; // their camera is taken by another call
  sharingAudioOnly: boolean; // "Listen together": only sound is shared
  noVideo: boolean; // listen mode: don't send them any video
  hidden: boolean; // their app is in the background: don't send them video
  /** In another app AND their picture stopped (always on phones; on laptops only if the camera really stopped). */
  away?: boolean;
  camId: string;
  screenId: string;
  tz: string; // IANA time zone, for "11:40 pm there"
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
  shareAt: number;
  sharingAudioOnly: boolean;
  interrupted: boolean; // either of the two below
  /** On a phone call: their voice is paused, but their camera can still be live. */
  voicePaused: boolean;
  /** Another call took their camera: their picture is frozen. */
  camPaused: boolean;
  /** Their app is in the background (switched apps): their picture is frozen, show them as away. */
  away: boolean;
  /** The Android app's screen-share participant: show its screen, but no face tile. */
  screenOnly: boolean;
  /** Verified room host (signature checked against the room link). */
  host: boolean;
  tz: string;
  speaking: boolean;
  lastSpokeAt: number;
  voiceVolume: number;
  camStream: MediaStream | null;
  screenStream: MediaStream | null;
};

/** Small JSON messages between friends over the data channel (hearts, chat, drawing...). */
export type AppType = "fx" | "strike" | "nudge" | "card" | "gn" | "chat" | "draw" | "watch";
const APP_TYPES = new Set<string>(["fx", "strike", "nudge", "card", "gn", "chat", "draw", "watch"]);
const APP_MAX = 12_000; // characters per message
export type AppHandler = (payload: any, from: { id: string; name: string }) => void; // eslint-disable-line @typescript-eslint/no-explicit-any

export type CallView = {
  selfId: string;
  role: "host" | "guest";
  /** waiting: knocked, not admitted yet. in: in the call. The others end the session. */
  phase: "connecting" | "waiting" | "in" | "denied" | "kicked" | "ended" | "left";
  secure: SecureView | null;
  joined: boolean;
  online: boolean;
  signaling: "supabase" | "local" | null;
  turn: boolean;
  camOn: boolean;
  micOn: boolean;
  camWaiting: boolean; // camera wanted but none connected yet: opens by itself when one appears
  micWaiting: boolean;
  interrupted: boolean; // paused by another call (voice or camera); resumes by itself
  voicePaused: boolean; // a call has the mic: the camera keeps going, the voice comes back by itself
  camPaused: boolean; // a call has the camera
  callTip: boolean; // just back from a call: show the "answer, then come back" tip once
  // Wanted, but the browser dropped the permission while we were away: only a tap can ask for it again.
  camNeedsTap: boolean;
  micNeedsTap: boolean;
  sharing: boolean;
  sharingAudioOnly: boolean;
  listenMode: boolean; // audio only, keeps playing with the screen off
  nativeSharing: boolean; // the Android app is sharing this phone's screen/sound
  nativeVideo: boolean; // ...with video (false: sound only)
  listenPaused: boolean; // shared audio muted locally (lock-screen pause)
  facing: "user" | "environment";
  quality: Quality;
  micBoost: number; // 1 = 100%
  reelsVolume: number; // 1 = 100%
  duck: boolean; // voice priority: lower reels when someone talks
  duckStrength: DuckStrength;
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
  floor = 0; // steady sound level in their mic (noise, leaked reels): a voice must be clearly above it
  relayed = false;
  screenOnly = false; // Android app screen-share participant
  gotFirstRemote = false; // polite side waits for the first offer, which avoids start-up glare
  lastResetAt = 0;
  host = false; // verified room host
  tokens = 200; // app-message rate limit (token bucket)
  tokensAt = Date.now();
  lastNudgeAt = 0;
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
  // crypto.randomUUID only exists on https/localhost; fall back so plain-http pages don't crash.
  readonly selfId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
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
  private left = false;
  private shareAt = 0;
  // What the user asked for, kept even when no device exists yet.
  private camWanted = false;
  private micWanted = false;
  // Interruptions (a phone/WhatsApp call taking the mic or camera): get them back automatically.
  private recovering = { mic: false, cam: false };
  private recoverTry = 0;
  private recoverTimer: ReturnType<typeof setTimeout> | null = null;
  private recoverRunning = false;
  private checkTimer: ReturnType<typeof setTimeout> | null = null;
  // Listen together
  private listenAuto = false; // listen mode was switched on automatically by an audio-only share
  private listenOptOut = false; // the user turned auto listen mode off during this share
  private camWantedBeforeListen = false;
  // Camera, mic and screen changes each run one at a time, so fast taps can't leave a camera running. Separate
  // queues: a mic that hangs or fails during a phone call never holds up the camera.
  private queues: Record<"cam" | "mic" | "screen", Promise<unknown>> = {
    cam: Promise.resolve(),
    mic: Promise.resolve(),
    screen: Promise.resolve(),
  };
  private serial<T>(q: "cam" | "mic" | "screen", fn: () => Promise<T>): Promise<T> {
    const run = this.queues[q].then(fn, fn);
    this.queues[q] = run.catch(() => {});
    return run;
  }
  private backFromHidden = false;
  private callWhileHidden = false; // a call took the mic or sound while we were in the background
  private lastAway = false; // what friends were last told (see awayNow)
  // Voice priority: one glide for every player (see duck.ts).
  private ducker = new Ducker();
  private rampTimer: ReturnType<typeof setInterval> | null = null;
  private loop: ReturnType<typeof setInterval> | null = null;
  private wakeLock: { release(): Promise<void>; released?: boolean } | null = null;

  private room: SecureRoom | null = null;
  private mediaStarted = false;
  private mediaReady = false;
  private pendingPeers: PeerInfo[] | null = null;
  private opts = { cam: false, mic: false };
  private fade = 1; // goodnight: master volume factor
  private appHandlers = new Map<string, Set<AppHandler>>();
  private openHandlers = new Set<(id: string) => void>();
  private sendTokens = 200;
  private sendTokensAt = Date.now();

  constructor(
    private roomId: string,
    private name: string,
    private role: "host" | "guest",
    private ident: Identity,
    /** Most people in the room, host included (2 for couple rooms). Only the host's value matters. */
    private maxPeople = MAX_PEOPLE,
  ) {
    const saver = typeof localStorage !== "undefined" && localStorage.getItem("reelroom:quality") === "saver";
    this.view = {
      selfId: this.selfId,
      role,
      phase: "connecting",
      secure: null,
      joined: false,
      online: false,
      signaling: null,
      turn: false,
      camOn: false,
      camWaiting: false,
      micWaiting: false,
      interrupted: false,
      voicePaused: false,
      camPaused: false,
      callTip: false,
      camNeedsTap: false,
      micNeedsTap: false,
      sharingAudioOnly: false,
      listenMode: false,
      listenPaused: false,
      nativeSharing: false,
      nativeVideo: false,
      micOn: false,
      sharing: false,
      facing: "user",
      quality: saver ? "saver" : "normal",
      micBoost: LS.get("micBoost", 1),
      reelsVolume: LS.get("reelsVolume", 1),
      duck: LS.get("duck", 1) === 1, // on unless this person turned it off
      duckStrength: storedDuckStrength(),
      audioBlocked: false,
      localCam: null,
      localScreen: null,
      peers: [],
      error: null,
    };
  }

  get displayName() {
    return this.name;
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
      shareAt: m?.shareAt ?? 0,
      sharingAudioOnly: !!m?.sharingAudioOnly,
      interrupted: !!m?.interrupted,
      voicePaused: !!m?.voicePaused,
      // Older versions only say "interrupted": then treat it as the camera (the old look).
      camPaused: typeof m?.voicePaused === "boolean" ? !!m?.camPaused : !!m?.interrupted,
      // The sender decides (a laptop in another tab keeps its camera live). Versions without "away": guess from hidden.
      away: typeof m?.away === "boolean" ? m.away : !!m?.hidden && !m?.noVideo,
      screenOnly: p.screenOnly,
      host: p.host,
      tz: m?.tz ?? "",
      speaking: p.speaking,
      lastSpokeAt: p.lastVoiceAt,
      voiceVolume: p.voiceVolume,
      camStream: m ? (p.streams.get(m.camId) ?? null) : null,
      screenStream: m && m.sharing && !m.sharingAudioOnly ? (p.streams.get(m.screenId) ?? null) : null,
    };
  }

  // ---------- join / leave ----------
  /** Must be called from a click/tap so the browser allows sound. */
  async join(opts: { cam: boolean; mic: boolean }) {
    try {
      // "interactive": small output buffers. It runs the boosted mic and >100% volumes, so delay matters more than battery.
      this.ctx = new AudioContext({ latencyHint: "interactive" });
      // Without a user tap the browser may never resolve resume(): don't let joining hang on it.
      await Promise.race([this.ctx.resume(), new Promise((r) => setTimeout(r, 400))]);
      this.ctx.onstatechange = () => {
        // iOS reports "interrupted" during a phone call; Android/desktop may just "suspend".
        if (this.left || !this.ctx) return;
        if (this.ctx.state !== "running" && this.ctx.state !== "closed" && document.visibilityState === "visible")
          setTimeout(() => void this.resumeAudio(), 500);
        if (this.ctx.state === "running") this.scheduleMediaCheck(); // sound is back: the other call may be over
        else this.noteCallWhileHidden();
        this.refreshInterrupted();
      };
    } catch {
      this.ctx = null;
    }

    await this.refreshIce();
    this.opts = opts;

    // The host is in right away. A guest starts no camera or mic until the host has let them in.
    if (this.role === "host") await this.startMedia();

    this.room = new SecureRoom(this.roomId, this.selfId, this.name, this.role, this.ident, {
      onPeers: (list) => this.onPeers(list),
      onMessage: (from, msg) => this.onMessage(from, msg as Msg),
      onStatus: (online) => this.emit({ online }),
      onState: (s) => this.onSecure(s),
    }, this.maxPeople);
    this.emit({ joined: true, phase: this.role === "host" ? "in" : "connecting" });
    await this.room.join();
    this.emit({ signaling: this.room.signalingKind });

    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("pagehide", this.onPageHide);
    window.addEventListener("pageshow", this.onWake);
    window.addEventListener("focus", this.onWake);
    navigator.mediaDevices?.addEventListener?.("devicechange", this.onDeviceChange);
    if (isAndroidApp()) {
      // Keeps the app running in the background (screen off, sharing) while we're in this room.
      android.setInRoom(true);
      this.offAndroid = android.onEvent((e) => this.onAndroidEvent(e));
    }
    this.loop = setInterval(() => this.tick(), 100);
    (window as unknown as { __reelroom?: Call }).__reelroom = this; // for debugging in the browser console
    void this.keepAwake();
  }

  private async startMedia() {
    if (this.mediaStarted) return;
    this.mediaStarted = true;
    if (!hasMediaDevices()) this.emit({ error: INSECURE_MSG });
    else {
      if (this.opts.mic) await this.setMic(true);
      if (this.opts.cam) await this.setCam(true);
    }
    this.mediaReady = true;
    if (this.pendingPeers) {
      const l = this.pendingPeers;
      this.pendingPeers = null;
      this.onPeers(l);
    }
  }

  /** Security state changed: admitted, declined, removed, or the room ended. */
  private onSecure(s: SecureView) {
    if (this.left) return;
    this.syncNativeKey();
    if (s.phase === "admitted" && this.role === "guest" && !this.mediaStarted) {
      void this.startMedia().then(() => {
        if (!this.left) this.emit({ phase: "in" });
      });
    }
    if (s.phase === "denied" || s.phase === "kicked" || s.phase === "ended") {
      this.leave(s.phase);
      this.emit({ secure: s });
      return;
    }
    this.emit({ secure: s, phase: this.role === "host" || this.view.phase === "in" ? "in" : "waiting" });
  }

  // ---------- host controls (ignored for guests) ----------
  admit(key: string, remember: boolean) {
    return this.room?.admit(key, remember);
  }
  decline(key: string) {
    return this.room?.decline(key);
  }
  kick(peerId: string) {
    return this.room?.kick(peerId);
  }
  revoke(id: string) {
    this.room?.revoke(id);
  }
  allowAgain(id: string) {
    this.room?.allowAgain(id);
  }
  setLock(on: boolean) {
    this.room?.setLock(on);
  }
  setTheme(t: string) {
    this.room?.setTheme(t);
  }
  async endRoom() {
    await this.room?.endRoom();
    await new Promise((r) => setTimeout(r, 300)); // let the "ended" messages leave before we hang up
    this.leave();
  }
  debugSecure() {
    return this.room?.debug();
  }
  debugPeers() {
    return [...this.peers.values()].map((p) => ({ id: p.id, name: p.name, state: p.pc?.connectionState, host: p.host }));
  }

  leave(final: "denied" | "kicked" | "ended" | "left" = "left") {
    if (this.left) return;
    this.left = true;
    if (this.offAndroid) {
      android.stopShare(); // also while Android's permission dialogs are still open
      android.setInRoom(false);
      this.offAndroid();
      this.offAndroid = null;
    }
    if (this.recoverTimer) clearTimeout(this.recoverTimer);
    this.recoverTimer = null;
    if (this.checkTimer) clearTimeout(this.checkTimer);
    this.checkTimer = null;
    if (this.rampTimer) clearInterval(this.rampTimer);
    this.rampTimer = null;
    if (this.ctx) this.ctx.onstatechange = null;
    this.view = { ...this.view, listenMode: false };
    this.updateMediaSession();
    navigator.mediaDevices?.removeEventListener?.("devicechange", this.onDeviceChange);
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("pagehide", this.onPageHide);
    window.removeEventListener("pageshow", this.onWake);
    window.removeEventListener("focus", this.onWake);
    if (this.loop) clearInterval(this.loop);
    for (const p of this.peers.values()) this.closePeer(p);
    this.peers.clear();
    this.room?.leave();
    this.room = null;
    for (const t of [this.rawMic, this.boostedMic, this.camTrack, this.screenVideo, this.screenAudio]) t?.stop();
    this.rawMic = this.boostedMic = this.camTrack = this.screenVideo = this.screenAudio = null;
    void this.ctx?.close();
    this.ctx = null;
    void this.wakeLock?.release().catch(() => {});
    this.wakeLock = null;
    this.micGain = null;
    (window as unknown as { __reelroom?: Call }).__reelroom = undefined;
    this.emit({ joined: false, phase: final, camOn: false, micOn: false, sharing: false, localCam: null, localScreen: null });
  }

  private onPageHide = () => this.room?.leave();

  // ---------- Android app: share this phone's screen and sound ----------
  private offAndroid: (() => void) | null = null;

  /** Only inside the Android app: it joins the room as "<name>'s phone" and sends the screen + app sound. */
  private nativeEpoch = 0;
  private nativeOn = false; // from startShare until stopped / error / replaced / cancelled

  startNativeShare(withVideo: boolean) {
    const k = this.room?.roomKey();
    if (!android.canSecureShare()) {
      this.emit({ error: "Update the ReelRoom app to share your phone in this room" });
      return;
    }
    if (!k) {
      this.emit({ error: "Join the room first" });
      return;
    }
    // Loaded from /api/config when we joined the room.
    const sb = supabaseConfigNow();
    const supabaseUrl = sb?.url;
    const anonKey = sb?.anonKey;
    if (!supabaseUrl || !anonKey) {
      this.emit({ error: "Sharing from the phone needs the online room (Supabase keys aren't set up)." });
      return;
    }
    this.nativeEpoch = k.epoch;
    this.nativeOn = true;
    android.startShare({
      roomId: this.roomId,
      name: this.name,
      ownerId: this.selfId,
      withVideo,
      supabaseUrl,
      anonKey,
      iceServers: this.iceServers,
      roomKey: k.key,
      epoch: k.epoch,
    });
  }

  /** After a rekey (host removed someone) the phone's share peer needs the new key. Also after "started":
   *  a rekey can happen while Android's permission dialogs are open. */
  private syncNativeKey() {
    const k = this.room?.roomKey();
    if (!this.nativeOn || !k || k.epoch <= this.nativeEpoch) return;
    this.nativeEpoch = k.epoch;
    android.updateKey({ epoch: k.epoch, key: k.key, rm: k.rm });
  }

  stopNativeShare() {
    android.stopShare();
  }

  private onAndroidEvent(e: AndroidEvent) {
    switch (e.type) {
      case "started":
        this.emit({ nativeSharing: true, nativeVideo: e.withVideo !== false, error: null });
        this.syncNativeKey();
        break;
      case "stopped":
        this.nativeOn = false;
        this.emit({ nativeSharing: false });
        break;
      case "cancelled":
        this.nativeOn = false;
        break;
      case "replaced":
        this.nativeOn = false;
        this.emit({ nativeSharing: false, error: `${String(e.by || "A friend")} started sharing, so your share stopped.` });
        break;
      case "error":
        this.nativeOn = false;
        this.emit({ nativeSharing: false, error: String(e.message || "Couldn't share the phone screen") });
        break;
      case "leave": // "Leave" tapped in the notification
        this.leave();
        window.location.href = "/";
        break;
    }
  }

  private onVisibility = () => {
    if (document.visibilityState === "visible") {
      this.backFromHidden = true;
      this.onWake();
    } else this.callWhileHidden = false;
    this.refreshInterrupted(); // a camera paused in the background isn't "another call"
    this.broadcastMeta(); // tells friends to pause/resume sending us video, and shows us as away or back
  };

  /** Back on this page (visible again, focused, restored): get sound, camera and mic going again. */
  private onWake = () => {
    if (this.left || document.visibilityState !== "visible") return;
    void this.resumeAudio();
    void this.keepAwake();
    if (this.recovering.mic || this.recovering.cam) {
      this.recoverTry = 0;
      this.scheduleRecover(true);
    }
    this.scheduleMediaCheck();
  };

  private async keepAwake() {
    try {
      const wl = (navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<{ release(): Promise<void> }> } })
        .wakeLock;
      if (this.wakeLock?.released) this.wakeLock = null; // the browser lets go of it in the background
      if (wl && document.visibilityState === "visible" && !this.view.listenMode && !this.wakeLock)
        this.wakeLock = await wl.request("screen");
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

  /**
   * Debug: which incoming sounds play where, volumes, what we send to each friend, and the audio delay and quality
   * WebRTC measured over the next second (see audioStats). In the browser console: await __reelroom.debugAudio()
   */
  async debugAudio() {
    const peers = [...this.peers.values()];
    const before = await Promise.all(peers.map((p) => p.pc.getStats().catch(() => null)));
    await sleep(1000);
    const after = await Promise.all(peers.map((p) => p.pc.getStats().catch(() => null)));
    return peers.map((p, i) => ({
      name: p.name,
      // Each sound plays from exactly one place: its element (volume shown) or Web Audio (the gains below).
      routes: [...p.audio.values()].map(
        (r) => `${r.kind}: ${r.el.muted ? "web audio" : `element ${Math.round(r.el.volume * 100)}%`}${r.el.paused ? " (paused)" : ""}`,
      ),
      stats: audioStats(p, before[i], after[i], 1000),
      pending: p.pendingAudio.length,
      connection: p.pc.connectionState,
      relayed: p.relayed,
      hidden: !!p.meta?.hidden,
      voiceGain: p.voiceGain ? +p.voiceGain.gain.value.toFixed(2) : null,
      screenGain: p.screenGain ? +p.screenGain.gain.value.toFixed(2) : null,
      speaking: p.speaking,
      voiceFloor: +p.floor.toFixed(3),
      duckLevel: +this.ducker.value().toFixed(2),
      fade: this.fade,
      sending: Object.fromEntries(
        ROLES.filter((r) => p.senders[r]).map((r) => {
          const snd = p.senders[r]!;
          let enc: RTCRtpEncodingParameters | undefined;
          try {
            enc = snd.getParameters().encodings?.[0];
          } catch {}
          const { maxBitrate, priority, networkPriority } = enc ?? {};
          return [r, { track: snd.track ? snd.track.readyState : null, maxBitrate, priority, networkPriority }];
        }),
      ),
    }));
  }

  /** Debug: local tracks. */
  debugLocal() {
    return {
      rawMic: this.rawMic?.readyState ?? null,
      boostedMic: this.boostedMic?.readyState ?? null,
      cam: this.camTrack?.readyState ?? null,
      camMuted: this.camTrack?.muted ?? null,
      camFrames: framesOf(this.camTrack), // null: this browser can't count frames (stuck-camera check is off)
      screenVideo: this.screenVideo?.readyState ?? null,
      screenAudio: this.screenAudio?.readyState ?? null,
    };
  }

  dismissError() {
    this.emit({ error: null });
  }

  // ---------- local controls ----------
  /** timeoutMs: recovery only. During a phone call the mic can hang; give up and try again later. */
  setMic(on: boolean, timeoutMs = 0) {
    return this.serial("mic", async () => {
      if (this.left) return;
      this.micWanted = on;
      if (on && !hasMediaDevices()) return this.emit({ micOn: false, micWaiting: false, error: INSECURE_MSG });
      try {
        if (!on) this.recovering.mic = false; // the user's own tap always wins
        if (on && !this.rawMic) {
          const s = await within(navigator.mediaDevices.getUserMedia({ audio: MIC_CONSTRAINTS }), timeoutMs);
          const track = s.getAudioTracks()[0];
          if (this.left) return s.getTracks().forEach((t) => t.stop());
          if (!track) throw new Error("no mic track");
          this.rawMic = track;
          this.rawMic.onended = () => this.onMicLost(track);
          this.watchTrack(track);
          this.buildBoost();
        }
        if (this.rawMic) this.rawMic.enabled = on;
        if (this.boostedMic) this.boostedMic.enabled = on;
        const wasRecovering = this.recovering.mic;
        this.recovering.mic = false;
        this.emit({
          micOn: on && !!this.rawMic,
          micWaiting: false,
          micNeedsTap: false,
          error: wasRecovering ? this.view.error : null,
        });
      } catch (e) {
        const kind = mediaErrorKind(e);
        if (this.recovering.mic && (kind === "busy" || kind === "other")) {
          // Still in the other call: keep trying quietly.
          this.emit({ micOn: this.micWanted });
        } else {
          this.recovering.mic = false;
          if (kind !== "missing") this.micWanted = false;
          this.emit({ micOn: false, micWaiting: kind === "missing", micNeedsTap: false, error: mediaError(e, "Microphone") });
        }
      }
      this.syncAll();
      this.refreshInterrupted();
    });
  }

  /** Mic taken by a phone call, unplugged, or stuck after one. Keep the user's wish and try to get it back. */
  private onMicLost(track: MediaStreamTrack) {
    if (this.rawMic !== track) return;
    this.noteCallWhileHidden();
    track.onended = track.onmute = track.onunmute = null;
    track.stop(); // a stuck mic may still hold the device
    this.boostedMic?.stop();
    this.rawMic = this.boostedMic = null;
    this.micGain = null;
    this.emit({ micOn: this.micWanted }); // the button keeps showing the user's choice
    this.syncAll();
    if (this.micWanted) {
      this.recovering.mic = true;
      this.scheduleRecover();
    }
    this.refreshInterrupted();
  }

  private watchTrack(track: MediaStreamTrack) {
    // Muted = the OS paused it (e.g. a call). It unmutes by itself afterwards.
    track.onmute = () => {
      if (track.kind === "audio") this.noteCallWhileHidden();
      this.refreshInterrupted();
    };
    track.onunmute = () => {
      void this.resumeAudio();
      this.refreshInterrupted();
      this.scheduleMediaCheck(); // the other call may be over: check the other device too
    };
  }

  /**
   * Paused by another call, split in two: the voice (a phone call has the mic or the sound) and the camera (a video
   * call has it). Each resumes by itself; a tap-needed one isn't counted. Friends get both, plus "interrupted" (either)
   * for older versions.
   */
  private refreshInterrupted() {
    if (this.left) return;
    const voice =
      (this.micWanted && !this.view.micNeedsTap && (this.recovering.mic || !!this.rawMic?.muted)) ||
      (this.ctx?.state as string) === "interrupted";
    // Phones pause the camera while we're in another app. That isn't another call: friends see us as away instead.
    const cam =
      document.visibilityState === "visible" &&
      this.camWanted &&
      !this.view.camNeedsTap &&
      (this.recovering.cam || !!this.camTrack?.muted);
    const away = this.awayNow();
    if (voice !== this.view.voicePaused || cam !== this.view.camPaused) {
      this.lastAway = away;
      this.emit({ voicePaused: voice, camPaused: cam, interrupted: voice || cam });
      this.broadcastMeta(); // friends see "voice paused" or "on another call"
    } else if (away !== this.lastAway) {
      this.lastAway = away;
      this.broadcastMeta(); // friends see us as away, or back
    }
  }

  /**
   * In another app with our picture stopped for friends. Phones always pause the camera in the background; a laptop
   * in another tab (Chrome even switches tabs by itself when you share one) keeps it live, so only if it really stopped.
   */
  private awayNow() {
    if (typeof document === "undefined" || document.visibilityState !== "hidden" || this.view.listenMode) return false;
    const phone = typeof matchMedia === "function" && matchMedia("(hover: none) and (pointer: coarse)").matches;
    return phone || (this.camWanted && (!this.camTrack || this.camTrack.muted || this.camTrack.readyState === "ended"));
  }

  /** A call took the mic or the sound while we were in the background: say how to keep the camera on next time. */
  private noteCallWhileHidden() {
    if (document.visibilityState === "hidden") this.callWhileHidden = true;
  }

  /** The one-time tip was shown. */
  clearCallTip() {
    LS.set("callTip", 1);
    this.emit({ callTip: false });
  }

  /** Quick tries first, then every 30 s for the rest of the call, and at once whenever the page comes back. */
  private scheduleRecover(immediate = false) {
    if (this.left) return;
    if (this.recoverTimer) clearTimeout(this.recoverTimer);
    const delays = [1000, 2000, 4000, 8000, 15000, 30000];
    const delay = immediate ? 0 : delays[Math.min(this.recoverTry++, delays.length - 1)];
    this.recoverTimer = setTimeout(() => void this.recover(), delay);
  }

  private async recover() {
    this.recoverTimer = null;
    // Hidden: retried when the page is visible again. Running: that run schedules the next try itself.
    if (this.left || this.recoverRunning || document.visibilityState !== "visible") return;
    this.recoverRunning = true;
    try {
      // Phones can drop an "Allow this time" grant while we're in the background. Asking again without a tap would
      // pop up a prompt out of nowhere, so then we show "Tap to turn your camera back on" and keep checking.
      let micTap = false;
      let camTap = false;
      // Camera first, and never waiting for the mic: during a phone call the mic is the call's, the camera is free.
      const cam = (async () => {
        if (!this.recovering.cam || !this.camWanted || this.camTrack) return;
        if (await permissionGranted("camera")) await this.setCam(true, CAM_RETRY_MS);
        else camTap = true;
      })();
      const mic = (async () => {
        await this.resumeAudio();
        if (!this.recovering.mic || !this.micWanted || this.rawMic) return;
        if (await permissionGranted("microphone")) await this.setMic(true, MIC_RETRY_MS);
        else micTap = true;
      })();
      // Each try gives up on its own (timeouts above); this cap only guards against a request stuck in a queue.
      await Promise.race([Promise.all([cam, mic]), sleep(CAM_RETRY_MS + 1000)]);
      if (!this.left)
        this.emit({ micNeedsTap: micTap && this.recovering.mic, camNeedsTap: camTap && this.recovering.cam });
    } finally {
      this.recoverRunning = false;
    }
    if (this.recovering.mic || this.recovering.cam) this.scheduleRecover();
    else this.recoverTry = 0;
    this.refreshInterrupted();
  }

  /** "Tap to turn your camera back on". A tap may show the browser's permission prompt, which auto-recovery never does. */
  resumeMedia() {
    if (this.left) return;
    this.recoverTry = 0;
    void this.unlockAudio();
    const cam = this.camTrack;
    const mic = this.rawMic;
    if (cam && (cam.muted || cam.readyState === "ended")) this.onCamLost(cam);
    if (mic && this.micWanted && (mic.muted || mic.readyState === "ended")) this.onMicLost(mic);
    if (this.camWanted && !this.camTrack) void this.setCam(true);
    if (this.micWanted && !this.rawMic) void this.setMic(true);
  }

  /** Back from another app or call: give the camera and mic ~1.5 s to wake up by themselves, then check them. */
  private scheduleMediaCheck() {
    if (this.left) return;
    if (this.checkTimer) clearTimeout(this.checkTimer);
    // An ended camera is reopened right away; a paused one gets 1.5 s to come back by itself first.
    if (this.camTrack?.readyState === "ended") {
      this.onCamLost(this.camTrack);
      this.retryNow();
    }
    const track = this.camTrack;
    const frames = framesOf(track);
    this.checkTimer = setTimeout(() => {
      this.checkTimer = null;
      // Camera and mic are checked on their own queues, so a stuck mic can't hold up the camera.
      void this.serial("cam", async () => this.checkCam(track, frames));
      void this.serial("mic", async () => this.checkMic());
    }, 1500);
  }

  /** A camera that is still paused or ended, or gives no new pictures, is opened again (whatever the mic is doing). */
  private checkCam(track: MediaStreamTrack | null, framesBefore: number | null) {
    if (this.left || document.visibilityState !== "visible") return;
    const cam = this.camTrack;
    if (cam && this.camWanted) {
      const frames = framesOf(cam);
      const stuck = cam === track && !!framesBefore && frames === framesBefore; // "live" but no new pictures
      if (cam.readyState === "ended" || cam.muted || stuck) this.onCamLost(cam);
    }
    if (this.recovering.cam) this.retryNow();
  }

  /** A mic that is still paused or ended is opened again (during a phone call that keeps failing quietly). */
  private checkMic() {
    if (this.left || document.visibilityState !== "visible") return;
    const mic = this.rawMic;
    if (mic && this.micWanted && (mic.readyState === "ended" || mic.muted)) this.onMicLost(mic);
    // Back from the background after a call took the mic or the sound: a one-time tip.
    if (this.backFromHidden) {
      this.backFromHidden = false;
      const callNow = this.recovering.mic || (this.ctx?.state as string) === "interrupted";
      if ((this.callWhileHidden || callNow) && LS.get("callTip", 0) !== 1) this.emit({ callTip: true });
      this.callWhileHidden = false;
    }
    if (this.recovering.mic) this.retryNow();
  }

  private retryNow() {
    this.recoverTry = 0;
    this.scheduleRecover(true);
  }

  /** Get sound going again after an interruption: audio engine and every friend's audio. */
  private async resumeAudio() {
    if (this.left) return;
    // Friends' sound plays from their elements: start any that stopped, whatever the audio engine is doing.
    for (const p of this.peers.values()) for (const r of p.audio.values()) if (r.el.paused) r.el.play().catch(() => {});
    if (this.ctx && this.ctx.state !== "running")
      await Promise.race([this.ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 400))]);
    this.refreshInterrupted();
  }

  /** A camera or mic was plugged in or removed. */
  private onDeviceChange = async () => {
    if (this.left || !hasMediaDevices()) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      // Recovering ones go through recover(), which checks the permission first (no surprise prompts).
      if (this.camWanted && !this.camTrack && !this.recovering.cam && devices.some((d) => d.kind === "videoinput"))
        void this.setCam(true);
      if (this.micWanted && !this.rawMic && !this.recovering.mic && devices.some((d) => d.kind === "audioinput"))
        void this.setMic(true);
      if ((this.recovering.cam || this.recovering.mic) && document.visibilityState === "visible") {
        this.recoverTry = 0;
        this.scheduleRecover(true);
      }
    } catch {}
  };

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

  setCam(on: boolean, timeoutMs = 0) {
    return this.serial("cam", () => this.setCamNow(on, timeoutMs));
  }

  private async setCamNow(on: boolean, timeoutMs = 0) {
    if (this.left) return;
    this.camWanted = on;
    if (on && !hasMediaDevices()) return this.emit({ camOn: false, camWaiting: false, error: INSECURE_MSG });
    try {
      if (!on) this.recovering.cam = false; // the user's own tap always wins
      if (on && !this.camTrack) {
        const s = await within(
          navigator.mediaDevices.getUserMedia({ video: cameraConstraints(this.view.quality, this.view.facing) }),
          timeoutMs,
        );
        const track = s.getVideoTracks()[0];
        if (this.left) return track?.stop();
        if (!track) throw new Error("no camera track");
        this.camTrack = track;
        this.camTrack.contentHint = "motion";
        this.watchTrack(track);
        this.camTrack.onended = () => this.onCamLost(track);
      } else if (!on && this.camTrack) {
        // Really stop the camera (light off) to save battery, not just hide it.
        this.camTrack.stop();
        this.camTrack = null;
      }
      const wasRecovering = this.recovering.cam;
      this.recovering.cam = false;
      this.emit({
        camOn: !!this.camTrack,
        camWaiting: false,
        camNeedsTap: false,
        localCam: this.camTrack ? new MediaStream([this.camTrack]) : null,
        error: wasRecovering ? this.view.error : null,
      });
    } catch (e) {
      const kind = mediaErrorKind(e);
      if (this.recovering.cam && (kind === "busy" || kind === "other")) {
        this.emit({ camOn: this.camWanted, localCam: null }); // still in the other call: keep trying quietly
      } else {
        this.recovering.cam = false;
        if (kind !== "missing") this.camWanted = false;
        this.emit({
          camOn: false,
          camWaiting: kind === "missing",
          camNeedsTap: false,
          localCam: null,
          error: mediaError(e, "Camera"),
        });
      }
    }
    this.syncAll();
    this.refreshInterrupted();
  }

  /** Camera taken by a call, unplugged, or stuck after the background: keep the wish and try to get it back. */
  private onCamLost(track: MediaStreamTrack) {
    if (this.camTrack !== track) return;
    track.onended = track.onmute = track.onunmute = null;
    track.stop(); // a stuck camera may still hold the device
    this.camTrack = null;
    this.emit({ camOn: this.camWanted, localCam: null }); // the button keeps the user's choice
    this.syncAll();
    if (this.camWanted) {
      this.recovering.cam = true;
      this.scheduleRecover();
    }
    this.refreshInterrupted();
  }

  flipCamera() {
    return this.serial("cam", async () => {
      const facing = this.view.facing === "user" ? "environment" : "user";
      this.view = { ...this.view, facing };
      if (this.camTrack) {
        this.camTrack.stop();
        this.camTrack = null;
        await this.setCamNow(true);
      } else this.emit();
    });
  }

  private isSharing() {
    return !!(this.screenVideo || this.screenAudio);
  }

  startShare(audioOnly = false) {
    return this.serial("screen", () => this.startShareNow(audioOnly));
  }

  private async startShareNow(audioOnly: boolean) {
    if (this.left || this.isSharing()) return;
    if (!hasMediaDevices() || typeof navigator.mediaDevices.getDisplayMedia !== "function")
      return this.emit({ error: "Screen sharing works on a laptop or desktop in Chrome or Edge." });
    try {
      const s = await navigator.mediaDevices.getDisplayMedia(screenOptions(this.view.quality));
      if (this.left) return s.getTracks().forEach((t) => t.stop());
      if (audioOnly) {
        // Browsers always capture video too; drop it right away and send only the sound (~64 kbps).
        s.getVideoTracks().forEach((t) => t.stop());
        const audio = s.getAudioTracks()[0];
        if (!audio)
          return this.emit({
            error: "No sound was shared. Pick a Chrome tab (YouTube, Spotify…) and turn on “Share tab audio”.",
          });
        this.screenVideo = null;
        this.screenAudio = audio;
        this.screenAudio.onended = () => this.stopShare();
        this.shareAt = Date.now();
        this.emit({ sharing: true, sharingAudioOnly: true, localScreen: null, error: null });
        this.syncAll();
        return;
      }
      this.screenVideo = s.getVideoTracks()[0] ?? null;
      this.screenAudio = s.getAudioTracks()[0] ?? null;
      this.shareAt = Date.now();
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
    } catch (e) {
      // Pressing Cancel in the picker is normal; anything else gets a message.
      if (!(e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "AbortError")))
        this.emit({ error: "Couldn't start screen sharing. Try again." });
    }
  }

  stopShare() {
    if (!this.screenVideo && !this.screenAudio && !this.view.sharing) return;
    this.screenVideo?.stop();
    this.screenAudio?.stop();
    this.screenVideo = this.screenAudio = null;
    this.emit({ sharing: false, sharingAudioOnly: false, localScreen: null });
    this.syncAll();
  }

  // ---------- Listen together ----------
  /** Audio-only mode: no video in or out, real <audio> elements (keep playing with the screen locked). */
  async setListen(on: boolean, auto = false) {
    if (this.left || on === this.view.listenMode) return;
    if (!auto) {
      this.listenAuto = false;
      if (!on && this.anyAudioOnlyShare()) this.listenOptOut = true;
    } else this.listenAuto = on;
    if (on) {
      const wanted = this.camWanted;
      this.emit({ listenMode: true, listenPaused: false });
      await this.setCam(false); // camera off saves the most battery
      this.camWantedBeforeListen = wanted;
      void this.wakeLock?.release().catch(() => {});
      this.wakeLock = null; // let the phone lock its screen
    } else {
      this.emit({ listenMode: false, listenPaused: false });
      if (this.camWantedBeforeListen) await this.setCam(true);
      this.camWantedBeforeListen = false;
      void this.keepAwake();
    }
    this.applyVolumes();
    this.updateMediaSession();
    this.syncAll(); // peers start/stop sending us video
  }

  setListenPaused(paused: boolean) {
    this.emit({ listenPaused: paused });
    this.applyVolumes();
    this.updateMediaSession();
  }

  private anyAudioOnlyShare() {
    return [...this.peers.values()].some((p) => p.meta?.sharing && p.meta.sharingAudioOnly);
  }

  /** Switch listen mode on/off automatically when someone starts/stops an audio-only share. */
  private autoListen() {
    const audioShare = this.anyAudioOnlyShare();
    if (!audioShare) this.listenOptOut = false;
    if (audioShare && !this.view.listenMode && !this.listenOptOut) void this.setListen(true, true);
    else if (!audioShare && this.view.listenMode && this.listenAuto) void this.setListen(false, true);
    else this.updateMediaSession();
  }

  /** Lock-screen / notification controls while listening. */
  private updateMediaSession() {
    const ms = typeof navigator !== "undefined" ? navigator.mediaSession : undefined;
    if (!ms) return;
    try {
      if (!this.view.listenMode) {
        ms.metadata = null;
        ms.playbackState = "none";
        ms.setActionHandler("play", null);
        ms.setActionHandler("pause", null);
        return;
      }
      const sharer = [...this.peers.values()].find((p) => p.meta?.sharing);
      ms.metadata = new MediaMetadata({
        title: "Listening together",
        artist: sharer?.meta?.name ?? "ReelRoom",
        album: "ReelRoom",
        artwork: [{ src: "/icons/512", sizes: "512x512", type: "image/png" }],
      });
      ms.playbackState = this.view.listenPaused ? "paused" : "playing";
      ms.setActionHandler("play", () => this.setListenPaused(false));
      ms.setActionHandler("pause", () => this.setListenPaused(true));
    } catch {}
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

  /** Goodnight timer: master volume factor 0..1 for everything we play. */
  setFade(f: number) {
    this.fade = Math.min(1, Math.max(0, f));
    this.applyVolumes();
  }

  setDuck(on: boolean) {
    LS.set("duck", on ? 1 : 0);
    this.emit({ duck: on });
  }

  setDuckStrength(s: DuckStrength) {
    LS.set("duckStrength", s);
    this.emit({ duckStrength: s });
  }

  /** Voice priority: how loud reels and shared sound are right now (1 = normal, lower while someone talks). */
  duckLevel = () => this.ducker.value();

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
    this.emit({ audioBlocked: this.soundBlocked() });
  }

  /**
   * Where each friend's sound plays from, and how loud. Exactly one of the two plays it; the other is muted or at 0.
   * - Its own <audio> element, whenever it can: the browser's WebRTC playout has the least delay, and the echo
   *   canceller hears it (Chrome's doesn't hear Web Audio), so voices and reels don't echo back from a speaker.
   *   Listen mode always uses the elements: phones keep them playing with the screen locked (max 100%).
   * - Web Audio (element muted, a gain node instead) only above 100% (an element tops out there), and on iPhone/iPad,
   *   where scripts can't set an element's volume. iOS cancels echo on everything it plays anyway.
   * The element always plays, even muted: Chrome only feeds WebRTC audio into Web Audio (and the talk detector) then.
   */
  private applyVolumes() {
    const now = this.ctx?.currentTime ?? 0;
    const screenLevel = this.view.listenPaused ? 0 : this.view.reelsVolume * this.ducker.value() * this.fade;
    for (const p of this.peers.values()) {
      const voiceLevel = p.voiceVolume * this.fade;
      const voiceEl = this.playsFromElement(voiceLevel);
      const screenEl = this.playsFromElement(screenLevel);
      // Short smoothing: the voice-priority glide already moves in small steps (startRamp).
      p.voiceGain?.gain.setTargetAtTime(voiceEl ? 0 : voiceLevel, now, 0.03);
      p.screenGain?.gain.setTargetAtTime(screenEl ? 0 : screenLevel, now, 0.03);
      for (const r of p.audio.values()) {
        const fromEl = r.kind === "voice" ? voiceEl : screenEl;
        r.el.muted = !fromEl;
        if (fromEl) r.el.volume = Math.min(1, r.kind === "voice" ? voiceLevel : screenLevel);
        if (r.el.paused) r.el.play().catch(() => {});
      }
    }
  }

  private playsFromElement(level: number) {
    return this.view.listenMode || !this.ctx || (canSetVolume() && level <= 1.001);
  }

  /** Sound needs a tap: an element the browser wouldn't start, or a stopped audio engine that's playing something. */
  private soundBlocked() {
    if (document.visibilityState !== "visible" || this.peers.size === 0) return false;
    let webAudio = false;
    for (const p of this.peers.values())
      for (const r of p.audio.values()) {
        if (r.el.paused) return true;
        if (r.el.muted) webAudio = true;
      }
    return webAudio && !!this.ctx && this.ctx.state !== "running";
  }

  private tickBuf = new Float32Array(ANALYSER_SIZE);

  /** Runs 10x a second: who is talking, and lower the reels while they do (voice priority). */
  private tick() {
    if (!this.ctx) return;
    const buf = this.tickBuf;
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
      // Their mic also carries steady sound: room noise, or reels leaking from their speaker. That sets a floor which
      // falls within about a second and rises over a few. A voice must beat the floor by about 8 dB (x2.5) and a fixed
      // minimum (0.02, about -34 dBFS, as before), so leaked reels raise the bar instead of counting as talking.
      // Speech keeps dipping between words, which keeps the floor low while someone really talks.
      if (rms > Math.max(VOICE_MIN, p.floor * VOICE_OVER_FLOOR)) p.lastVoiceAt = now;
      p.floor += (rms - p.floor) * (rms < p.floor ? 0.1 : 0.03);
      const speaking = now - p.lastVoiceAt < 700;
      if (speaking !== p.speaking) {
        p.speaking = speaking;
        changed = true;
      }
      if (now - p.lastVoiceAt < DUCK_HOLD_MS) anyone = true; // hold through short pauses so it doesn't pump
    }
    const target = this.view.duck && anyone ? DUCK_LEVEL[this.view.duckStrength] : 1;
    if (this.ducker.set(target, now)) this.startRamp();
    const blocked = this.soundBlocked();
    if (blocked !== this.view.audioBlocked) this.emit({ audioBlocked: blocked });
    else if (changed) this.emit();
  }

  /** Glide the reels volume in small steps while the voice-priority level moves. */
  private startRamp() {
    this.applyVolumes();
    if (this.rampTimer) return;
    this.rampTimer = setInterval(() => {
      this.applyVolumes();
      if (!this.ducker.moving() && this.rampTimer) {
        clearInterval(this.rampTimer);
        this.rampTimer = null;
      }
    }, 40);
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
    el.muted = true; // applyVolumes (below) picks the element or Web Audio
    if (this.ctx) {
      const src = this.ctx.createMediaStreamSource(new MediaStream([track]));
      route.src = src;
      // Gains start at 0, so nothing plays twice before applyVolumes has chosen.
      if (kind === "voice") {
        if (!p.voiceGain || !p.analyser) {
          // voice -> analyser (who is talking) -> volume (only above 100% or on iOS) -> speakers
          p.analyser = Object.assign(this.ctx.createAnalyser(), { fftSize: ANALYSER_SIZE });
          p.voiceGain = this.ctx.createGain();
          p.voiceGain.gain.value = 0;
          p.analyser.connect(p.voiceGain).connect(this.ctx.destination);
        }
        src.connect(p.analyser);
      } else {
        if (!p.screenGain) {
          p.screenGain = this.ctx.createGain();
          p.screenGain.gain.value = 0;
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
  private onPeers(all: PeerInfo[]) {
    if (this.left) return;
    if (!this.mediaReady) {
      this.pendingPeers = all; // admitted, but our own camera/mic is still starting
      return;
    }
    const list = all.filter((p) => !(p.screenOnly && p.owner === this.selfId));
    const ids = new Set(list.map((p) => p.id));
    for (const info of list) {
      const peer = this.peers.get(info.id) ?? this.addPeer(info.id, info.name);
      peer.name = info.name;
      peer.screenOnly = !!info.screenOnly;
      peer.host = !!info.host;
    }
    for (const [id, p] of this.peers) {
      if (!ids.has(id)) {
        this.closePeer(p);
        this.peers.delete(id);
      }
    }
    this.autoListen(); // the person sharing audio may have left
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
    p.gotFirstRemote = false;

    // Same channel id on both sides: no glare, and the call connects even before anyone has a camera on.
    p.dc = pc.createDataChannel("meta", { negotiated: true, id: 0 });
    p.dc.onopen = () => {
      this.sendMeta(p);
      for (const fn of this.openHandlers) fn(p.id);
    };
    p.dc.onmessage = (e) => {
      if (typeof e.data !== "string" || e.data.length > APP_MAX + 200) return;
      try {
        const j = JSON.parse(e.data) as { meta?: Meta; app?: { t: string; p: unknown } };
        if (j.meta) this.handleMeta(p, j.meta);
        else if (j.app) this.handleApp(p, j.app);
      } catch {}
    };

    pc.onnegotiationneeded = async () => {
      // Both sides want to negotiate at start (shared data channel). Let only the impolite side offer first;
      // the polite side's own changes are offered once that first exchange is done (the browser re-fires
      // negotiationneeded when the connection returns to "stable").
      if (p.polite && !p.gotFirstRemote) return;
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
    }, 15000);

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
    this.room?.send(to, msg);
  }

  // ---------- app messages (hearts, chat, drawing...) ----------
  onApp(type: AppType, fn: AppHandler) {
    const set = this.appHandlers.get(type) ?? new Set();
    set.add(fn);
    this.appHandlers.set(type, set);
    return () => void set.delete(fn);
  }
  /** Called when the data channel to a friend opens (a good moment to send them state). */
  onPeerOpen(fn: (id: string) => void) {
    this.openHandlers.add(fn);
    return () => void this.openHandlers.delete(fn);
  }
  /** Send to everyone (or one friend). Small, rate-limited; returns false if it was dropped. */
  sendApp(type: AppType, payload: unknown, to?: string): boolean {
    if (!APP_TYPES.has(type) || this.left) return false;
    const text = JSON.stringify({ app: { t: type, p: payload } });
    if (text.length > APP_MAX) return false;
    const now = Date.now();
    this.sendTokens = Math.min(200, this.sendTokens + ((now - this.sendTokensAt) / 1000) * 100);
    this.sendTokensAt = now;
    if (this.sendTokens < 1) return false;
    this.sendTokens--;
    for (const p of this.peers.values()) if ((!to || p.id === to) && p.dc?.readyState === "open") p.dc.send(text);
    return true;
  }
  private handleApp(p: Peer, app: { t: string; p: unknown }) {
    const now = Date.now();
    p.tokens = Math.min(200, p.tokens + ((now - p.tokensAt) / 1000) * 100);
    p.tokensAt = now;
    if (p.tokens < 1) return; // flooding: drop
    p.tokens--;
    if (typeof app?.t !== "string" || !APP_TYPES.has(app.t)) return; // unknown types are ignored
    const set = this.appHandlers.get(app.t);
    if (!set) return;
    if (app.t === "nudge") {
      if (now - p.lastNudgeAt < 3000) return;
      p.lastNudgeAt = now;
    }
    for (const fn of set) {
      try {
        fn(app.p, { id: p.id, name: p.meta?.name ?? p.name });
      } catch (e) {
        console.warn("app handler", e);
      }
    }
  }

  private onMessage(from: string, msg: Msg) {
    let p = this.peers.get(from);
    if (!p) p = this.addPeer(from, "Friend"); // message arrived before presence did
    const peer = p;
    // Handle one message at a time per friend, in order.
    peer.queue = peer.queue
      .then(() => this.handle(peer, msg))
      .catch((e) => {
        console.warn("signal error", e);
        // A failed offer/answer (e.g. a Chrome glare bug) leaves the connection stuck: start it over.
        if (msg.t === "sdp" && this.peers.get(peer.id) === peer && Date.now() - peer.lastResetAt > 3000) {
          peer.lastResetAt = Date.now();
          this.resetPeer(peer, true);
        }
      });
  }

  private async handle(p: Peer, msg: Msg) {
    const pc = p.pc;
    if (msg.t === "sdp") {
      const offerCollision = msg.sdp.type === "offer" && (p.makingOffer || pc.signalingState !== "stable");
      p.ignoreOffer = !p.polite && offerCollision;
      if (p.ignoreOffer) return;
      await pc.setRemoteDescription(msg.sdp);
      p.gotFirstRemote = true;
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
      p.lastResetAt = Date.now();
      this.resetPeer(p, false);
    }
  }

  private handleMeta(p: Peer, meta: Meta) {
    if (p.meta && meta.v <= p.meta.v && meta.camId === p.meta.camId) return;
    const wasHidden = p.meta?.hidden;
    const wasNoVideo = p.meta?.noVideo;
    // Only one share at a time: if a friend started sharing after us, theirs takes over.
    if (
      this.isSharing() &&
      meta.sharing &&
      (meta.shareAt > this.shareAt || (meta.shareAt === this.shareAt && p.id > this.selfId))
    ) {
      queueMicrotask(() => {
        this.stopShare();
        this.emit({ error: `${meta.name} started sharing, so your share stopped.` });
      });
    }
    p.meta = meta;
    p.name = meta.name;
    const pending = p.pendingAudio;
    p.pendingAudio = [];
    for (const a of pending) this.routeAudio(p, a.track, a.streamId);
    if (wasHidden !== meta.hidden || wasNoVideo !== meta.noVideo) this.syncSenders(p);
    this.autoListen();
    this.emit();
  }

  // ---------- outgoing tracks ----------
  private myMeta(): Meta {
    return {
      v: ++this.metaVersion,
      name: this.name,
      camOn: !!this.camTrack,
      micOn: !!this.rawMic?.enabled,
      sharing: this.isSharing(),
      shareAt: this.shareAt,
      sharingAudioOnly: this.isSharing() && !this.screenVideo,
      noVideo: this.view.listenMode,
      interrupted: this.view.interrupted,
      voicePaused: this.view.voicePaused,
      camPaused: this.view.camPaused,
      hidden: typeof document !== "undefined" && document.visibilityState === "hidden",
      away: (this.lastAway = this.awayNow()),
      camId: this.camOut.id,
      screenId: this.screenOut.id,
      tz: (() => {
        try {
          return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
        } catch {
          return "";
        }
      })(),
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
      const want = isVideo && (p.meta?.hidden || p.meta?.noVideo) ? null : this.localTrack(role);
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
    // Voice wins when the connection is tight: the mic goes first (and is marked urgent on the network), then the
    // reels sound, then video. Opus keeps Chrome's default loss protection (FEC on, no DTX).
    const limits: Record<Role, RTCRtpEncodingParameters> = {
      mic: { maxBitrate: AUDIO_BITRATE.mic, priority: "high", networkPriority: "high" },
      screenAudio: { maxBitrate: AUDIO_BITRATE.screen, priority: "medium", networkPriority: "medium" },
      cam: { maxBitrate: preset.cam.maxBitrate, maxFramerate: preset.cam.frameRate },
      screenVideo: { maxBitrate: preset.screen.maxBitrate, maxFramerate: preset.screen.frameRate },
    };
    const apply = (sender: RTCRtpSender, role: Role, withPriority: boolean) => {
      const params = sender.getParameters();
      if (!params.encodings?.length) return null; // not negotiated yet; retried on "connected"
      const { priority, networkPriority, ...plain } = limits[role];
      const add = withPriority && priority ? { ...plain, priority, networkPriority } : plain;
      params.encodings[0] = { ...params.encodings[0], ...add };
      if (role === "screenVideo")
        (params as RTCRtpSendParameters & { degradationPreference?: string }).degradationPreference = "maintain-framerate";
      return sender.setParameters(params);
    };
    for (const role of ROLES) {
      const sender = p.senders[role];
      if (!sender) continue;
      try {
        // A browser that refuses priorities still gets the bitrate limits.
        void apply(sender, role, true)
          ?.catch(() => apply(sender, role, false))
          .catch(() => {});
      } catch {}
    }
  }
}

// Getting the camera or mic back after a call: give up on one try after this long (it can hang during a call).
const MIC_RETRY_MS = 4000;
const CAM_RETRY_MS = 8000; // some phones take a few seconds to open the camera

/** getUserMedia that may hang: after ms (0 = wait as long as it takes) it fails as "busy", so recovery tries again
 *  later. Tracks that arrive too late are stopped. */
function within(p: Promise<MediaStream>, ms: number): Promise<MediaStream> {
  if (!ms) return p;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      reject(new DOMException("Timed out", "AbortError"));
      p.then((s) => s.getTracks().forEach((tr) => tr.stop()), () => {});
    }, ms);
    p.then(
      (s) => {
        clearTimeout(t);
        resolve(s);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Who is talking: ~43 ms of sound per look (at 48 kHz), and how loud a voice must be (see tick()).
const ANALYSER_SIZE = 2048;
const VOICE_MIN = 0.02;
const VOICE_OVER_FLOOR = 2.5;

const INSECURE_MSG =
  "Camera, mic and screen sharing need a secure link. Open this room with https:// (your Vercel link) or on localhost. You can still watch and listen.";

function hasMediaDevices() {
  return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
}

function mediaErrorKind(e: unknown): "missing" | "blocked" | "busy" | "other" {
  const name = e instanceof DOMException ? e.name : "";
  if (isMissingDevice(e)) return "missing";
  if (name === "NotAllowedError" || name === "SecurityError") return "blocked";
  if (name === "NotReadableError" || name === "AbortError") return "busy";
  return "other";
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Audio numbers for one friend between two getStats() snapshots `ms` apart:
 * - rttMs: network round trip. Mouth-to-ear delay is roughly rttMs / 2 + jitterBufferMs + playout + ~40 ms of capture
 *   and processing.
 * - per incoming sound (voice, screen): jitterMs (network jitter), jitterBufferMs (how long each sample waited in the
 *   jitter buffer, this second), concealedPct (share of samples the receiver had to make up: choppiness), kbps.
 * - per outgoing sound (mic, screenAudio): kbps actually sent.
 */
function audioStats(p: Peer, a: RTCStatsReport | null, b: RTCStatsReport | null, ms: number) {
  if (!b) return null;
  const old = new Map<string, any>();
  a?.forEach((r: any) => old.set(r.id, r));
  const names = new Map<string, string>(); // transceiver mid -> what it carries
  for (const t of p.pc.getTransceivers()) {
    if (!t.mid) continue;
    const sent = (Object.keys(p.senders) as Role[]).find((role) => p.senders[role] === t.sender);
    if (sent === "mic" || sent === "screenAudio") names.set(`out:${t.mid}`, sent);
    const route = t.receiver.track && p.audio.get(t.receiver.track.id);
    if (route) names.set(`in:${t.mid}`, route.kind);
  }
  const r1 = (n: number, d = 0) => Math.round(n * 10 ** d) / 10 ** d;
  let rttMs: number | null = null;
  let playoutMs: number | null = null;
  const incoming: Record<string, unknown> = {};
  const outgoing: Record<string, unknown> = {};
  b.forEach((r: any) => {
    const o = old.get(r.id) ?? {};
    const d = (k: string) => (r[k] ?? 0) - (o[k] ?? 0);
    if (r.type === "candidate-pair" && r.nominated && r.state === "succeeded" && typeof r.currentRoundTripTime === "number")
      rttMs = r1(r.currentRoundTripTime * 1000);
    else if (r.type === "media-playout" && d("totalSamplesCount") > 0)
      playoutMs = r1((d("totalPlayoutDelay") / d("totalSamplesCount")) * 1000); // Chrome: delay in the speaker path
    else if (r.type === "inbound-rtp" && r.kind === "audio")
      incoming[names.get(`in:${r.mid}`) ?? `mid ${r.mid}`] = {
        jitterMs: r1((r.jitter ?? 0) * 1000),
        jitterBufferMs: d("jitterBufferEmittedCount") > 0 ? r1((d("jitterBufferDelay") / d("jitterBufferEmittedCount")) * 1000) : null,
        concealedPct: d("totalSamplesReceived") > 0 ? r1((100 * d("concealedSamples")) / d("totalSamplesReceived"), 1) : null,
        kbps: r1((d("bytesReceived") * 8) / ms, 1),
        packetsLost: r.packetsLost ?? 0,
      };
    else if (r.type === "outbound-rtp" && r.kind === "audio")
      outgoing[names.get(`out:${r.mid}`) ?? `mid ${r.mid}`] = { kbps: r1((d("bytesSent") * 8) / ms, 1) };
  });
  return { rttMs, playoutMs, incoming, outgoing };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Can scripts set an element's volume? Not on iPhone/iPad (it stays at 100%). Checked once, by trying. */
let volumeSettable: boolean | null = null;
function canSetVolume() {
  if (volumeSettable === null) {
    try {
      const a = document.createElement("audio");
      a.volume = 0.5;
      volumeSettable = Math.abs(a.volume - 0.5) < 0.01;
    } catch {
      volumeSettable = false;
    }
  }
  return volumeSettable;
}

/** True only if the browser already allows it, so auto-recovery never pops up a permission prompt. */
async function permissionGranted(name: "camera" | "microphone") {
  try {
    const r = await navigator.permissions.query({ name } as unknown as PermissionDescriptor);
    return r.state === "granted";
  } catch {
    return true; // browsers without this API: the earlier grant still applies
  }
}

/** Pictures a camera has given so far (newer Chrome has track.stats); null where the browser can't tell. */
function framesOf(t: MediaStreamTrack | null): number | null {
  try {
    const n = (t as unknown as { stats?: { totalFrames?: number } } | null)?.stats?.totalFrames;
    return typeof n === "number" ? n : null;
  } catch {
    return null;
  }
}

function isMissingDevice(e: unknown) {
  const name = e instanceof DOMException ? e.name : "";
  return name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError";
}

function mediaError(e: unknown, what: "Camera" | "Microphone") {
  const name = e instanceof DOMException ? e.name : "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return `${what} blocked. Allow ${what === "Camera" ? "camera" : "mic"} access in your browser settings, then tap the button again.`;
  if (isMissingDevice(e))
    return `No ${what.toLowerCase()} found. It will turn on by itself when one is connected.`;
  if (name === "NotReadableError" || name === "AbortError")
    return `${what} is busy in another app. Close it and tap the button again.`;
  return `${what} couldn't start. Tap the button to try again.`;
}
