"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { Call, type CallView, type PeerView } from "@/lib/call";
import { canShareScreen } from "@/lib/media";
import { android, isAndroidApp } from "@/lib/androidBridge";
import { ANDROID_APP_ON } from "@/lib/features";
import { hasCrypto, loadIdentity, lsGet, lsSet, parseRoomId, type Identity } from "@/lib/crypto";
import { MAX_COUPLE, MAX_PEOPLE, loadHostRec, saveHostRec } from "@/lib/secure";
import { COLORS, DrawStore } from "@/lib/draw";
import { Video } from "./Video";
import { Icon } from "./Icon";
import { DrawBar, DrawCanvas, saveBoardPng, type Pen } from "./Draw";
import {
  CardsPanel,
  ChatPanel,
  ConfirmButton,
  FloatingHearts,
  GoodnightOverlay,
  GoodnightPanel,
  KnockBanner,
  PeoplePanel,
  PhotoPanel,
  Toasts,
  thereTime,
  useCards,
  useChat,
  useGoodnight,
  useNow,
  useNudge,
  useToasts,
} from "./Extras";
import { AnimPanel, FxSettings, StrikeLayer, StrikeNotes, StrikeTray, useStrikes } from "./Strikes";
import { useWatch, WatchSheet, WatchStage } from "./Watch";
import { LEGACY_FX } from "@/lib/strikes";
import type { DuckStrength } from "@/lib/duck";

export type Theme = "couple" | "friends";
type Boot = { kind: "insecure" } | { kind: "ready"; role: "host" | "guest"; ident: Identity; theme: Theme };
type Panel = null | "more" | "mixer" | "people" | "cards" | "chat" | "goodnight" | "board" | "photo" | "tray" | "anim" | "fx" | "watch" | "getapp";

const themeClass = (t: Theme) => (t === "couple" ? "theme-couple" : "");

export function Room({ roomId }: { roomId: string }) {
  const [boot, setBoot] = useState<Boot | null>(null);
  const [call, setCall] = useState<Call | null>(null);
  const callRef = useRef<Call | null>(null);
  callRef.current = call;

  // Who am I here? The host key of this device either matches the fingerprint in the room id (host) or not (guest).
  useEffect(() => {
    let live = true;
    (async () => {
      if (!hasCrypto()) return live && setBoot({ kind: "insecure" });
      const fp = parseRoomId(roomId)?.fp;
      const hostId = await loadIdentity("hostkey", false);
      const isHost = !!hostId && hostId.fp === fp;
      const ident = isHost ? hostId! : (await loadIdentity("guestkey", true))!;
      const t = new URLSearchParams(window.location.search).get("t");
      let theme: Theme = t === "couple" ? "couple" : t === "friends" ? "friends" : "friends";
      if (isHost) {
        const rec = loadHostRec(roomId);
        if (t === "couple" || t === "friends") saveHostRec(roomId, { ...rec, theme: t });
        else if (rec.theme === "couple") theme = "couple";
      }
      if (live) setBoot({ kind: "ready", role: isHost ? "host" : "guest", ident, theme });
    })().catch(() => live && setBoot({ kind: "insecure" }));
    return () => {
      live = false;
    };
  }, [roomId]);

  // Leave when this screen goes away. Deferred so React's dev-mode double mount doesn't hang up the call.
  const pendingLeave = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (pendingLeave.current) clearTimeout(pendingLeave.current);
    return () => {
      pendingLeave.current = setTimeout(() => callRef.current?.leave(), 0);
    };
  }, []);

  if (!boot)
    return (
      <main className="center">
        <p className="hint">Opening the room…</p>
      </main>
    );
  if (boot.kind === "insecure")
    return (
      <main className="center">
        <div className="card" role="alert">
          <h1>Open the secure (https) link</h1>
          <p className="lead">
            Private rooms need a secure page (https://, or localhost) so the room can be locked with encryption. This page was opened
            over plain http, so it can&apos;t start.
          </p>
          <a className="primary big" href="/">
            Back to ReelRoom
          </a>
        </div>
      </main>
    );
  if (!call) return <Lobby roomId={roomId} role={boot.role} ident={boot.ident} theme={boot.theme} onStart={setCall} />;
  return <Gate call={call} roomId={roomId} theme={boot.theme} />;
}

// ---------------------------------------------------------------- lobby

function Lobby({
  roomId,
  role,
  ident,
  theme,
  onStart,
}: {
  roomId: string;
  role: "host" | "guest";
  ident: Identity;
  theme: Theme;
  onStart: (c: Call) => void;
}) {
  const [name, setName] = useState("");
  const [cam, setCam] = useState(true);
  const [mic, setMic] = useState(true);
  const [busy, setBusy] = useState(false);
  const [needName, setNeedName] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const couple = theme === "couple";
  const slug = parseRoomId(roomId)?.slug ?? roomId;

  useEffect(() => {
    setName(lsGet("name") ?? "");
  }, []);

  async function go(e: React.FormEvent) {
    e.preventDefault();
    // In a couple room "Friend" and "Host" feel cold: ask for a real name first.
    if (couple && !name.trim()) {
      setNeedName(true);
      nameRef.current?.focus();
      return;
    }
    const n = name.trim().slice(0, 24) || (role === "host" ? "Host" : "Friend");
    lsSet("name", n);
    setBusy(true);
    const c = new Call(roomId, n, role, ident, couple ? MAX_COUPLE : MAX_PEOPLE);
    try {
      if (role === "guest") {
        onStart(c); // show the waiting screen straight away; camera and mic start only after the host admits us
        await c.join({ cam, mic });
      } else {
        await c.join({ cam, mic });
        onStart(c);
      }
    } catch (err) {
      console.warn("join failed", err);
      c.leave();
      setBusy(false);
    }
  }

  return (
    <main className={`center ${themeClass(theme)}`}>
      <form className="card" onSubmit={go}>
        {couple && <div className="lobby-heart" aria-hidden="true">💞</div>}
        <h1>
          {role === "host" ? "👑 Your room" : couple ? "Someone special is waiting 💗" : "Join the room"} <span className="code">{slug}</span>
        </h1>
        {role === "guest" && <p className="lead">The host has to let you in. Your camera and mic only start once you&apos;re admitted.</p>}
        <label className="field">
          {couple ? "What should they call you?" : "Your name"}
          <input
            ref={nameRef}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (e.target.value.trim()) setNeedName(false);
            }}
            maxLength={24}
            placeholder={couple ? "Your name or nickname" : "Name"}
            aria-invalid={needName || undefined}
            aria-describedby={needName ? "name-need" : undefined}
            className={needName ? "invalid" : undefined}
            autoFocus
          />
        </label>
        {needName && (
          <p className="hint err" id="name-need" role="alert">
            Add your name so they know it&apos;s you 💗
          </p>
        )}
        <div className="row">
          <button type="button" className={`toggle ${cam ? "on" : ""}`} onClick={() => setCam(!cam)}>
            <Icon name={cam ? "cam" : "camOff"} /> Camera {cam ? "on" : "off"}
          </button>
          <button type="button" className={`toggle ${mic ? "on" : ""}`} onClick={() => setMic(!mic)}>
            <Icon name={mic ? "mic" : "micOff"} /> Mic {mic ? "on" : "off"}
          </button>
        </div>
        <button className="primary" disabled={busy}>
          {busy ? "One moment…" : role === "host" ? "Open the room" : "Ask to join"}
        </button>
        <p className="hint">Use headphones while watching so your mic doesn’t pick up the reels sound.</p>
      </form>
    </main>
  );
}

// ---------------------------------------------------------------- waiting / ended screens

const DENIED: Record<string, string> = {
  declined: "The host didn’t let you in this time.",
  locked: "The room is locked right now. Ask the host to unlock it.",
  full: `The room is full (${MAX_PEOPLE} people at most).`,
  removed: "The host removed you from this room.",
};

function Gate({ call, roomId, theme }: { call: Call; roomId: string; theme: Theme }) {
  const v = useSyncExternalStore(call.subscribe, call.getView, call.getView);
  const router = useRouter();
  const home = () => {
    call.leave();
    router.push(`/${window.location.search.replace(/[?&]t=[^&]*/, "").replace(/^&/, "?")}`);
  };
  if (v.phase === "in") return <InCall call={call} roomId={roomId} theme={theme} />;
  if (v.phase === "left") return null;
  const couple = theme === "couple";
  const s = v.secure;
  const me = call.displayName;
  let title: string;
  let body: string;
  let end = true;
  if (v.phase === "denied") {
    title = "Not this time";
    body =
      couple && s?.reason === "full"
        ? "This room is just for two, and both of you are already here."
        : DENIED[s?.reason || "declined"];
  } else if (v.phase === "kicked") {
    title = "The host removed you";
    body = "You can't rejoin unless the host allows it again.";
  } else if (v.phase === "ended") {
    title = "The host ended the room";
    body = "Thanks for stopping by.";
  } else {
    end = false;
    const host = s?.hostName || "the host";
    title = s?.phase === "admitted" ? "You're in! 🎉" : couple ? `${me} ❤️ ${s?.hostName || "…"}` : "Waiting for the host";
    body =
      s?.phase === "admitted"
        ? "Getting your camera and mic ready…"
        : !s || v.phase === "connecting"
        ? "Connecting…"
        : s.hostPresent
        ? `Waiting for ${host} to let you in…`
        : "The host hasn't opened the room yet. Keep this open; you'll knock automatically when they arrive.";
  }
  return (
    <main className={`center ${themeClass(theme)}`}>
      <div className="card waiting" role="status">
        {couple && <div className={`lobby-heart ${end ? "" : "beat"}`} aria-hidden="true">💞</div>}
        <h1>{title}</h1>
        <p className="lead">{body}</p>
        {!end && <div className="dots" aria-hidden="true"><span /><span /><span /></div>}
        <button className={end ? "primary" : "secondary"} onClick={home}>
          {end ? "Back to home" : "Cancel"}
        </button>
      </div>
    </main>
  );
}

// ---------------------------------------------------------------- call

function InCall({ call, roomId, theme }: { call: Call; roomId: string; theme: Theme }) {
  const v = useSyncExternalStore(call.subscribe, call.getView, call.getView);
  const router = useRouter();
  const [panel, setPanel] = useState<Panel>(null);
  const [copied, setCopied] = useState(false);
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const webShare = useMemo(() => canShareScreen(), []);
  // Inside the Android app the phone itself can share (the website alone can't on Android).
  const appShare = useMemo(() => !webShare && isAndroidApp(), [webShare]);
  const shareSupported = webShare || appShare;
  const isSharing = v.sharing || v.nativeSharing;
  const startShare = (audioOnly: boolean) => (appShare ? call.startNativeShare(!audioOnly) : call.startShare(audioOnly));
  const stopShare = useCallback(() => (v.nativeSharing ? call.stopNativeShare() : call.stopShare()), [call, v.nativeSharing]);
  // Real people only: the app's screen-share participant shows on the stage, not as a face.
  const people = v.peers.filter((p) => !p.screenOnly);
  const isHost = v.role === "host";
  const couple = theme === "couple";
  const slug = parseRoomId(roomId)?.slug ?? roomId;
  const left = useRef(false);
  const toasts = useToasts();
  const now = useNow(30_000);
  const test = useMemo(() => new URLSearchParams(window.location.search).get("fake") === "1", []);

  function leave() {
    left.current = true;
    call.leave();
    router.push(`/${window.location.search}`);
  }
  async function endRoom() {
    left.current = true;
    await call.endRoom();
    router.push(`/${window.location.search}`);
  }

  async function invite() {
    // Only the theme goes in the link; keys never do.
    const url = `${window.location.origin}/room/${roomId}?t=${theme}`;
    // Android app: its own share sheet (the app's WebView has no navigator.share).
    if (android.shareText("Watch reels with me", url)) return;
    // Phones: the share sheet (WhatsApp etc.). Laptops: just copy the link.
    if (navigator.share && window.matchMedia("(pointer: coarse)").matches) {
      await navigator.share({ title: "Watch reels with me", url }).catch(() => {});
    } else {
      const ok = await navigator.clipboard
        .writeText(url)
        .then(() => true)
        .catch(() => false);
      if (ok) {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      } else setInviteLink(url); // clipboard blocked: show the link to copy by hand
    }
  }

  const sharer: { name: string; stream: MediaStream | null; audioOnly: boolean; phone?: boolean } | null = v.nativeSharing
    ? { name: "You", stream: null, audioOnly: !v.nativeVideo, phone: true }
    : v.sharing
    ? { name: "You", stream: v.localScreen, audioOnly: v.sharingAudioOnly }
    : (() => {
        // Newest share wins (the app also stops older shares).
        const p = v.peers
          .filter((p) => p.sharing && (p.sharingAudioOnly || p.screenStream))
          .sort((a, b) => b.shareAt - a.shareAt)[0];
        return p ? { name: p.name, stream: p.screenStream, audioOnly: p.sharingAudioOnly } : null;
      })();
  // Listen mode or an audio-only share: no video at all, just a card and avatars.
  const listening = v.listenMode || !!sharer?.audioOnly || !!sharer?.phone;
  const movie = !!sharer && !listening;
  // "Watch a link together": everyone plays the same YouTube video in sync; a screen share takes priority.
  const watch = useWatch(call, v.selfId, call.displayName, toasts.push);
  const watching = !sharer && watch.state.queue.length > 0;
  const [stopAsk, setStopAsk] = useState(false); // "Stop?" on the top-bar ✕, waiting for a second tap
  useEffect(() => {
    if (!stopAsk) return;
    const t = setTimeout(() => setStopAsk(false), 3000);
    return () => clearTimeout(t);
  }, [stopAsk]);
  // Someone else's screen on a phone held upright is a thin strip: suggest turning the phone, once per call.
  const rotateTip = useRef(false);
  const pushTip = toasts.push;
  useEffect(() => {
    if (!movie || rotateTip.current || sharer?.name === "You") return;
    if (matchMedia("(pointer: coarse)").matches && window.innerHeight > window.innerWidth) {
      rotateTip.current = true;
      pushTip("📱 Turn your phone sideways for a bigger picture", 4000);
    }
  }, [movie, sharer?.name, pushTip]);
  /** Full-screen video with floating faces: a screen share or a shared link. */
  const theater = movie || watching;
  // Voice priority is added on top by the player itself, gliding in small steps (call.duckLevel).
  const watchVolume = Math.min(100, v.reelsVolume * 100);
  const pageVisible = usePageVisible();
  // Back from a phone call that sent us to the background: once, say how to keep the camera on next time.
  const pushToast = toasts.push;
  useEffect(() => {
    if (!v.callTip) return;
    pushToast("Tip: answer, then come back here, and your camera stays on during the call.", 7000);
    call.clearCallTip();
  }, [v.callTip, call, pushToast]);

  // ---- the small features ----
  const strikes = useStrikes({ call, v, people, couple, toast: toasts.push });
  const nudge = useNudge(call, toasts.push);
  const openCards = useCallback(() => setPanel((p) => (p === "cards" ? p : "cards")), []);
  const cards = useCards(call, openCards);
  // A message while the chat is closed: show it for a moment, so it's never missed.
  const chat = useChat(call, panel === "chat", (name, text) => toasts.push(`💬 ${name}: ${text.length > 60 ? `${text.slice(0, 60)}…` : text}`, 4000));
  const gn = useGoodnight(call, v, toasts.push, stopShare);
  const [store, setStore] = useState<DrawStore | null>(null);
  useEffect(() => {
    const s = new DrawStore(call);
    setStore(s);
    return () => s.dispose();
  }, [call]);
  const rank = [v.selfId, ...people.map((p) => p.id)].sort().indexOf(v.selfId);
  const touched = useRef(false);
  const [pen, setPenState] = useState<Pen>({ color: COLORS[0], width: 1, eraser: false });
  const setPen = (p: Pen) => {
    touched.current = true;
    setPenState(p);
  };
  useEffect(() => {
    if (!touched.current) setPenState((p) => ({ ...p, color: COLORS[rank % 6] }));
  }, [rank]);
  const [drawOn, setDrawOn] = useState(false);
  useEffect(() => {
    if (!movie) setDrawOn(false);
  }, [movie]);
  const boardAllowed = useRef(true);
  boardAllowed.current = !movie && !listening;
  useEffect(() => {
    if (store) store.onRemoteBoard = () => boardAllowed.current && setPanel((p) => (p === null ? "board" : p));
  }, [store]);
  // A partner arrives: heartbeat + "is here" for 3 seconds (couple theme).
  const seen = useRef(new Map<string, string>()); // id -> name of everyone who has been in the call
  const [here, setHere] = useState<string | null>(null);
  const peopleRef = useRef(people);
  peopleRef.current = people;
  useEffect(() => {
    for (const p of people)
      if (!seen.current.has(p.id) && p.connection === "connected") {
        seen.current.set(p.id, p.name);
        if (couple) {
          setHere(p.name);
          setTimeout(() => setHere(null), 3000);
        }
      }
    // Someone left: say so (after a moment, so a quick reconnect doesn't count), so an empty screen is never a mystery.
    for (const [id, name] of seen.current)
      if (!people.some((p) => p.id === id)) {
        seen.current.delete(id);
        setTimeout(() => {
          if (!peopleRef.current.some((p) => p.name === name)) pushToast(`${name} left`, 3000);
        }, 4000);
      }
  }, [people, couple, pushToast]);
  const lastTap = useRef({ t: 0, x: 0, y: 0 });
  const stageTap = (e: React.PointerEvent) => {
    if (drawOn) return;
    const t = performance.now();
    const l = lastTap.current;
    if (t - l.t < 350 && Math.hypot(e.clientX - l.x, e.clientY - l.y) < 40) {
      lastTap.current.t = 0;
      strikes.throwAt("heart");
    } else lastTap.current = { t, x: e.clientX, y: e.clientY };
  };
  const toggle = (p: Panel) => setPanel((cur) => (cur === p ? null : p));
  const pendingCount = isHost ? (v.secure?.pending.length ?? 0) : 0;

  // ---- movie mode: controls hide after 3s without a touch or mouse move ----
  const rootRef = useRef<HTMLElement>(null);
  const [chrome, setChrome] = useState(true);
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const poke = () => {
    setChrome(true);
    if (idle.current) clearTimeout(idle.current);
    if (theater && panel === null && !drawOn) idle.current = setTimeout(() => setChrome(false), 3000);
  };
  useEffect(() => {
    poke();
    return () => {
      if (idle.current) clearTimeout(idle.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theater, panel, drawOn]);

  const [showMe, setShowMe] = useStored<boolean>("showMe", true);
  const [duoSwap, setDuoSwap] = useState(false);
  // Floating faces remember their spots separately for the normal call and for movie mode.
  const callFaces = useFaceLayout("faces:call");
  const faces = useFaceLayout("faces");
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const on = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  useEffect(() => {
    if (!movie && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  }, [movie]);
  async function toggleFullscreen() {
    if (document.fullscreenElement) return void document.exitFullscreen().catch(() => {});
    const el = rootRef.current as (HTMLElement & { webkitRequestFullscreen?: () => void }) | null;
    if (el?.requestFullscreen && document.fullscreenEnabled) {
      await el.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
      // Phones: try to lock to landscape for movies (ignored where unsupported).
      await (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> })?.lock?.("landscape").catch(() => {});
    } else {
      // iPhone Safari: no Fullscreen API. Movie mode already fills the viewport; just hide the controls now.
      setChrome(false);
    }
  }

  const myName = call.displayName;
  const myInitial = myName.slice(0, 1);
  const theirsCam = people.filter((p) => p.camOn && p.camStream).map((p) => ({ name: p.name, stream: p.camStream }));
  const showHearts = couple && !v.listenMode;

  return (
    <main
      ref={rootRef}
      className={`call ${themeClass(theme)} ${theater ? "movie" : ""} ${theater && !chrome ? "chrome-hidden" : ""} ${pageVisible ? "" : "hidden-page"}`}
      onPointerMove={theater ? poke : undefined}
      onPointerDown={theater ? poke : undefined}
      onKeyDown={theater ? poke : undefined}
    >
      {showHearts && !theater && <FloatingHearts paused={!pageVisible} />}
      <header className="topbar">
        <span className="room-id">
          <span className={`dot ${v.online ? "ok" : ""}`} title={v.online ? "Online" : "Reconnecting"} />
          <span className="code" title={roomId}>
            {slug}
          </span>
          {isHost && <span className="badge host">Host</span>}
        </span>
        {movie && (
          // Phones: just "🖥 Asha", so it fits next to the other pills.
          <span className="badge share-badge">
            🖥 {sharer!.name} <span className="wb-text">{sharer!.name === "You" ? "are sharing" : "is sharing"}</span>
          </span>
        )}
        {watching && (
          // Which video, and Stop for everyone: in the top bar, so the controls on the video stay small.
          <span className="badge watch-badge">
            📺 <span className="wb-text">Watching</span> {watch.state.i + 1}/{watch.state.queue.length}
            {/* The first tap asks, the second stops: a slip can't end the movie for both of you. */}
            <button
              className={`wb-stop ${stopAsk ? "ask" : ""}`}
              onClick={() => {
                if (!stopAsk) return setStopAsk(true);
                setStopAsk(false);
                watch.close();
              }}
              aria-label={stopAsk ? "Tap again to stop for everyone" : "Stop watching for everyone"}
              title="Stop watching for everyone"
            >
              {stopAsk ? "Stop?" : <Icon name="close" size={14} />}
            </button>
          </span>
        )}
        {v.signaling === "local" && <span className="badge warn">Test mode: same browser only</span>}
        <button className="ghost people-btn" onClick={() => toggle("people")} aria-label="People">
          <Icon name="people" size={18} /> {people.length + 1}
          {pendingCount > 0 && <span className="count-badge">{pendingCount}</span>}
        </button>
        <button className="ghost" onClick={invite}>
          <Icon name="link" size={18} /> {copied ? "Copied" : "Invite"}
        </button>
      </header>

      <div className="banners">
        {v.audioBlocked && (
          <button className="banner" onClick={() => call.unlockAudio()}>
            <Icon name="sound" size={18} /> Tap to turn on sound
          </button>
        )}
        {(v.camNeedsTap || v.micNeedsTap) && (
          // The browser dropped the permission while we were away: a tap may ask for it again.
          <button className="banner" onClick={() => call.resumeMedia()}>
            <Icon name={v.camNeedsTap ? "cam" : "mic"} size={18} /> Tap to turn your{" "}
            {v.camNeedsTap && v.micNeedsTap ? "camera and mic" : v.camNeedsTap ? "camera" : "mic"} back on
          </button>
        )}
        {v.camPaused ? (
          <div className="banner warn">Paused by another call, will resume automatically.</div>
        ) : v.voicePaused ? (
          // A phone call has the mic. The camera stays on (Android: answer, then come back here).
          <div className="banner warn">
            {v.camOn
              ? "You're on a phone call: your camera is still on and your voice will come back by itself."
              : "You're on a phone call: your voice will come back by itself."}
          </div>
        ) : null}
        {inviteLink && (
          <div className="banner warn invite-link">
            <span>Copy this link and send it to your friends:</span>
            <input readOnly value={inviteLink} onFocus={(e) => e.currentTarget.select()} aria-label="Room link" />
            <button className="ghost" onClick={() => setInviteLink(null)}>
              Close
            </button>
          </div>
        )}
        {v.error && (
          <button className="banner warn" onClick={() => call.dismissError()} title="Tap to dismiss">
            {v.error}
          </button>
        )}
      </div>

      {isHost && <KnockBanner call={call} v={v} />}

      {listening && (
        <section className={`listen-card ${pageVisible && !v.listenPaused ? "" : "paused"}`}>
          <div className="eq" aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
            <span />
          </div>
          <div className="listen-text">
            <strong>
              {sharer
                ? sharer.phone
                  ? sharer.audioOnly
                    ? "📱 You are sharing your phone's sound"
                    : "📱 You are sharing your phone screen"
                  : sharer.name === "You"
                  ? sharer.audioOnly
                    ? "🎧 You are sharing audio"
                    : "🎧 You are sharing"
                  : `🎧 ${sharer.name} is sharing ${sharer.audioOnly ? "audio" : ""}`
                : "🎧 Listen mode"}
            </strong>
            <span className="hint">
              {v.listenMode
                ? "Video is off to save battery and data. Sound keeps playing with your screen locked."
                : "Turn on Listen mode to keep listening with your screen off."}
            </span>
          </div>
          {v.listenMode && sharer && sharer.name !== "You" && (
            <button className="ghost" onClick={() => call.setListenPaused(!v.listenPaused)}>
              {v.listenPaused ? "Play" : "Pause"}
            </button>
          )}
          {v.listenMode && (
            <button className="ghost" onClick={() => void call.setListen(false)}>
              Turn off
            </button>
          )}
        </section>
      )}

      {movie ? (
        <>
          <section className="stage" onPointerUp={stageTap}>
            <Video stream={sharer!.stream} fit="contain" className="stage-video" />
          </section>
          {store && <DrawCanvas store={store} layer="m" active={drawOn} pen={pen} className="draw-overlay" />}
          <Faces v={v} mode="theater" showMe={showMe} myInitial={myInitial} faces={faces} onStrike={strikes.openFace} couple={couple} />
          {drawOn && store && (
            <div className="draw-dock">
              <DrawBar
                pen={pen}
                setPen={setPen}
                onUndo={() => store.undo("m")}
                onClear={() => store.clear("m")}
                clearLabel="Clear my doodles"
                extra={
                  <button className="tool on" onClick={() => setDrawOn(false)}>
                    Done
                  </button>
                }
              />
            </div>
          )}
        </>
      ) : watching ? (
        <>
          <WatchStage w={watch} volume={watchVolume} duck={call.duckLevel} onTap={poke} />
          <Faces v={v} mode="theater" showMe={showMe} myInitial={myInitial} faces={faces} onStrike={strikes.openFace} couple={couple} />
        </>
      ) : (
        // Normal call: every face floats over the call background. Until moved it looks like the old tiles.
        <section className="float-stage">
          {people.length === 0 && (
            <div className="empty">
              <span className="empty-orbs" aria-hidden="true">
                <span>{myInitial.slice(0, 1).toUpperCase()}</span>
                <span>?</span>
              </span>
              <b>{couple ? "Waiting for your person…" : "Waiting for friends…"}</b>
              <button className="primary invite-cta" onClick={invite}>
                <Icon name="link" size={18} /> {copied ? "Link copied" : "Send invite link"}
              </button>
            </div>
          )}
          <Faces
            v={v}
            mode="call"
            showMe={showMe}
            myInitial={myInitial}
            faces={callFaces}
            onStrike={strikes.openFace}
            couple={couple}
            isHost={isHost}
            now={now}
            onRemove={(id) => void call.kick(id)}
            swap={duoSwap}
            onSwap={() => setDuoSwap((s) => !s)}
          />
        </section>
      )}

      {panel === "mixer" && (
        <Mixer
          call={call}
          v={v}
          showMe={showMe}
          setShowMe={setShowMe}
          resetLayout={() => {
            faces.reset();
            callFaces.reset();
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "watch" && <WatchSheet w={watch} onClose={() => setPanel(null)} />}
      {panel === "getapp" && (
        <aside className="sheet getapp" aria-label="Share your phone screen">
          <div className="sheet-head">
            <strong>📱 Share your phone screen</strong>
            <button className="ghost" onClick={() => setPanel(null)}>
              Close
            </button>
          </div>
          <p>
            Phone browsers can&apos;t share the screen (Google Meet works the same way: it needs its app). The free{" "}
            <strong>ReelRoom Android app</strong> shares your screen and its sound, Instagram reels too.
          </p>
          {/* A new tab, so this call keeps going. */}
          <a className="primary" href="/download" target="_blank" rel="noopener">
            Get the Android app
          </a>
          <p className="hint">Or tap 📺 to watch a YouTube link together right here.</p>
        </aside>
      )}
      {panel === "more" && (
        <MoreMenu
          v={v}
          movie={movie}
          listening={listening}
          shareSupported={shareSupported}
          isSharing={isSharing}
          fullscreen={fullscreen}
          unread={chat.unread}
          drawOn={drawOn}
          go={(p) => setPanel(p)}
          onFx={(e) => LEGACY_FX[e] && strikes.throwAt(LEGACY_FX[e])}
          sendingTo={strikes.tid && people.length > 1 ? (people.find((x) => x.id === strikes.tid)?.name ?? null) : null}
          onNudge={() => {
            nudge();
            setPanel(null);
          }}
          onDraw={() => {
            setDrawOn((d) => !d);
            setPanel(null);
          }}
          onListen={() => {
            void call.setListen(!v.listenMode);
            setPanel(null);
          }}
          onAudioShare={() => {
            startShare(true);
            setPanel(null);
          }}
          onFlip={() => {
            void call.flipCamera();
            setPanel(null);
          }}
          onFullscreen={() => {
            void toggleFullscreen();
            setPanel(null);
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "people" && (
        <PeoplePanel
          call={call}
          v={v}
          people={people}
          isHost={isHost}
          now={now}
          onInvite={invite}
          onEnd={() => void endRoom()}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "tray" && (
        <StrikeTray ctl={strikes} people={people} selfId={v.selfId} face={null} onClose={() => setPanel(null)} onSettings={() => setPanel("fx")} />
      )}
      {strikes.faceTray && panel === null && (
        <StrikeTray ctl={strikes} people={people} selfId={v.selfId} face={strikes.faceTray} onClose={() => strikes.openFace(null)} onSettings={() => (strikes.openFace(null), setPanel("fx"))} />
      )}
      {panel === "anim" && <AnimPanel ctl={strikes} people={people} selfId={v.selfId} onClose={() => setPanel(null)} />}
      {panel === "fx" && <FxSettings ctl={strikes} people={people} onClose={() => setPanel(null)} />}
      {panel === "cards" && <CardsPanel card={cards.card} show={cards.show} onClose={() => setPanel(null)} />}
      {panel === "chat" && <ChatPanel msgs={chat.msgs} send={chat.send} onClose={() => setPanel(null)} />}
      {panel === "goodnight" && (
        <GoodnightPanel active={gn.endAt !== null} remain={gn.remain} start={gn.start} onClose={() => setPanel(null)} test={test} />
      )}
      {panel === "photo" && (
        <PhotoPanel mine={{ name: myName, stream: v.camOn ? v.localCam : null }} theirs={theirsCam} onClose={() => setPanel(null)} />
      )}
      {panel === "board" && store && !listening && (
        <aside className="sheet board" aria-label="Doodle board">
          <div className="sheet-head">
            <strong>🎨 Doodle board</strong>
            <button className="ghost" onClick={() => setPanel(null)}>
              Close
            </button>
          </div>
          <div className="board-wrap">
            <DrawCanvas store={store} layer="b" active pen={pen} className="board-canvas" />
          </div>
          <DrawBar
            pen={pen}
            setPen={setPen}
            onUndo={() => store.undo("b")}
            onClear={() => store.clear("b", true)}
            clearLabel="Clear the whole board"
            confirmClear
            extra={
              <button className="tool" onClick={() => saveBoardPng(store)} aria-label="Save as PNG">
                💾 PNG
              </button>
            }
          />
        </aside>
      )}

      <nav className="controls">
        <button
          className={`round ${v.micNeedsTap ? "waiting" : v.micOn ? (v.voicePaused ? "waiting" : "") : v.micWaiting ? "waiting" : "off"}`}
          onClick={() => (v.micNeedsTap ? call.resumeMedia() : call.setMic(!(v.micOn || v.micWaiting)))}
          aria-label={
            v.micNeedsTap
              ? "Turn your mic back on"
              : v.micOn && v.voicePaused
              ? "Mic paused by a phone call (comes back by itself; tap to mute)"
              : v.micWaiting
              ? "Waiting for microphone (tap to cancel)"
              : v.micOn
              ? "Mute mic"
              : "Unmute mic"
          }
          title={v.micNeedsTap ? "Tap to turn your mic back on" : v.micWaiting ? "Waiting for a microphone" : undefined}
        >
          <Icon name={v.micOn || v.micWaiting ? "mic" : "micOff"} />
        </button>
        <button
          className={`round ${v.camNeedsTap ? "waiting" : v.camOn ? "" : v.camWaiting ? "waiting" : "off"}`}
          onClick={() => (v.camNeedsTap ? call.resumeMedia() : call.setCam(!(v.camOn || v.camWaiting)))}
          aria-label={
            v.camNeedsTap
              ? "Turn your camera back on"
              : v.camWaiting
              ? "Waiting for camera (tap to cancel)"
              : v.camOn
              ? "Turn camera off"
              : "Turn camera on"
          }
          title={v.camNeedsTap ? "Tap to turn your camera back on" : v.camWaiting ? "Waiting for a camera" : undefined}
        >
          <Icon name={v.camOn || v.camWaiting ? "cam" : "camOff"} />
        </button>
        {/* Share screen and Watch together are both always in the dock, in couple and friends rooms alike. */}
        {shareSupported ? (
          <button
            className={`round ${isSharing ? "active" : ""}`}
            onClick={() => (isSharing ? stopShare() : startShare(false))}
            aria-label={isSharing ? "Stop sharing" : appShare ? "Share phone screen" : "Share screen"}
            title={isSharing ? "Stop sharing" : appShare ? "Share phone screen" : "Share screen"}
          >
            <Icon name={isSharing ? "stop" : "screen"} />
          </button>
        ) : (
          // Phone browsers can't share their screen: say how to do it instead of hiding the option.
          <button
            className="round unavailable"
            onClick={() =>
              // Android: the free app can share the phone screen. iPhone: a laptop, or Watch together.
              ANDROID_APP_ON && /Android/i.test(navigator.userAgent)
                ? toggle("getapp")
                : toasts.push("Phones can't share their screen from a browser. Share from a laptop in Chrome or Edge, or tap 📺 to watch a YouTube link together", 5000)
            }
            aria-label="Share screen (not available on this phone)"
            title="Share screen from a laptop in Chrome or Edge"
          >
            <Icon name="screen" />
          </button>
        )}
        <button
          className={`round ${panel === "watch" ? "active" : ""}`}
          onClick={() => toggle("watch")}
          aria-label="Watch a link together"
          title="Watch a YouTube or Shorts link together"
        >
          <Icon name="tv" />
        </button>
        <span className="sep" aria-hidden="true" />
        {movie && (
          <button
            className={`round ${drawOn ? "active" : ""}`}
            onClick={() => setDrawOn((d) => !d)}
            aria-label="Draw on the movie"
            aria-pressed={drawOn}
            title="Draw on the movie"
          >
            <Icon name="pencil" />
          </button>
        )}
        {!v.listenMode && (
          <button
            className={`round heart ${panel === "tray" ? "active" : ""} ${strikes.touchUI.mine ? "holding" : ""}`}
            {...strikes.heartBtn(() => toggle("tray"))}
            aria-label="Hearts and strikes"
            title="Tap: throw a heart or something playful. Press and hold together: touch hearts"
          >
            <Icon name="heart" />
          </button>
        )}
        <button className={`round ${panel === "more" ? "active" : ""}`} onClick={() => toggle("more")} aria-label="More" title="More">
          <Icon name="more" />
          {chat.unread > 0 && <span className="count-badge">{chat.unread}</span>}
        </button>
        <button className="round leave" onClick={leave} aria-label="Leave">
          <Icon name="leave" />
          <span className="lbl">Leave</span>
        </button>
      </nav>

      <Toasts list={toasts.list} />
      <StrikeLayer ctl={strikes} />
      <StrikeNotes ctl={strikes} people={people} selfName={myName} />
      {here && (
        <div className="here" role="status">
          <span className="here-heart">💗</span>
          <span>💗 {here} is here</span>
        </div>
      )}
      <GoodnightOverlay remain={gn.remain} onWake={gn.wake} />
    </main>
  );
}

function MoreMenu(p: {
  v: CallView;
  movie: boolean;
  listening: boolean;
  shareSupported: boolean;
  isSharing: boolean;
  fullscreen: boolean;
  unread: number;
  drawOn: boolean;
  go: (p: Panel) => void;
  onFx: (e: string) => void;
  sendingTo: string | null;
  onNudge: () => void;
  onDraw: () => void;
  onListen: () => void;
  onAudioShare: () => void;
  onFlip: () => void;
  onFullscreen: () => void;
  onClose: () => void;
}) {
  const { v } = p;
  const visual = !v.listenMode;
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches; // flip only makes sense on phones
  const item = (icon: string, label: string, fn: () => void, extra?: React.ReactNode, on = false) => (
    <button key={label} className={`more-item ${on ? "on" : ""}`} onClick={fn} aria-label={label}>
      <span className="more-icon">{icon}</span>
      <span>{label}</span>
      {extra}
    </button>
  );
  return (
    <aside className="sheet more" aria-label="More">
      <div className="sheet-head">
        <strong>More</strong>
        <button className="ghost" onClick={p.onClose}>
          Done
        </button>
      </div>
      <div className="react-row" role="group" aria-label="Reactions">
        {["💗", "💋", "🤗", "😂", "😍", "😮", "🔥", "👏"].map((e) => (
          <button key={e} className="react" onClick={() => p.onFx(e)} aria-label={`Send ${e}`}>
            {e}
          </button>
        ))}
      </div>
      {p.sendingTo && <p className="hint">Sending to {p.sendingTo}. Change it in the 💗 tray.</p>}
      <div className="more-grid">
        {item("📺", "Watch a link", () => p.go("watch"))}
        {item("💗", "Thinking of you", p.onNudge)}
        {visual && item("💥", "Strikes", () => p.go("tray"))}
        {visual && item("✨", "Animations", () => p.go("anim"))}
        {item("🃏", "Cards", () => p.go("cards"))}
        {item("💬", "Chat", () => p.go("chat"), p.unread > 0 && <span className="count-badge">{p.unread}</span>)}
        {item("🌙", "Goodnight timer", () => p.go("goodnight"))}
        {visual && item("📸", "Memory photo", () => p.go("photo"))}
        {visual && !p.listening && item("🎨", "Doodle board", () => p.go("board"))}
        {p.movie && item("✏️", "Draw on the movie", p.onDraw, null, p.drawOn)}
        {item("🎧", v.listenMode ? "Leave listen mode" : "Listen mode", p.onListen, null, v.listenMode)}
        {p.shareSupported && !p.isSharing && item("🎵", "Share audio only", p.onAudioShare)}
        {v.camOn && touch && item("🔄", "Flip camera", p.onFlip)}
        {p.movie && item(p.fullscreen ? "🗗" : "⛶", p.fullscreen ? "Exit full screen" : "Full screen", p.onFullscreen)}
        {item("⚙️", "Effect settings", () => p.go("fx"))}
        {item("🎚️", "Sound settings", () => p.go("mixer"))}
      </div>
    </aside>
  );
}

function usePageVisible() {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const on = () => setVisible(document.visibilityState === "visible");
    on();
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return visible;
}

/** A boolean/string setting remembered in localStorage. */
function useStored<T extends string | boolean>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    if (typeof localStorage === "undefined") return initial;
    const raw = localStorage.getItem(`reelroom:${key}`);
    if (raw === null) return initial;
    return (typeof initial === "boolean" ? raw === "1" : raw) as T;
  });
  const set = (v: T) => {
    setValue(v);
    try {
      localStorage.setItem(`reelroom:${key}`, typeof v === "boolean" ? (v ? "1" : "0") : String(v));
    } catch {}
  };
  return [value, set];
}

// ---------------------------------------------------------------- floating faces

type FaceSize = "min" | "small" | "normal" | "max" | "custom";
/**
 * One person's bubble as the user left it, remembered by name. Movie mode (key "faces"): x, y are shares of the screen
 * and w is pixels (bubbles are 3:4). Normal call (key "faces:call"): x, y, w and h are all shares of the call area, so
 * a layout survives rotation and window resizes. ar is the shape (width / height) the user resized it to, so a bubble
 * keeps its shape on a screen of another shape. t is when the user last moved or sized it: it goes on top of a bubble
 * of the same size, so a dragged bubble never disappears behind another one.
 */
type FaceItem = {
  x?: number;
  y?: number;
  size: FaceSize;
  w?: number;
  h?: number;
  ar?: number;
  t?: number;
  pinned?: boolean;
  prev?: FaceSize;
};
type FaceLayout = Record<string, FaceItem>;
type FaceMode = "call" | "theater";
type Rect = { x: number; y: number; w: number; h: number };
type Box = { w: number; h: number };
const ME = "__me";

/** Each person's bubble position/size, remembered by name so it survives reloads and tomorrow's call. */
function useFaceLayout(storeKey: string) {
  const key = `reelroom:${storeKey}`;
  const [layout, setLayout] = useState<FaceLayout>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? "{}") as FaceLayout;
    } catch {
      return {};
    }
  });
  const save = (next: FaceLayout) => {
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {}
  };
  return {
    layout,
    update: (name: string, patch: Partial<FaceItem>) =>
      setLayout((cur) => {
        const base: FaceItem = cur[name] ?? { size: "normal" };
        const next: FaceLayout = { ...cur, [name]: { ...base, ...patch } };
        save(next);
        return next;
      }),
    /** Back to the default spot and size for one person. */
    forget: (name: string) =>
      setLayout((cur) => {
        const next = { ...cur };
        delete next[name];
        save(next);
        return next;
      }),
    reset: () => {
      setLayout({});
      save({});
    },
  };
}

/** The size of an element, kept up to date (window resize, rotation, panels opening). */
function useBox(ref: React.RefObject<HTMLElement | null>): Box {
  const [box, setBox] = useState<Box>({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const on = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setBox((b) => (b.w === w && b.h === h ? b : { w, h }));
    };
    on();
    const ro = new ResizeObserver(on);
    ro.observe(el);
    window.addEventListener("orientationchange", on);
    return () => {
      ro.disconnect();
      window.removeEventListener("orientationchange", on);
    };
  }, [ref]);
  return box;
}

const DOT = 40;
const MIN_W = 64;
const GAP = 10;

/** Movie mode: a bubble's width from its size choice (3:4 bubbles). */
function faceWidth(item: FaceItem, box: Box) {
  if (item.size === "min") return DOT;
  // Size by the short side, so a phone held sideways still gets small bubbles.
  const short = Math.min(box.w, box.h);
  const normal = short >= 600 ? 176 : short >= 420 ? 128 : 96; // your own bubble is the same as everyone else's
  const maxW = Math.min(box.w * 0.4, box.h * 0.7 * 0.75); // still floats; keeps 3:4 inside the screen
  if (item.size === "max") return Math.max(normal, maxW);
  if (item.size === "small") return Math.max(72, Math.round(normal * 0.6));
  if (item.size === "custom" && item.w) return Math.min(Math.max(MIN_W, item.w), box.w * 0.9, box.h * 0.9 * 0.75);
  return normal;
}

/** Normal call: the small corner picture (3:4), like the old two-person layout. */
function cornerSize(box: Box) {
  let w = Math.min(230, Math.max(96, box.w * 0.26));
  if ((w * 4) / 3 > box.h * 0.45) w = Math.max(64, (box.h * 0.45 * 3) / 4); // phone held sideways
  return { w, h: (w * 4) / 3 };
}

/**
 * Normal call: where bubbles go before the user moves them. It looks like the old tiles: with two people the other
 * person fills the area and you're a small picture in the corner (swap flips that); alone, you're in the corner next to
 * the invite card; three or four people get a tidy grid.
 */
function callLayout(keys: string[], meShown: boolean, others: number, box: Box, swap: boolean) {
  const out = new Map<string, Rect>();
  const full: Rect = { x: 0, y: 0, w: box.w, h: box.h };
  const c = cornerSize(box);
  const corner: Rect = { x: box.w - 12 - c.w, y: box.h - 12 - c.h, ...c };
  if (others === 0) {
    if (meShown) out.set(ME, corner);
    return out;
  }
  if (others === 1) {
    const other = keys.find((k) => k !== ME)!;
    if (!meShown) out.set(other, full);
    else {
      out.set(swap ? ME : other, full);
      out.set(swap ? other : ME, corner);
    }
    return out;
  }
  const n = keys.length;
  const wide = box.w >= 800;
  const sideways = box.h < 480 && box.w > box.h; // phone held sideways: one row
  const cols = sideways ? n : n <= 2 ? (wide ? n : 1) : n === 3 ? (wide ? 3 : 2) : 2;
  const rows = Math.ceil(n / cols);
  const cw = (box.w - GAP * (cols - 1)) / cols;
  const ch = (box.h - GAP * (rows - 1)) / rows;
  keys.forEach((k, i) => {
    const row = Math.floor(i / cols);
    const inRow = Math.min(cols, n - row * cols); // a shorter last row is centered
    const col = i % cols;
    const left = (box.w - (inRow * cw + GAP * (inRow - 1))) / 2;
    out.set(k, { x: left + col * (cw + GAP), y: row * (ch + GAP), w: cw, h: ch });
  });
  return out;
}

/** Keep a bubble fully inside the box: shrink it (same shape) if it's too big, then move it in. */
function fitRect(r: Rect, box: Box, edge: number): Rect {
  const k = Math.min(1, (box.w - 2 * edge) / r.w, (box.h - 2 * edge) / r.h);
  const w = Math.max(1, r.w * k);
  const h = Math.max(1, r.h * k);
  return {
    x: Math.min(Math.max(edge, r.x), Math.max(edge, box.w - w - edge)),
    y: Math.min(Math.max(edge, r.y), Math.max(edge, box.h - h - edge)),
    w,
    h,
  };
}

type Face = {
  id: string; // data-face: the person's id (strikes land on it)
  key: string;
  name: string;
  self: boolean;
  host?: boolean;
  speaking: boolean;
  micOn: boolean;
  camOn: boolean;
  stream: MediaStream | null;
  mirror?: boolean;
  /** A short note on the bubble: connecting, on another call, switched apps or voice paused (soft = calm, not a warning). */
  status?: { text: string; soft?: boolean; dim?: boolean; connecting?: boolean } | null;
  away?: boolean; // their picture is frozen (switched apps, or a call took the camera): dim it
  clock?: string | null;
};

/**
 * Every face is its own floating window: drag it anywhere, pinch or use the corner handle to resize, minimize / normal
 * / maximize per person, double-tap to maximize. Normal call ("call"): everyone over the call background, laid out
 * like tiles until moved. Movie mode ("theater"): over the full-screen video; people you haven't placed follow the auto
 * rule (max 3 visible, the active speaker swaps in).
 */
function Faces({
  v,
  mode,
  showMe,
  myInitial,
  faces,
  onStrike,
  couple = false,
  isHost = false,
  now = 0,
  onRemove,
  swap = false,
  onSwap,
}: {
  v: CallView;
  mode: FaceMode;
  showMe: boolean;
  myInitial: string;
  faces: ReturnType<typeof useFaceLayout>;
  onStrike: (id: string) => void;
  /** Couple rooms: your partner's camera always stays visible, so "minimize" makes it small, never a dot. */
  couple?: boolean;
  isHost?: boolean;
  now?: number;
  onRemove?: (id: string) => void;
  /** Normal call with two people: who is big (you or them) while neither bubble has been moved. */
  swap?: boolean;
  onSwap?: () => void;
}) {
  const layerRef = useRef<HTMLDivElement>(null);
  const box = useBox(layerRef);
  const call = mode === "call";
  const edge = call ? 0 : 8;
  const { layout: saved, update, forget } = faces;
  const layout: FaceLayout = couple
    ? Object.fromEntries(Object.entries(saved).map(([k, it]) => [k, k !== ME && it.size === "min" ? { ...it, size: "small" as const } : it]))
    : saved;

  const me: Face = {
    id: v.selfId,
    key: ME,
    name: myInitial,
    self: true,
    host: v.role === "host",
    speaking: false,
    micOn: v.micOn,
    camOn: v.camOn && !v.listenMode,
    stream: v.localCam,
    mirror: v.facing === "user",
  };
  const people = v.peers.filter((p) => !p.screenOnly);
  // Bubbles are remembered by name; two people with the same name (two "Friend"s) each get their own.
  const named = new Map<string, number>();
  for (const p of people) named.set(p.name, (named.get(p.name) ?? 0) + 1);
  const keyOf = (p: PeerView) => ((named.get(p.name) ?? 0) > 1 ? `${p.name}#${p.id.slice(0, 8)}` : p.name);
  const toFace = (p: PeerView): Face => {
    // Only a paused camera or a hidden app freezes their picture (dimmed). A paused voice alone keeps the live video
    // with a small note: they're on a phone call and came back here.
    const status: Face["status"] =
      p.connection !== "connected"
        ? { text: p.connection === "failed" ? "Reconnecting…" : "Connecting…", connecting: true }
        : p.camPaused
          ? { text: "On another call", dim: true }
          : p.away
            ? { text: p.voicePaused ? "On a phone call, back soon" : "Switched apps, back soon", soft: true, dim: true }
            : p.voicePaused
              ? { text: "🔇 On a phone call, voice paused", soft: true }
              : null;
    return {
      id: p.id,
      key: keyOf(p),
      name: p.name,
      self: false,
      host: p.host,
      speaking: p.speaking,
      micOn: p.micOn,
      camOn: p.camOn && !v.listenMode,
      stream: p.camStream,
      status,
      away: !!status?.dim,
      clock: call ? thereTime(p.tz, now) : null,
    };
  };

  const isMin = (key: string) => layout[key]?.size === "min";
  const shown: Face[] = [];
  if (call) {
    if (showMe) shown.push(me);
    for (const p of people) shown.push(toFace(p));
  } else {
    // Movie mode: everyone, with the auto rule applied to people the user hasn't placed.
    const ranked = [...people].sort((a, b) => Number(b.speaking) - Number(a.speaking) || b.lastSpokeAt - a.lastSpokeAt);
    const isManual = (key: string) => !!layout[key]?.pinned && !isMin(key);
    let autoSlots = 3 - (showMe && !isMin(ME) ? 1 : 0) - ranked.filter((p) => isManual(keyOf(p))).length;
    if (showMe) shown.push(me);
    for (const p of ranked) {
      const f = toFace(p);
      if (isMin(f.key) || isManual(f.key)) shown.push(f); // minimized never count; placed ones always stay
      else if (autoSlots > 0) {
        shown.push(f);
        autoSlots--;
      }
    }
  }

  // Where each bubble goes, in pixels of this layer.
  const rects = new Map<string, Rect>();
  if (box.w > 0 && box.h > 0) {
    if (call) {
      const auto = callLayout(shown.map((f) => f.key), showMe, people.length, box, swap);
      // Someone maximized fills the area; everyone else becomes a small picture in the corner on top of them, so a
      // maximized face never hides anyone (in a couple room, your partner always stays in sight).
      // Two maximized: the one maximized last wins.
      const maxKey = shown
        .filter((f) => layout[f.key]?.size === "max")
        .sort((p, q) => (layout[q.key]?.t ?? 0) - (layout[p.key]?.t ?? 0))[0]?.key;
      const tuckSize = cornerSize(box);
      const perCol = Math.max(1, Math.floor((box.h - 12) / (tuckSize.h + 10)));
      let tucked = 0;
      let dots = 0;
      for (const f of shown) {
        const it = layout[f.key];
        const a = auto.get(f.key) ?? { x: 0, y: 0, ...cornerSize(box) };
        let r: Rect = a;
        if (f.key === maxKey) r = { x: 0, y: 0, w: box.w, h: box.h };
        else if (maxKey && it?.size !== "min") {
          const col = Math.floor(tucked / perCol);
          const row = tucked % perCol;
          tucked++;
          r = {
            x: box.w - 12 - tuckSize.w - col * (tuckSize.w + 10),
            y: box.h - 12 - tuckSize.h - row * (tuckSize.h + 10),
            ...tuckSize,
          };
        } else if (it?.size === "min") {
          // Dots line up along the bottom-left edge, so a dot never sits on someone's face.
          r = { x: 12 + dots * (DOT + 8), y: box.h - 12 - DOT, w: DOT, h: DOT };
          dots++;
        } else if (it?.size === "small") {
          const s = cornerSize(box);
          const pad = a.w > s.w + 24 ? 12 : 0; // tucked into the corner of its usual spot
          r = { x: a.x + pad, y: a.y + pad, ...s };
        } else if (it?.size === "custom" && it.w && it.h) {
          // Same shape as the user left it, and the same share of the call area, on a screen of any shape.
          const area = it.w * box.w * it.h * box.h;
          const ar = it.ar ?? (it.w * box.w) / (it.h * box.h);
          r = { x: a.x, y: a.y, w: Math.sqrt(area * ar), h: Math.sqrt(area / ar) };
        }
        if (f.key !== maxKey && it?.x !== undefined && it.y !== undefined) r = { ...r, x: it.x * box.w, y: it.y * box.h };
        rects.set(f.key, fitRect(r, box, edge));
      }
    } else {
      // Default spots: stacked from the top-right, without overlapping each other.
      let col = 0;
      let y = 64;
      let colW = 0;
      for (const f of shown) {
        const item = layout[f.key] ?? { size: "normal" };
        const w = faceWidth(item, box);
        const h = item.size === "min" ? DOT : Math.round((w * 4) / 3);
        let x: number;
        let top: number;
        if (item.x !== undefined && item.y !== undefined) {
          x = item.x * box.w;
          top = item.y * box.h;
        } else {
          if (y + h > box.h - 96 && y > 64) {
            col++;
            y = 64;
            colW = 0;
          }
          colW = Math.max(colW, w);
          x = box.w - edge - w - col * (colW + 10);
          top = y;
          y += h + 10;
        }
        rects.set(f.key, fitRect({ x, y: top, w, h }, box, edge)); // always on screen, also after a rotation
      }
    }
  }

  // A smaller bubble always sits on top of a bigger one (z-index, so videos aren't moved around in the page). About the
  // same size (within ~10%): the one the user moved or sized last is on top, so it can't vanish behind another.
  const visible = shown.filter((f) => rects.has(f.key));
  const sizeStep = (k: string) => Math.round(Math.log(Math.max(1, rects.get(k)!.w * rects.get(k)!.h)) / Math.log(1.1));
  const touched = (k: string) => layout[k]?.t ?? 0;
  const z = new Map(
    [...visible]
      .sort((a, b) => sizeStep(b.key) - sizeStep(a.key) || touched(a.key) - touched(b.key))
      .map((f, i) => [f.key, i + 1]),
  );
  const isAuto = (key: string) => !layout[key] || (layout[key].size === "normal" && layout[key].x === undefined);
  const swapOn = call && !!onSwap && showMe && people.length === 1 && shown.every((f) => isAuto(f.key));
  const smallKey = swapOn ? (swap ? shown.find((f) => !f.self)?.key : ME) : undefined;

  const setSize = (key: string, size: FaceSize | "restore") => {
    const cur = saved[key] ?? { size: "normal" };
    if (size === "restore") return update(key, { size: cur.prev ?? "normal", prev: undefined });
    if (size === "normal")
      return call ? forget(key) : update(key, { size, w: undefined, h: undefined, ar: undefined, prev: undefined });
    // Remember the size before maximizing or minimizing, so double-tap / tap brings exactly that back.
    const prev = cur.size === "max" || cur.size === "min" ? cur.prev : cur.size;
    update(key, { size, prev, t: Date.now(), ...(size === "max" ? { pinned: true } : {}) });
  };

  /** Save where the user left a bubble, in this mode's units. */
  const place = (key: string, r: Rect, resized: boolean) => {
    if (!box.w || !box.h) return;
    const pos = { x: r.x / box.w, y: r.y / box.h, pinned: true, t: Date.now() };
    if (!resized) update(key, pos);
    else if (call) update(key, { ...pos, size: "custom", w: r.w / box.w, h: r.h / box.h, ar: r.w / r.h });
    else update(key, { ...pos, size: "custom", w: r.w });
  };

  return (
    // "faces-call", not "call": the page-wide .call rule (100dvh column) would make this layer cover the dock.
    <div ref={layerRef} className={`faces ${call ? "faces-call" : ""}`} aria-label="Faces">
      {visible.map((f) => (
        <FaceBubble
          key={f.id}
          face={f}
          item={layout[f.key] ?? { size: "normal" }}
          pos={rects.get(f.key)!}
          z={z.get(f.key) ?? 1}
          box={box}
          edge={edge}
          setSize={(size) => setSize(f.key, size)} // normal call: "normal" puts it back in its usual spot and size
          place={(r, resized) => place(f.key, r, resized)}
          onStrike={() => onStrike(f.id)}
          onRemove={call && isHost && !f.self && !f.host && onRemove ? () => onRemove(f.id) : undefined}
          extra={
            f.key === smallKey ? (
              <button className="duo-swap" onClick={onSwap} aria-label="Swap the big and small picture" title="Swap">
                <Icon name="flip" size={16} />
              </button>
            ) : null
          }
        />
      ))}
    </div>
  );
}

type Pt = { x: number; y: number };
type Gesture = {
  mode: "move" | "resize" | "pinch";
  start: Rect; // where the bubble was when this gesture (or the pinch) began
  cur: Rect; // what's painted now
  pts: Map<number, Pt & { x0: number; y0: number }>;
  moved: boolean;
  d0: number; // pinch: finger distance at the start
  m0: Pt; // pinch: finger midpoint at the start
  done: boolean; // pinch ended: wait for the other finger to lift, then stop
};

function FaceBubble({
  face,
  item,
  pos,
  z,
  box,
  edge,
  setSize,
  place,
  onStrike,
  onRemove,
  extra,
}: {
  face: Face;
  item: FaceItem;
  pos: Rect;
  z: number;
  box: Box;
  edge: number;
  setSize: (size: FaceSize | "restore") => void;
  place: (r: Rect, resized: boolean) => void;
  onStrike: () => void;
  onRemove?: () => void;
  extra?: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const g = useRef<Gesture | null>(null);
  const lastTap = useRef(0);
  const [tools, setTools] = useState(false);
  const [dragging, setDragging] = useState(false);
  const toolsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const live = useRef({ pos, box, edge, place, setSize, min: false, max: false });
  const min = item.size === "min";
  live.current = { pos, box, edge, place, setSize, min, max: item.size === "max" };
  const label = `${face.self ? "You" : face.name}${face.host ? " 👑" : ""}`;
  const stopRef = useRef<() => void>(() => {});
  useEffect(() => () => stopRef.current(), []);

  const paint = (r: Rect) => {
    const el = ref.current;
    if (!el) return;
    el.style.left = `${r.x}px`;
    el.style.top = `${r.y}px`;
    el.style.width = `${r.w}px`;
    el.style.height = `${r.h}px`;
  };

  /** Resize around a fixed point, keeping the bubble's shape and keeping it inside the screen. */
  const scaled = (s: Rect, k: number, cx: number, cy: number): Rect => {
    const { box: b, edge: e } = live.current;
    const most = Math.min((b.w - 2 * e) / s.w, (b.h - 2 * e) / s.h);
    const kk = Math.min(Math.max(k, MIN_W / s.w), Math.max(most, MIN_W / s.w));
    const w = s.w * kk;
    const h = s.h * kk;
    return { x: cx - w / 2, y: cy - h / 2, w, h };
  };

  const begin = (e: React.PointerEvent) => {
    const t = e.target as HTMLElement;
    const resize = !!t.closest(".face-resize");
    if (!resize && t.closest("button, .face-tools, .tile-remove")) return; // the bubble's own buttons
    if (g.current || e.button > 0) return;
    e.stopPropagation();
    const start = { ...live.current.pos };
    g.current = {
      mode: resize ? "resize" : "move",
      start,
      cur: start,
      pts: new Map([[e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY }]]),
      moved: false,
      d0: 0,
      m0: { x: 0, y: 0 },
      done: false,
    };
    try {
      ref.current?.setPointerCapture(e.pointerId);
    } catch {}
    // Follow the fingers on the whole window: a second finger may land outside a small bubble.
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    stopRef.current = stop;
  };

  function stop() {
    window.removeEventListener("pointerdown", onDown, true);
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onCancel, true);
    stopRef.current = () => {};
    g.current = null;
    setDragging(false);
  }

  function startPinch(d: Gesture) {
    const [a, b] = [...d.pts.values()];
    d.mode = "pinch";
    d.start = { ...d.cur };
    d.d0 = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    d.m0 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    d.moved = true;
    setDragging(true);
  }

  // A second finger anywhere on the screen turns a drag into a pinch on this bubble.
  function onDown(e: PointerEvent) {
    const d = g.current;
    if (!d || d.done || d.mode === "resize" || d.pts.size >= 2 || live.current.min) return;
    e.stopPropagation(); // it's ours: don't let the video, drawing or a heart tap see it
    e.preventDefault();
    d.pts.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY });
    try {
      ref.current?.setPointerCapture(e.pointerId);
    } catch {}
    startPinch(d);
  }

  function onMove(e: PointerEvent) {
    const d = g.current;
    const p = d?.pts.get(e.pointerId);
    if (!d || !p || d.done) return;
    p.x = e.clientX;
    p.y = e.clientY;
    if (d.mode === "pinch") {
      const [a, b] = [...d.pts.values()];
      // A little gentler than the fingers' spread, so a pinch doesn't blow a bubble up to full screen at once.
      const k = Math.pow(Math.hypot(a.x - b.x, a.y - b.y) / d.d0, 0.8);
      const mx = (a.x + b.x) / 2 - d.m0.x;
      const my = (a.y + b.y) / 2 - d.m0.y;
      d.cur = scaled(d.start, k, d.start.x + d.start.w / 2 + mx, d.start.y + d.start.h / 2 + my);
      paint(d.cur);
      return;
    }
    const dx = p.x - p.x0;
    const dy = p.y - p.y0;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) <= 6) return;
    if (!d.moved) setDragging(true);
    d.moved = true;
    const s = d.start;
    if (d.mode === "move") d.cur = { ...s, x: s.x + dx, y: s.y + dy };
    else {
      // Corner handle: grow or shrink from the top-left corner, same shape.
      const k = Math.max((s.w + dx) / s.w, (s.h + dy) / s.h);
      const r = scaled(s, k, 0, 0);
      d.cur = { x: s.x, y: s.y, w: r.w, h: r.h };
    }
    paint(d.cur);
  }

  function onUp(e: PointerEvent) {
    const d = g.current;
    if (!d || !d.pts.has(e.pointerId)) return;
    d.pts.delete(e.pointerId);
    if (d.mode === "pinch" && !d.done) {
      d.done = true; // lifting one finger ends the pinch; the other one just has to let go
      commit(d, true);
    }
    if (d.pts.size > 0) return;
    if (!d.done) {
      if (d.moved) commit(d, d.mode === "resize");
      else tap();
    }
    stop();
  }

  function onCancel(e: PointerEvent) {
    const d = g.current;
    if (!d || !d.pts.has(e.pointerId)) return;
    paint(live.current.pos); // put it back where it was
    stop();
  }

  function commit(d: Gesture, resized: boolean) {
    const { box: b, edge: e } = live.current;
    let { x, y } = d.cur;
    const { w, h } = d.cur;
    // Soft snap to an edge when dropped close to it.
    if (x < e + 16) x = e;
    if (y < e + 16) y = e;
    if (b.w - (x + w) < e + 16) x = b.w - w - e;
    if (b.h - (y + h) < e + 16) y = b.h - h - e;
    const r = fitRect({ x, y, w, h }, b, e);
    const p = live.current.pos;
    const same = Math.abs(r.x - p.x) + Math.abs(r.y - p.y) + Math.abs(r.w - p.w) + Math.abs(r.h - p.h) < 2;
    if (!same) live.current.place(r, resized); // a bubble that couldn't move (it fills the area) stays as it was
    // React paints the saved spot. If nothing changed, it won't: put it back ourselves.
    requestAnimationFrame(() => paint(live.current.pos));
  }

  function tap() {
    if (live.current.min) return live.current.setSize("restore");
    const t = performance.now();
    if (t - lastTap.current < 320) {
      lastTap.current = 0;
      live.current.setSize(live.current.max ? "restore" : "max"); // double-tap: maximize, and back
      return;
    }
    lastTap.current = t;
    setTools(true);
    if (toolsTimer.current) clearTimeout(toolsTimer.current);
    toolsTimer.current = setTimeout(() => setTools(false), 3000);
  }

  const small = item.size === "small" || (!min && pos.w < 120);
  const style: React.CSSProperties = { left: pos.x, top: pos.y, width: pos.w, height: pos.h, zIndex: dragging ? 50 : z };

  return (
    <div
      ref={ref}
      className={`face ${min ? "min" : ""} ${small ? "small" : ""} ${item.size === "max" ? "max" : ""} ${face.self ? "self" : ""} ${face.speaking ? "speaking" : ""} ${tools ? "tools-on" : ""} ${face.away ? "away" : ""} ${face.status?.connecting ? "connecting" : ""} ${dragging ? "dragging" : ""}`}
      style={style}
      onPointerDown={begin}
      title={min ? `${label} (tap to show)` : label}
      data-name={label}
      data-face={face.id}
      data-face-self={face.self ? "" : undefined}
    >
      {min ? (
        <span className="face-dot">{face.name.slice(0, 1).toUpperCase()}</span>
      ) : (
        <>
          {/* Video is only rendered for visible, non-minimized faces (saves battery). */}
          {face.camOn && face.stream ? (
            <Video stream={face.stream} mirror={face.mirror} />
          ) : (
            <div className="avatar" style={{ "--hue": hueOf(face.name) } as React.CSSProperties}>
              {face.name.slice(0, 1).toUpperCase()}
            </div>
          )}
          <span className={`label ${face.micOn ? "" : "muted"}`}>
            {!face.micOn && <Icon name="micOff" size={12} />} {label}
          </span>
          {face.status && <span className={`status ${face.status.soft ? "soft" : ""}`}>{face.status.text}</span>}
          {face.clock && !small && <span className="clock">{face.clock}</span>}
          {onRemove && !small && !extra && (
            <span className="tile-remove">
              <ConfirmButton label="Remove" ask={`Remove ${face.name}?`} onYes={onRemove} className="tool round-x" />
            </span>
          )}
          <div className="face-tools">
            {!face.self && (
              <button className="bubble-tool" onClick={onStrike} aria-label={`Throw something at ${label}`}>
                💥
              </button>
            )}
            <button className="bubble-tool" onClick={() => setSize("min")} aria-label={`Minimize ${label}`}>
              –
            </button>
            <button className="bubble-tool" onClick={() => setSize("normal")} aria-label={`Normal size ${label}`}>
              ▫
            </button>
            <button
              className="bubble-tool"
              onClick={() => setSize(item.size === "max" ? "restore" : "max")}
              aria-label={item.size === "max" ? `Restore ${label}` : `Maximize ${label}`}
            >
              ⤢
            </button>
          </div>
          {extra}
          <span className="face-resize" aria-hidden="true" />
        </>
      )}
    </div>
  );
}

/** A stable colour per person for avatars (same name, same colour on every device). */
function hueOf(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

// ---------------------------------------------------------------- sound settings

const DUCK_CHOICES: [DuckStrength, string][] = [
  ["light", "A little"],
  ["medium", "Medium"],
  ["strong", "A lot"],
];

function Mixer({
  call,
  v,
  showMe,
  setShowMe,
  resetLayout,
  onClose,
}: {
  call: Call;
  v: CallView;
  showMe: boolean;
  setShowMe: (on: boolean) => void;
  resetLayout: () => void;
  onClose: () => void;
}) {
  return (
    <aside className="sheet mixer">
      <div className="mixer-head">
        <strong>Sound</strong>
        <button className="ghost" onClick={onClose}>
          Done
        </button>
      </div>

      <Slider
        label="Reels / shared sound"
        hint={
          v.listenMode
            ? "Max 100% in Listen mode, so it keeps playing with the screen off"
            : "How loud the shared reels are for you"
        }
        value={v.listenMode ? Math.min(1, v.reelsVolume) : v.reelsVolume}
        max={v.listenMode ? 1 : 2}
        onChange={(x) => call.setReelsVolume(x)}
      />

      {v.peers.filter((p) => !p.screenOnly).map((p) => (
        <Slider
          key={p.id}
          label={`${p.name}’s voice`}
          hint={v.listenMode ? "Only for you. Max 100% in Listen mode" : "Only changes it for you"}
          value={v.listenMode ? Math.min(1, p.voiceVolume) : p.voiceVolume}
          max={v.listenMode ? 1 : 3}
          onChange={(x) => call.setVoiceVolume(p.id, x)}
        />
      ))}

      <Slider
        label="My mic boost"
        hint="Makes you louder for everyone"
        value={v.micBoost}
        min={1}
        max={3}
        onChange={(x) => call.setMicBoost(x)}
      />

      <label className="switch">
        <input type="checkbox" checked={v.duck} onChange={(e) => call.setDuck(e.target.checked)} />
        <span>Voice priority: lower reels while someone talks</span>
      </label>
      {v.duck && (
        <div className="duck-strength">
          <div className="chips" role="group" aria-label="How much quieter the reels get">
            {DUCK_CHOICES.map(([s, label]) => (
              <button
                key={s}
                className={`chip ${v.duckStrength === s ? "on" : ""}`}
                aria-pressed={v.duckStrength === s}
                onClick={() => call.setDuckStrength(s)}
              >
                {label}
              </button>
            ))}
          </div>
          <span className="hint">How much quieter the reels get while a friend talks</span>
        </div>
      )}
      <label className="switch">
        <input type="checkbox" checked={showMe} onChange={(e) => setShowMe(e.target.checked)} />
        <span>Show me (my own face bubble)</span>
      </label>
      <button className="ghost" onClick={resetLayout}>
        Reset face layout
      </button>
      <label className="switch">
        <input
          type="checkbox"
          checked={v.quality === "saver"}
          onChange={(e) => call.setQuality(e.target.checked ? "saver" : "normal")}
        />
        <span>Data saver (lower video quality, less battery and data)</span>
      </label>
      <p className="hint">
        {v.turn ? "Backup relay ready for strict networks." : "No backup relay set up: some mobile networks may not connect."}
      </p>
    </aside>
  );
}

function Slider(props: {
  label: string;
  hint: string;
  value: number;
  min?: number;
  max: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="slider">
      <span className="slider-top">
        <span>{props.label}</span>
        <span className="pct">{Math.round(props.value * 100)}%</span>
      </span>
      <input
        type="range"
        min={props.min ?? 0}
        max={props.max}
        step={0.05}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
      <span className="hint">{props.hint}</span>
    </label>
  );
}
