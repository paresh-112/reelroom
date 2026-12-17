"use client";

import type { PeerInfo } from "./signaling";
import { MAX_PEOPLE, SecureRoom, type SecureView } from "./secure";
import type { Identity } from "./crypto";
import { android, isAndroidApp, type AndroidEvent } from "./androidBridge";
import { supabaseConfigNow } from "./runtimeConfig";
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
  interrupted: boolean; // another call took their mic/camera for now
  sharingAudioOnly: boolean; // "Listen together": only sound is shared
  noVideo: boolean; // listen mode: don't send them any video
  hidden: boolean; // their app is in the background: don't send them video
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
  interrupted: boolean;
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
  interrupted: boolean; // paused by another call; resumes by itself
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
  // Listen together
  private listenAuto = false; // listen mode was switched on automatically by an audio-only share
  private listenOptOut = false; // the user turned auto listen mode off during this share
  private camWantedBeforeListen = false;
  // Camera/mic/screen changes run one at a time, so fast taps can't leave a camera running.
  private mediaQueue: Promise<unknown> = Promise.resolve();
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mediaQueue.then(fn, fn);
    this.mediaQueue = run.catch(() => {});
    return run;
  }
  private duckFactor = 1;
  private loop: ReturnType<typeof setInterval> | null = null;
  private wakeLock: { release(): Promise<void> } | null = null;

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
      duck: LS.get("duck", 1) === 1,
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
      this.ctx = new AudioContext({ latencyHint: "playback" });
      // Without a user tap the browser may never resolve resume(): don't let joining hang on it.
      await Promise.race([this.ctx.resume(), new Promise((r) => setTimeout(r, 400))]);
      this.ctx.onstatechange = () => {
        // iOS reports "interrupted" during a phone call; Android/desktop may just "suspend".
        if (this.left || !this.ctx) return;
        if (this.ctx.state !== "running" && this.ctx.state !== "closed" && document.visibilityState === "visible")
          setTimeout(() => void this.resumeAudio(), 500);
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
    navigator.mediaDevices?.addEventListener?.("devicechange", this.onDeviceChange);
    if (isAndroidApp()) {
      // Keeps the app running in the background (screen off, sharing) while we're in this room.
      android.setInRoom(true);
      this.offAndroid = android.onEvent((e) => this.onAndroidEvent(e));
    }
    this.loop = setInterval(() => this.tick(), 200);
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
    if (this.ctx) this.ctx.onstatechange = null;
    this.view = { ...this.view, listenMode: false };
    this.updateMediaSession();
    navigator.mediaDevices?.removeEventListener?.("devicechange", this.onDeviceChange);
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("pagehide", this.onPageHide);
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
    const visible = document.visibilityState === "visible";
    if (visible) {
      void this.resumeAudio();
      void this.keepAwake();
      if (this.recovering.mic || this.recovering.cam) {
        this.recoverTry = 0;
        this.scheduleRecover(true);
      }
    }
    this.broadcastMeta(); // tells friends to pause/resume sending us video
  };

  private async keepAwake() {
    try {
      const wl = (navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<{ release(): Promise<void> }> } })
        .wakeLock;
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

  /** Debug: which incoming sounds are routed where, volumes, and what we send to each friend. */
  debugAudio() {
    return [...this.peers.values()].map((p) => ({
      name: p.name,
      routes: [...p.audio.values()].map((r) => r.kind),
      pending: p.pendingAudio.length,
      connection: p.pc.connectionState,
      relayed: p.relayed,
      hidden: !!p.meta?.hidden,
      voiceGain: p.voiceGain ? +p.voiceGain.gain.value.toFixed(2) : null,
      screenGain: p.screenGain ? +p.screenGain.gain.value.toFixed(2) : null,
      speaking: p.speaking,
      duckFactor: this.duckFactor,
      fade: this.fade,
      sending: Object.fromEntries(
        ROLES.filter((r) => p.senders[r]).map((r) => {
          const snd = p.senders[r]!;
          let maxBitrate: number | undefined;
          try {
            maxBitrate = snd.getParameters().encodings?.[0]?.maxBitrate;
          } catch {}
          return [r, { track: snd.track ? snd.track.readyState : null, maxBitrate }];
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
      screenVideo: this.screenVideo?.readyState ?? null,
      screenAudio: this.screenAudio?.readyState ?? null,
    };
  }

  dismissError() {
    this.emit({ error: null });
  }

  // ---------- local controls ----------
  setMic(on: boolean) {
    return this.serial(async () => {
      if (this.left) return;
      this.micWanted = on;
      if (on && !hasMediaDevices()) return this.emit({ micOn: false, micWaiting: false, error: INSECURE_MSG });
      try {
        if (!on) this.recovering.mic = false; // the user's own tap always wins
        if (on && !this.rawMic) {
          const s = await navigator.mediaDevices.getUserMedia({ audio: MIC_CONSTRAINTS });
          const track = s.getAudioTracks()[0];
          if (this.left) return track?.stop();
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
        this.emit({ micOn: on && !!this.rawMic, micWaiting: false, error: wasRecovering ? this.view.error : null });
      } catch (e) {
        const kind = mediaErrorKind(e);
        if (this.recovering.mic && (kind === "busy" || kind === "other")) {
          // Still in the other call: keep trying quietly.
          this.emit({ micOn: this.micWanted });
        } else {
          this.recovering.mic = false;
          if (kind !== "missing") this.micWanted = false;
          this.emit({ micOn: false, micWaiting: kind === "missing", error: mediaError(e, "Microphone") });
        }
      }
      this.syncAll();
      this.refreshInterrupted();
    });
  }

  /** Mic taken by a phone call, or unplugged. Keep the user's wish and try to get it back. */
  private onMicLost(track: MediaStreamTrack) {
    if (this.rawMic !== track) return;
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
    track.onmute = () => this.refreshInterrupted();
    track.onunmute = () => {
      void this.resumeAudio();
      this.refreshInterrupted();
    };
  }

  private refreshInterrupted() {
    if (this.left) return;
    const mic = this.micWanted && (this.recovering.mic || !!this.rawMic?.muted);
    const cam = this.camWanted && (this.recovering.cam || !!this.camTrack?.muted);
    const audio = (this.ctx?.state as string) === "interrupted";
    const now = mic || cam || audio;
    if (now !== this.view.interrupted) {
      this.emit({ interrupted: now });
      this.broadcastMeta(); // friends see "on another call"
    }
  }

  private scheduleRecover(immediate = false) {
    if (this.left) return;
    if (this.recoverTimer) clearTimeout(this.recoverTimer);
    const delays = [1000, 2000, 4000, 8000, 15000, 30000];
    if (!immediate && this.recoverTry >= delays.length) {
      // Give up quietly; one tap brings it back.
      const what = this.recovering.cam ? "camera" : "mic";
      this.recovering = { mic: false, cam: false };
      this.emit({
        micOn: !!this.rawMic?.enabled,
        camOn: !!this.camTrack,
        error: `Couldn't get the ${what} back. Tap the ${what} button to turn it on.`,
      });
      this.refreshInterrupted();
      return;
    }
    const delay = immediate ? 0 : delays[this.recoverTry++];
    this.recoverTimer = setTimeout(() => void this.recover(), delay);
  }

  private async recover() {
    this.recoverTimer = null;
    if (this.left || document.visibilityState !== "visible") return; // retried when the page is visible again
    await this.resumeAudio();
    if (this.recovering.mic && this.micWanted && !this.rawMic) {
      if (await permissionGranted("microphone")) await this.setMic(true);
      else this.recovering.mic = false; // would need a permission prompt: leave it to the user
    }
    if (this.recovering.cam && this.camWanted && !this.camTrack) {
      if (await permissionGranted("camera")) await this.setCam(true);
      else this.recovering.cam = false;
    }
    if (this.recovering.mic || this.recovering.cam) this.scheduleRecover();
    else this.recoverTry = 0;
    this.refreshInterrupted();
  }

  /** Get sound going again after an interruption: audio engine and every friend's audio. */
  private async resumeAudio() {
    if (!this.ctx || this.left) return;
    if (this.ctx.state !== "running")
      await Promise.race([this.ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 400))]);
    if (this.ctx.state === "running")
      for (const p of this.peers.values()) for (const r of p.audio.values()) if (r.el.paused) r.el.play().catch(() => {});
    this.refreshInterrupted();
  }

  /** A camera or mic was plugged in or removed. */
  private onDeviceChange = async () => {
    if (this.left || !hasMediaDevices()) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (this.camWanted && !this.camTrack && devices.some((d) => d.kind === "videoinput")) void this.setCam(true);
      if (this.micWanted && !this.rawMic && devices.some((d) => d.kind === "audioinput")) void this.setMic(true);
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

  setCam(on: boolean) {
    return this.serial(() => this.setCamNow(on));
  }

  private async setCamNow(on: boolean) {
    if (this.left) return;
    this.camWanted = on;
    if (on && !hasMediaDevices()) return this.emit({ camOn: false, camWaiting: false, error: INSECURE_MSG });
    try {
      if (!on) this.recovering.cam = false; // the user's own tap always wins
      if (on && !this.camTrack) {
        const s = await navigator.mediaDevices.getUserMedia({
          video: cameraConstraints(this.view.quality, this.view.facing),
        });
        const track = s.getVideoTracks()[0];
        if (this.left) return track?.stop();
        if (!track) throw new Error("no camera track");
        this.camTrack = track;
        this.camTrack.contentHint = "motion";
        this.watchTrack(track);
        this.camTrack.onended = () => {
          // Taken by a call or unplugged: keep the wish and try to get it back.
          if (this.camTrack !== track) return;
          this.camTrack = null;
          this.emit({ camOn: this.camWanted, localCam: null }); // button keeps the user's choice
          this.syncAll();
          if (this.camWanted) {
            this.recovering.cam = true;
            this.scheduleRecover();
          }
          this.refreshInterrupted();
        };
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
        this.emit({ camOn: false, camWaiting: kind === "missing", localCam: null, error: mediaError(e, "Camera") });
      }
    }
    this.syncAll();
    this.refreshInterrupted();
  }

  flipCamera() {
    return this.serial(async () => {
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
    return this.serial(() => this.startShareNow(audioOnly));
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
    // Listen mode (or no Web Audio): play through real <audio> elements, which phones keep playing with
    // the screen locked. Element volume tops out at 100%.
    const elements = this.view.listenMode || !this.ctx;
    const screenLevel = this.view.listenPaused ? 0 : this.view.reelsVolume * this.duckFactor * this.fade;
    for (const p of this.peers.values()) {
      p.voiceGain?.gain.setTargetAtTime(elements ? 0 : p.voiceVolume * this.fade, now, 0.05);
      p.screenGain?.gain.setTargetAtTime(elements ? 0 : screenLevel, now, 0.12);
      for (const r of p.audio.values()) {
        r.el.muted = !elements;
        r.el.volume = Math.min(1, r.kind === "voice" ? p.voiceVolume * this.fade : screenLevel);
        if (elements && r.el.paused) r.el.play().catch(() => {});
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
      el.muted = !this.view.listenMode;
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
      hidden: typeof document !== "undefined" && document.visibilityState === "hidden",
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

/** True only if the browser already allows it, so auto-recovery never pops up a permission prompt. */
async function permissionGranted(name: "camera" | "microphone") {
  try {
    const r = await navigator.permissions.query({ name } as unknown as PermissionDescriptor);
    return r.state === "granted";
  } catch {
    return true; // browsers without this API: the earlier grant still applies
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
