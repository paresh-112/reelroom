"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { Call, type CallView, type PeerView } from "@/lib/call";
import { canShareScreen } from "@/lib/media";
import { isAndroidApp } from "@/lib/androidBridge";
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

export type Theme = "couple" | "friends";
type Boot = { kind: "insecure" } | { kind: "ready"; role: "host" | "guest"; ident: Identity; theme: Theme };
type Panel = null | "more" | "mixer" | "people" | "cards" | "chat" | "goodnight" | "board" | "photo" | "tray" | "anim" | "fx" | "watch";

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
  /** Full-screen video with floating faces: a screen share or a shared link. */
  const theater = movie || watching;
  const watchVolume = Math.min(100, v.reelsVolume * 100 * (v.duck && v.peers.some((p) => p.speaking) ? 0.3 : 1));
  const pageVisible = usePageVisible();

  // ---- the small features ----
  const strikes = useStrikes({ call, v, people, couple, toast: toasts.push });
  const nudge = useNudge(call, toasts.push);
  const openCards = useCallback(() => setPanel((p) => (p === "cards" ? p : "cards")), []);
  const cards = useCards(call, openCards);
  const chat = useChat(call, panel === "chat");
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
  const seen = useRef(new Set<string>());
  const [here, setHere] = useState<string | null>(null);
  useEffect(() => {
    for (const p of people)
      if (!seen.current.has(p.id) && p.connection === "connected") {
        seen.current.add(p.id);
        if (couple) {
          setHere(p.name);
          setTimeout(() => setHere(null), 3000);
        }
      }
  }, [people, couple]);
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
  const swapBtn = (
    <button className="duo-swap" onClick={() => setDuoSwap((s) => !s)} aria-label="Swap the big and small picture" title="Swap">
      <Icon name="flip" size={16} />
    </button>
  );
  const faces = useFaceLayout();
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
        {movie && <span className="badge">{sharer!.name === "You" ? "You are sharing" : `${sharer!.name} is sharing`}</span>}
        {watching && <span className="badge">Watching together</span>}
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
        {v.interrupted && <div className="banner warn">Paused by another call, will resume automatically.</div>}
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
        </section>
      )}

      {movie ? (
        <>
          <section className="stage" onPointerUp={stageTap}>
            <Video stream={sharer!.stream} fit="contain" className="stage-video" />
          </section>
          {store && <DrawCanvas store={store} layer="m" active={drawOn} pen={pen} className="draw-overlay" />}
          <Faces v={v} showMe={showMe} myInitial={myInitial} faces={faces} onStrike={strikes.openFace} couple={couple} />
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
          <WatchStage w={watch} volume={watchVolume} onTap={poke} />
          <Faces v={v} showMe={showMe} myInitial={myInitial} faces={faces} onStrike={strikes.openFace} couple={couple} />
        </>
      ) : (
        <section
          className={
            people.length === 1
              ? `tiles duo ${duoSwap ? "swap" : ""}` /* two people: the other person fills the screen, you're a small picture */
              : `tiles n${Math.max(2, people.length + 1)}` /* the "Waiting for friends" box counts as a cell */
          }
        >

          <Tile
            self
            faceId={v.selfId}
            onFace={() => strikes.openFace(v.selfId)}
            name={isHost ? "You 👑" : "You"}
            initial={myInitial}
            camOn={v.camOn && !v.listenMode}
            micOn={v.micOn}
            stream={v.localCam}
            mirror={v.facing === "user"}
            extra={people.length === 1 && !duoSwap ? swapBtn : null}
          />
          {people.map((p) => (
            <PeerTile
              key={p.id}
              extra={people.length === 1 && duoSwap ? swapBtn : null}
              p={v.listenMode ? { ...p, camOn: false } : p}
              clock={thereTime(p.tz, now)}
              onFace={() => strikes.openFace(p.id)}
              onRemove={isHost && !p.host ? () => void call.kick(p.id) : undefined}
            />
          ))}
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
        </section>
      )}

      {panel === "mixer" && (
        <Mixer
          call={call}
          v={v}
          showMe={showMe}
          setShowMe={setShowMe}
          resetLayout={faces.reset}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "watch" && <WatchSheet w={watch} onClose={() => setPanel(null)} />}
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
          className={`round ${v.micOn ? "" : v.micWaiting ? "waiting" : "off"}`}
          onClick={() => call.setMic(!(v.micOn || v.micWaiting))}
          aria-label={v.micWaiting ? "Waiting for microphone (tap to cancel)" : v.micOn ? "Mute mic" : "Unmute mic"}
          title={v.micWaiting ? "Waiting for a microphone" : undefined}
        >
          <Icon name={v.micOn || v.micWaiting ? "mic" : "micOff"} />
        </button>
        <button
          className={`round ${v.camOn ? "" : v.camWaiting ? "waiting" : "off"}`}
          onClick={() => call.setCam(!(v.camOn || v.camWaiting))}
          aria-label={v.camWaiting ? "Waiting for camera (tap to cancel)" : v.camOn ? "Turn camera off" : "Turn camera on"}
          title={v.camWaiting ? "Waiting for a camera" : undefined}
        >
          <Icon name={v.camOn || v.camWaiting ? "cam" : "camOff"} />
        </button>
        {shareSupported && (
          <button
            className={`round ${isSharing ? "active" : ""}`}
            onClick={() => (isSharing ? stopShare() : startShare(false))}
            aria-label={isSharing ? "Stop sharing" : appShare ? "Share phone screen" : "Share screen"}
            title={isSharing ? "Stop sharing" : appShare ? "Share phone screen" : "Share screen"}
          >
            <Icon name={isSharing ? "stop" : "screen"} />
          </button>
        )}
        {!shareSupported && (
          // Phone browsers can't share their screen: say how to do it instead of hiding the option.
          // ...but they can watch a YouTube link together.
          <button
            className={`round ${panel === "watch" ? "active" : ""}`}
            onClick={() => toggle("watch")}
            aria-label="Watch a link together"
            title="Watch a YouTube or Shorts link together"
          >
            <Icon name="tv" />
          </button>
        )}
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
        {v.camOn && item("🔄", "Flip camera", p.onFlip)}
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

// ---------------------------------------------------------------- movie mode faces

type FaceSize = "min" | "small" | "normal" | "max" | "custom";
type FaceItem = { x?: number; y?: number; size: FaceSize; w?: number; pinned?: boolean };
type FaceLayout = Record<string, FaceItem>;
const ME = "__me";

/** Each person's bubble position/size, remembered by name so it survives reloads and tomorrow's call. */
function useFaceLayout() {
  const [layout, setLayout] = useState<FaceLayout>(() => {
    try {
      return JSON.parse(localStorage.getItem("reelroom:faces") ?? "{}") as FaceLayout;
    } catch {
      return {};
    }
  });
  const save = (next: FaceLayout) => {
    setLayout(next);
    try {
      localStorage.setItem("reelroom:faces", JSON.stringify(next));
    } catch {}
  };
  return {
    layout,
    update: (key: string, patch: Partial<FaceItem>) =>
      setLayout((cur) => {
        const base: FaceItem = cur[key] ?? { size: "normal" };
        const next: FaceLayout = { ...cur, [key]: { ...base, ...patch } };
        try {
          localStorage.setItem("reelroom:faces", JSON.stringify(next));
        } catch {}
        return next;
      }),
    reset: () => save({}),
  };
}

function useViewport() {
  const [vp, setVp] = useState({ w: 1024, h: 768 });
  useEffect(() => {
    const on = () => setVp({ w: window.innerWidth, h: window.innerHeight });
    on();
    window.addEventListener("resize", on);
    window.addEventListener("orientationchange", on);
    return () => {
      window.removeEventListener("resize", on);
      window.removeEventListener("orientationchange", on);
    };
  }, []);
  return vp;
}

const DOT = 40;
const EDGE = 8;

function faceWidth(item: FaceItem, vp: { w: number; h: number }, self: boolean) {
  if (item.size === "min") return DOT;
  // Size by the short side, so a phone held sideways still gets small bubbles.
  const short = Math.min(vp.w, vp.h);
  const normal = short >= 600 ? 176 : short >= 420 ? 128 : 96; // your own bubble is the same as everyone else's
  void self;
  const maxW = Math.min(vp.w * 0.4, vp.h * 0.7 * 0.75); // still floats; keeps 3:4 inside the screen
  if (item.size === "max") return Math.max(normal, maxW);
  if (item.size === "small") return Math.max(72, Math.round(normal * 0.6));
  if (item.size === "custom" && item.w) return Math.min(Math.max(64, item.w), vp.w * 0.9, vp.h * 0.9 * 0.75);
  return normal;
}

type Face = {
  id: string; // data-face: the person's id (strikes land on it)
  key: string;
  name: string;
  self: boolean;
  speaking: boolean;
  micOn: boolean;
  camOn: boolean;
  stream: MediaStream | null;
  mirror?: boolean;
  interrupted?: boolean;
};

/**
 * Movie mode: every face is its own floating window over the full-screen video (no layout space).
 * Drag anywhere, minimize / normal / maximize per person, double-tap to maximize, corner handle to resize.
 * People you haven't placed follow the auto rule: max 3 visible, the active speaker swaps in.
 */
function Faces({
  v,
  showMe,
  myInitial,
  faces,
  onStrike,
  couple = false,
}: {
  v: CallView;
  showMe: boolean;
  myInitial: string;
  faces: ReturnType<typeof useFaceLayout>;
  onStrike: (id: string) => void;
  /** Couple rooms: your partner's camera always stays visible, so "minimize" makes it small, never a dot. */
  couple?: boolean;
}) {
  const vp = useViewport();
  const { layout: saved, update } = faces;
  const layout: FaceLayout = couple
    ? Object.fromEntries(Object.entries(saved).map(([k, it]) => [k, k !== ME && it.size === "min" ? { ...it, size: "small" as const } : it]))
    : saved;

  // Everyone, with the auto rule applied to people the user hasn't placed.
  const me: Face = {
    id: v.selfId,
    key: ME,
    name: myInitial,
    self: true,
    speaking: false,
    micOn: v.micOn,
    camOn: v.camOn,
    stream: v.localCam,
    mirror: v.facing === "user",
  };
  const ranked = v.peers.filter((p) => !p.screenOnly).sort((a, b) => Number(b.speaking) - Number(a.speaking) || b.lastSpokeAt - a.lastSpokeAt);
  const isMin = (name: string) => layout[name]?.size === "min";
  const isManual = (name: string) => !!layout[name]?.pinned && !isMin(name);
  let autoSlots = 3 - (showMe && !isMin(ME) ? 1 : 0) - ranked.filter((p) => isManual(p.name)).length;
  const shown: Face[] = [];
  if (showMe) shown.push(me);
  for (const p of ranked) {
    const f: Face = {
      id: p.id,
      key: p.name,
      name: p.name,
      self: false,
      speaking: p.speaking,
      micOn: p.micOn,
      camOn: p.camOn,
      stream: p.camStream,
      interrupted: p.interrupted,
    };
    if (isMin(p.name) || isManual(p.name)) shown.push(f); // minimized never count; placed ones always stay
    else if (autoSlots > 0) {
      shown.push(f);
      autoSlots--;
    }
  }

  // Default spots: stacked from the top-right, without overlapping each other.
  const positions = new Map<string, { x: number; y: number; w: number; h: number }>();
  let col = 0;
  let y = 64;
  let colW = 0;
  for (const f of shown) {
    const item = layout[f.key] ?? { size: "normal" };
    const w = faceWidth(item, vp, f.self);
    const h = item.size === "min" ? DOT : Math.round((w * 4) / 3);
    let x: number;
    let top: number;
    if (item.x !== undefined && item.y !== undefined) {
      x = item.x * vp.w;
      top = item.y * vp.h;
    } else {
      if (y + h > vp.h - 96 && y > 64) {
        col++;
        y = 64;
        colW = 0;
      }
      colW = Math.max(colW, w);
      x = vp.w - EDGE - w - col * (colW + 10);
      top = y;
      y += h + 10;
    }
    // Always keep it on screen (also after a resize or rotation).
    x = Math.min(Math.max(EDGE, x), Math.max(EDGE, vp.w - w - EDGE));
    top = Math.min(Math.max(EDGE, top), Math.max(EDGE, vp.h - h - EDGE));
    positions.set(f.key, { x, y: top, w, h });
  }

  return (
    <div className="faces" aria-label="Friends">
      {shown.map((f) => (
        <FaceBubble
          key={f.key}
          face={f}
          item={layout[f.key] ?? { size: "normal" }}
          pos={positions.get(f.key)!}
          vp={vp}
          update={(patch) => update(f.key, patch)}
          onStrike={() => onStrike(f.id)}
        />
      ))}
    </div>
  );
}

function FaceBubble({
  face,
  item,
  pos,
  vp,
  update,
  onStrike,
}: {
  face: Face;
  item: FaceItem;
  pos: { x: number; y: number; w: number; h: number };
  vp: { w: number; h: number };
  update: (patch: Partial<FaceItem>) => void;
  onStrike: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const g = useRef<{ mode: "move" | "resize"; x: number; y: number; moved: boolean } | null>(null);
  const lastTap = useRef(0);
  const [tools, setTools] = useState(false);
  const toolsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const min = item.size === "min";
  const label = face.self ? "You" : face.name;

  const begin = (mode: "move" | "resize") => (e: React.PointerEvent) => {
    if (mode === "move" && (e.target as HTMLElement).closest(".face-tools, .face-resize")) return;
    e.stopPropagation();
    g.current = { mode, x: e.clientX, y: e.clientY, moved: false };
    try {
      ref.current?.setPointerCapture(e.pointerId);
    } catch {}
  };
  const move = (e: React.PointerEvent) => {
    const d = g.current;
    const el = ref.current;
    if (!d || !el) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 6) d.moved = true;
    if (!d.moved) return;
    if (d.mode === "move") el.style.transform = `translate(${dx}px, ${dy}px)`;
    else el.style.width = `${Math.max(64, pos.w + Math.max(dx, (dy * 3) / 4))}px`;
  };
  const end = (e: React.PointerEvent) => {
    const d = g.current;
    g.current = null;
    const el = ref.current;
    if (!d || !el) return;
    if (d.mode === "resize") {
      const w = el.getBoundingClientRect().width;
      el.style.width = "";
      if (d.moved) update({ size: "custom", w, pinned: true });
      return;
    }
    if (d.moved) {
      const r = el.getBoundingClientRect();
      el.style.transform = "";
      let x = r.left;
      let y = r.top;
      // Soft snap to an edge when dropped close to it.
      if (x < EDGE + 16) x = EDGE;
      if (y < EDGE + 16) y = EDGE;
      if (vp.w - (x + r.width) < EDGE + 16) x = vp.w - r.width - EDGE;
      if (vp.h - (y + r.height) < EDGE + 16) y = vp.h - r.height - EDGE;
      update({ x: x / vp.w, y: y / vp.h, pinned: true });
      return;
    }
    // A tap.
    if (min) return update({ size: "normal" });
    const now = performance.now();
    if (now - lastTap.current < 320) {
      lastTap.current = 0;
      update({ size: item.size === "max" ? "normal" : "max", pinned: true });
      return;
    }
    lastTap.current = now;
    setTools(true);
    if (toolsTimer.current) clearTimeout(toolsTimer.current);
    toolsTimer.current = setTimeout(() => setTools(false), 3000);
    void e;
  };

  const style: React.CSSProperties = {
    left: pos.x,
    top: pos.y,
    width: pos.w,
    height: min ? DOT : undefined,
  };

  return (
    <div
      ref={ref}
      className={`face ${min ? "min" : ""} ${item.size === "small" ? "small" : ""} ${item.size === "max" ? "max" : ""} ${face.self ? "self" : ""} ${face.speaking ? "speaking" : ""} ${tools ? "tools-on" : ""}`}
      style={style}
      onPointerDown={begin("move")}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={() => {
        g.current = null;
        if (ref.current) {
          ref.current.style.transform = "";
          ref.current.style.width = "";
        }
      }}
      title={min ? `${label} (tap to show)` : label}
      data-name={label}
      data-face={face.id}
      data-face-self={face.self ? "" : undefined}
    >
      {min ? (
        <span className="face-dot">{(face.self ? face.name : face.name).slice(0, 1).toUpperCase()}</span>
      ) : (
        <>
          {/* Video is only rendered for visible, non-minimized faces (saves battery). */}
          {face.camOn && face.stream ? (
            <Video stream={face.stream} mirror={face.mirror} />
          ) : (
            <div className="avatar">{face.name.slice(0, 1).toUpperCase()}</div>
          )}
          <span className="label">
            {!face.micOn && <Icon name="micOff" size={12} />} {label}
          </span>
          {face.interrupted && <span className="status">On another call</span>}
          <div className="face-tools">
            <button className="bubble-tool" onClick={onStrike} aria-label={`Throw something at ${label}`}>
              💥
            </button>
            <button className="bubble-tool" onClick={() => update({ size: "min" })} aria-label={`Minimize ${label}`}>
              –
            </button>
            <button
              className="bubble-tool"
              onClick={() => update({ size: "normal", w: undefined })}
              aria-label={`Normal size ${label}`}
            >
              ▫
            </button>
            <button className="bubble-tool" onClick={() => update({ size: "max", pinned: true })} aria-label={`Maximize ${label}`}>
              ⤢
            </button>
          </div>
          <span className="face-resize" onPointerDown={begin("resize")} aria-hidden="true" />
        </>
      )}
    </div>
  );
}

function PeerTile({
  p,
  clock,
  onRemove,
  onFace,
  extra,
}: {
  p: PeerView;
  clock?: string | null;
  onRemove?: () => void;
  onFace?: () => void;
  extra?: React.ReactNode;
}) {
  const status =
    p.connection !== "connected"
      ? p.connection === "failed"
        ? "Reconnecting…"
        : "Connecting…"
      : p.interrupted
        ? `${p.name} is on another call`
        : null;
  return (
    <Tile
      faceId={p.id}
      onFace={onFace}
      name={p.host ? `${p.name} 👑` : p.name}
      camOn={p.camOn}
      micOn={p.micOn}
      stream={p.camStream}
      speaking={p.speaking}
      status={status}
      clock={clock}
      onRemove={onRemove}
      removeName={p.name}
      extra={extra}
    />
  );
}

/** A stable colour per person for avatars (same name, same colour on every device). */
function hueOf(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

function Tile(props: {
  name: string;
  camOn: boolean;
  micOn: boolean;
  stream: MediaStream | null;
  mirror?: boolean;
  speaking?: boolean;
  status?: string | null;
  self?: boolean;
  initial?: string;
  clock?: string | null;
  onRemove?: () => void;
  removeName?: string;
  faceId?: string;
  onFace?: () => void;
  /** Extra control drawn over the tile (the two-person swap button). */
  extra?: React.ReactNode;
}) {
  return (
    <div
      className={`tile ${props.speaking ? "speaking" : ""} ${props.self ? "self" : ""} ${props.status ? "connecting" : ""}`}
      data-face={props.faceId}
      data-face-self={props.self ? "" : undefined}
      onClick={(e) => !(e.target as HTMLElement).closest("button, input") && props.onFace?.()}
    >
      {props.onRemove && (
        <span className="tile-remove">
          <ConfirmButton label="Remove" ask={`Remove ${props.removeName}?`} onYes={props.onRemove} className="tool round-x" />
        </span>
      )}
      {props.clock && <span className="clock">{props.clock}</span>}
      {props.camOn && props.stream ? (
        <Video stream={props.stream} mirror={props.mirror} />
      ) : (
        <div className="avatar" style={{ "--hue": hueOf(props.initial || props.name) } as React.CSSProperties}>
          {(props.initial || props.name).slice(0, 1).toUpperCase()}
        </div>
      )}
      <span className={`label ${props.micOn ? "" : "muted"}`}>
        {!props.micOn && <Icon name="micOff" size={14} />} {props.name}
      </span>
      {props.status && <span className="status">{props.status}</span>}
      {props.extra}
    </div>
  );
}

// ---------------------------------------------------------------- sound settings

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
        <span>Lower reels while someone talks</span>
      </label>
      <label className="switch">
        <input type="checkbox" checked={showMe} onChange={(e) => setShowMe(e.target.checked)} />
        <span>Show me (my face bubble while watching)</span>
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
