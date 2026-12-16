"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { Call, type CallView, type PeerView } from "@/lib/call";
import { canShareScreen } from "@/lib/media";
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
    const n = name.trim() || "Friend";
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
  const shareSupported = useMemo(() => canShareScreen(), []);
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
    router.push("/");
  }

  async function invite() {
    const url = window.location.href;
    if (navigator.share) {
      await navigator.share({ title: "Watch reels with me", url }).catch(() => {});
    } else {
      await navigator.clipboard.writeText(url).catch(() => {});
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  }

  const sharer: { name: string; stream: MediaStream | null } | null = v.sharing
    ? { name: "You", stream: v.localScreen }
    : (() => {
        const p = v.peers.find((p) => p.sharing && p.screenStream);
        return p ? { name: p.name, stream: p.screenStream } : null;
      })();

  return (
    <main className={`call ${sharer ? "has-stage" : ""}`}>
      <header className="topbar">
        <span className={`dot ${v.online ? "ok" : ""}`} title={v.online ? "Online" : "Reconnecting"} />
        <span className="code">{roomId}</span>
        {v.signaling === "local" && <span className="badge warn">Test mode: same browser only</span>}
        <button className="ghost" onClick={invite}>
          <Icon name="link" size={18} /> {copied ? "Copied" : "Invite"}
        </button>
      </header>

      {v.audioBlocked && (
        <button className="banner" onClick={() => call.unlockAudio()}>
          <Icon name="sound" size={18} /> Tap to turn on sound
        </button>
      )}
      {v.error && <div className="banner warn">{v.error}</div>}

      {sharer && (
        <section className="stage">
          <Video stream={sharer.stream} fit="contain" className="stage-video" />
          <span className="label">{sharer.name === "You" ? "You are sharing" : `${sharer.name} is sharing`}</span>
        </section>
      )}

      <section className={`tiles n${v.peers.length + 1}`}>
        <Tile self name="You" initial={(localStorage.getItem("reelroom:name") ?? "Y").slice(0, 1)} camOn={v.camOn} micOn={v.micOn} stream={v.localCam} mirror={v.facing === "user"} />
        {v.peers.map((p) => (
          <PeerTile key={p.id} p={p} />
        ))}
        {v.peers.length === 0 && (
          <div className="empty">
            Waiting for friends…
            <button className="ghost" onClick={invite}>
              Send invite link
            </button>
          </div>
        )}
      </section>

      {panel && <Mixer call={call} v={v} onClose={() => setPanel(false)} />}

      <nav className="controls">
        <button className={`round ${v.micOn ? "" : "off"}`} onClick={() => call.setMic(!v.micOn)} aria-label="Mic">
          <Icon name={v.micOn ? "mic" : "micOff"} />
        </button>
        <button className={`round ${v.camOn ? "" : "off"}`} onClick={() => call.setCam(!v.camOn)} aria-label="Camera">
          <Icon name={v.camOn ? "cam" : "camOff"} />
        </button>
        {v.camOn && (
          <button className="round mobile-only" onClick={() => call.flipCamera()} aria-label="Flip camera">
            <Icon name="flip" />
          </button>
        )}
        {shareSupported && (
          <button
            className={`round ${v.sharing ? "active" : ""}`}
            onClick={() => (v.sharing ? call.stopShare() : call.startShare())}
            aria-label={v.sharing ? "Stop sharing" : "Share screen"}
          >
            <Icon name={v.sharing ? "stop" : "screen"} />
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

function PeerTile({ p }: { p: PeerView }) {
  const status = p.connection === "connected" ? null : p.connection === "failed" ? "Reconnecting…" : "Connecting…";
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

function Mixer({ call, v, onClose }: { call: Call; v: CallView; onClose: () => void }) {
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
        hint="How loud the shared reels are for you"
        value={v.reelsVolume}
        max={2}
        onChange={(x) => call.setReelsVolume(x)}
      />

      {v.peers.map((p) => (
        <Slider
          key={p.id}
          label={`${p.name}’s voice`}
          hint="Only changes it for you"
          value={p.voiceVolume}
          max={3}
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
