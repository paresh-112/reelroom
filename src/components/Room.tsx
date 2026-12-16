"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { Call, type CallView, type PeerView } from "@/lib/call";
import { canShareScreen } from "@/lib/media";
import { isAndroidApp } from "@/lib/androidBridge";
import { Video } from "./Video";
import { Icon } from "./Icon";

export function Room({ roomId }: { roomId: string }) {
  const [call, setCall] = useState<Call | null>(null);
  if (!call) return <Lobby roomId={roomId} onJoin={setCall} />;
  return <InCall call={call} roomId={roomId} />;
}

// ---------------------------------------------------------------- lobby

function Lobby({ roomId, onJoin }: { roomId: string; onJoin: (c: Call) => void }) {
  const [name, setName] = useState("");
  const [cam, setCam] = useState(true);
  const [mic, setMic] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setName(localStorage.getItem("reelroom:name") ?? "");
  }, []);

  async function join(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim().slice(0, 24) || "Friend";
    localStorage.setItem("reelroom:name", n);
    setBusy(true);
    const c = new Call(roomId, n);
    await c.join({ cam, mic });
    onJoin(c);
  }

  return (
    <main className="center">
      <form className="card" onSubmit={join}>
        <h1>
          Room <span className="code">{roomId}</span>
        </h1>
        <label className="field">
          Your name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={24} placeholder="Name" autoFocus />
        </label>
        <div className="row">
          <button type="button" className={`toggle ${cam ? "on" : ""}`} onClick={() => setCam(!cam)}>
            <Icon name={cam ? "cam" : "camOff"} /> Camera {cam ? "on" : "off"}
          </button>
          <button type="button" className={`toggle ${mic ? "on" : ""}`} onClick={() => setMic(!mic)}>
            <Icon name={mic ? "mic" : "micOff"} /> Mic {mic ? "on" : "off"}
          </button>
        </div>
        <button className="primary" disabled={busy}>
          {busy ? "Joining…" : "Join"}
        </button>
        <p className="hint">Use headphones while watching so your mic doesn’t pick up the reels sound.</p>
      </form>
    </main>
  );
}

// ---------------------------------------------------------------- call

function InCall({ call, roomId }: { call: Call; roomId: string }) {
  const v = useSyncExternalStore(call.subscribe, call.getView, call.getView);
  const router = useRouter();
  const [panel, setPanel] = useState(false);
  const [copied, setCopied] = useState(false);
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const webShare = useMemo(() => canShareScreen(), []);
  // Inside the Android app the phone itself can share (the website alone can't on Android).
  const appShare = useMemo(() => !webShare && isAndroidApp(), [webShare]);
  const shareSupported = webShare || appShare;
  const isSharing = v.sharing || v.nativeSharing;
  const startShare = (audioOnly: boolean) => (appShare ? call.startNativeShare(!audioOnly) : call.startShare(audioOnly));
  const stopShare = () => (v.nativeSharing ? call.stopNativeShare() : call.stopShare());
  // Real people only: the app's screen-share participant shows on the stage, not as a face.
  const people = v.peers.filter((p) => !p.screenOnly);
  const left = useRef(false);

  // Leave when this screen goes away. Deferred so React's dev-mode double mount doesn't hang up the call.
  const pendingLeave = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (pendingLeave.current) clearTimeout(pendingLeave.current);
    return () => {
      pendingLeave.current = setTimeout(() => {
        if (!left.current) call.leave();
      }, 0);
    };
  }, [call]);

  function leave() {
    left.current = true;
    call.leave();
    router.push(`/${window.location.search}`);
  }

  async function invite() {
    // Room link without the test flag.
    const u = new URL(window.location.href);
    u.searchParams.delete("fake");
    const url = u.toString();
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
  const pageVisible = usePageVisible();

  // ---- movie mode: controls hide after 3s without a touch or mouse move ----
  const rootRef = useRef<HTMLElement>(null);
  const [chrome, setChrome] = useState(true);
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const poke = () => {
    setChrome(true);
    if (idle.current) clearTimeout(idle.current);
    if (movie && !panel) idle.current = setTimeout(() => setChrome(false), 3000);
  };
  useEffect(() => {
    poke();
    return () => {
      if (idle.current) clearTimeout(idle.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [movie, panel]);

  const [showMe, setShowMe] = useStored<boolean>("showMe", true);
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

  const myInitial = (typeof localStorage !== "undefined" ? (localStorage.getItem("reelroom:name") ?? "Y") : "Y").slice(0, 1);

  return (
    <main
      ref={rootRef}
      className={`call ${movie ? "movie" : ""} ${movie && !chrome ? "chrome-hidden" : ""}`}
      onPointerMove={movie ? poke : undefined}
      onPointerDown={movie ? poke : undefined}
      onKeyDown={movie ? poke : undefined}
    >
      <header className="topbar">
        <span className={`dot ${v.online ? "ok" : ""}`} title={v.online ? "Online" : "Reconnecting"} />
        <span className="code">{roomId}</span>
        {movie && <span className="badge">{sharer!.name === "You" ? "You are sharing" : `${sharer!.name} is sharing`}</span>}
        {v.signaling === "local" && <span className="badge warn">Test mode: same browser only</span>}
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
          <section className="stage">
            <Video stream={sharer!.stream} fit="contain" className="stage-video" />
          </section>
          <Faces v={v} showMe={showMe} myInitial={myInitial} faces={faces} />
        </>
      ) : (
        <section className={`tiles n${people.length + 1}`}>
          <Tile
            self
            name="You"
            initial={myInitial}
            camOn={v.camOn && !v.listenMode}
            micOn={v.micOn}
            stream={v.localCam}
            mirror={v.facing === "user"}
          />
          {people.map((p) => (
            <PeerTile key={p.id} p={v.listenMode ? { ...p, camOn: false } : p} />
          ))}
          {people.length === 0 && (
            <div className="empty">
              Waiting for friends…
              <button className="ghost" onClick={invite}>
                Send invite link
              </button>
            </div>
          )}
        </section>
      )}

      {panel && (
        <Mixer
          call={call}
          v={v}
          showMe={showMe}
          setShowMe={setShowMe}
          resetLayout={faces.reset}
          onClose={() => setPanel(false)}
        />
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
        {v.camOn && (
          <button className="round mobile-only" onClick={() => call.flipCamera()} aria-label="Flip camera">
            <Icon name="flip" />
          </button>
        )}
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
        {shareSupported && !isSharing && (
          <button
            className="round"
            onClick={() => startShare(true)}
            aria-label="Share audio only"
            title="Share audio only (podcast, music)"
          >
            <Icon name="headphones" />
            <span className="mini-badge">♪</span>
          </button>
        )}
        <button
          className={`round ${v.listenMode ? "active" : ""}`}
          onClick={() => call.setListen(!v.listenMode)}
          aria-label={v.listenMode ? "Leave listen mode" : "Listen mode (screen off)"}
          title={v.listenMode ? "Leave listen mode" : "Listen mode: audio only, works with the screen off"}
        >
          <Icon name="headphones" />
        </button>
        {movie && (
          <button className="round" onClick={toggleFullscreen} aria-label={fullscreen ? "Exit full screen" : "Full screen"}>
            <Icon name={fullscreen ? "fullscreenExit" : "fullscreen"} />
          </button>
        )}
        <button className={`round ${panel ? "active" : ""}`} onClick={() => setPanel(!panel)} aria-label="Sound settings">
          <Icon name="sliders" />
        </button>
        <button className="round leave" onClick={leave} aria-label="Leave">
          <Icon name="leave" />
        </button>
      </nav>
    </main>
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

type FaceSize = "min" | "normal" | "max" | "custom";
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
  if (item.size === "custom" && item.w) return Math.min(Math.max(64, item.w), vp.w * 0.9, vp.h * 0.9 * 0.75);
  return normal;
}

type Face = {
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
}: {
  v: CallView;
  showMe: boolean;
  myInitial: string;
  faces: ReturnType<typeof useFaceLayout>;
}) {
  const vp = useViewport();
  const { layout, update } = faces;

  // Everyone, with the auto rule applied to people the user hasn't placed.
  const me: Face = {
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
}: {
  face: Face;
  item: FaceItem;
  pos: { x: number; y: number; w: number; h: number };
  vp: { w: number; h: number };
  update: (patch: Partial<FaceItem>) => void;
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
      className={`face ${min ? "min" : ""} ${item.size === "max" ? "max" : ""} ${face.self ? "self" : ""} ${face.speaking ? "speaking" : ""} ${tools ? "tools-on" : ""}`}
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

function PeerTile({ p }: { p: PeerView }) {
  const status =
    p.connection !== "connected"
      ? p.connection === "failed"
        ? "Reconnecting…"
        : "Connecting…"
      : p.interrupted
        ? `${p.name} is on another call`
        : null;
  return (
    <Tile name={p.name} camOn={p.camOn} micOn={p.micOn} stream={p.camStream} speaking={p.speaking} status={status} />
  );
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
}) {
  return (
    <div className={`tile ${props.speaking ? "speaking" : ""}`}>
      {props.camOn && props.stream ? (
        <Video stream={props.stream} mirror={props.mirror} />
      ) : (
        <div className="avatar">{(props.initial || props.name).slice(0, 1).toUpperCase()}</div>
      )}
      <span className="label">
        {!props.micOn && <Icon name="micOff" size={14} />} {props.name}
      </span>
      {props.status && <span className="status">{props.status}</span>}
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
    <aside className="mixer">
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
