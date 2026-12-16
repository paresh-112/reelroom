"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Call, CallView, PeerView } from "@/lib/call";
import {
  LEGACY_FX, LOVING, ROUGH, STICKERS, THROWS, addHeart, heartsToday, newId, parseMsg, prefs, recvLimiter, sendLimiter, vibrate, Limiter,
  type Kind, type StrikeMsg,
} from "@/lib/strikes";
import { EFFECTS, play, vibrationFor, type Handle } from "@/lib/strikeEffects";

/* Love Strikes, React side: the overlay layer, sending/receiving, the tray, and the panels.
   Drawing lives in lib/strikeEffects.ts. A face is any element with data-face="<peerId>" (data-face-self for mine). */

const AMBIENT = new Set<Kind>(["rain_hearts", "rain_petals", "rain_confetti", "rain_fireworks", "wish", "wished", "touch"]);
const CONTROL = new Set<Kind>(["touch", "untouch", "wished"]);
const NOTE: Partial<Record<Kind, string>> = {
  ripple: "is missing you", wish: "sent a shooting star", wished: "made a wish", touch: "wants to touch hearts with you",
  rain_hearts: "sent you a rain of hearts", rain_petals: "sent you rose petals", rain_confetti: "threw confetti", rain_fireworks: "set off fireworks",
};

const faceEl = (id: string, selfId: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(id === selfId ? "[data-face-self]" : `[data-face="${CSS.escape(id)}"]`);

export type StrikeCtl = ReturnType<typeof useStrikes>;

export function useStrikes({
  call, v, people, couple, toast,
}: {
  call: Call;
  v: CallView;
  people: PeerView[];
  couple: boolean;
  toast: (t: string, ms?: number) => void;
}) {
  const layerRef = useRef<HTMLDivElement>(null);
  const vRef = useRef(v);
  vRef.current = v;
  const [playful, setPlayfulS] = useState(() => prefs.playful(couple));
  const [sound, setSoundS] = useState(() => prefs.sound());
  const [calm, setCalmS] = useState(() => prefs.calm());
  const [muted, setMutedS] = useState<string[]>(() => prefs.muted());
  const [hearts, setHearts] = useState(() => heartsToday());
  const [target, setTarget] = useState<string | null>(null);
  const [faceTray, setFaceTray] = useState<string | null>(null);
  const [wishOpen, setWishOpen] = useState(false);
  const [touchUI, setTouchUI] = useState({ mine: false, peer: "", merged: false });
  const set = useRef({ playful, sound, calm, muted });
  set.current = { playful, sound, calm, muted };

  const tid = target && people.some((p) => p.id === target) ? target : (people[0]?.id ?? null);
  const sendLim = useRef(sendLimiter());
  const ctlLim = useRef(new Limiter(120, 20, 5000));
  const recvLims = useRef(new Map<string, Limiter>());
  const recvCtl = useRef(new Map<string, Limiter>());
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const level = useCallback(() => {
    const w = vRef.current;
    if (!set.current.sound || w.reelsVolume <= 0) return 0; // sound settings: reels at 0% means the app is muted
    return Math.min(1, w.reelsVolume) * (w.duck && w.peers.some((p) => p.speaking) ? 0.3 : 1); // ducking: quieter while someone talks
  }, []);

  /** Draw one strike. `from` is null when I threw it. Returns the handle (long effects can be stopped). */
  const show = useCallback(
    (m: StrikeMsg, from: { id: string; name: string } | null): Handle | null => {
      const w = vRef.current;
      const layer = layerRef.current;
      if (!layer) return null;
      const s = set.current;
      const mine = !!from && m.to === w.selfId;
      let kind = m.kind;
      if (from && ROUGH.has(kind) && !s.playful) kind = "heart"; // "Playful hits" off: a gentle heart instead
      const ambient = AMBIENT.has(kind);
      const toEl = ambient ? null : kind === "ripple" && from ? faceEl(from.id, w.selfId) : faceEl(m.to, w.selfId);
      const name = from?.name ?? "You";
      if (w.listenMode || document.hidden || (!ambient && !toEl)) {
        // Nothing to draw on: say it in words (and buzz) instead.
        if (from && (mine || ambient || kind === "ripple")) {
          const e = EFFECTS[kind];
          toastRef.current(`${e.icon} ${name} ${NOTE[kind] ?? (kind === "plane" ? `sent you a note: “${m.text}”` : `sent you ${/^[aeiou]/i.test(e.label) ? "an" : "a"} ${e.label.toLowerCase()}`)}`, 4000);
          if (mine) vibrate(vibrationFor(kind));
        }
        return null;
      }
      const h = play({
        kind, id: m.id, layer, toEl, mine, name, text: m.text, calm: s.calm, saver: w.quality === "saver", level,
        fromEl: from ? faceEl(from.id, w.selfId) : faceEl(w.selfId, w.selfId),
      });
      if (!h) return null;
      if (kind === "wish") {
        setWishOpen(true);
        setTimeout(() => setWishOpen(false), 3600);
      }
      if (LOVING.has(kind) && kind !== "touch") setHearts(addHeart());
      if (mine) vibrate(vibrationFor(kind));
      return h;
    },
    [level],
  );

  /** Throw / send. `to` = a person's id (mine = a try-out on myself), "" for things that go to the whole room. */
  const send = useCallback(
    (kind: Kind, to: string, text?: string): boolean => {
      const w = vRef.current;
      const sticker = (STICKERS as readonly string[]).includes(kind);
      const preview = to === w.selfId && !sticker && !AMBIENT.has(kind);
      if (!CONTROL.has(kind) ? !sendLim.current.ok() : !ctlLim.current.ok()) {
        toastRef.current("Easy there 😄", 1100);
        return false;
      }
      const m: StrikeMsg = { kind, id: newId(), to, ...(text ? { text } : {}) };
      if (!preview) call.sendApp("strike", m);
      show(m, null);
      return true;
    },
    [call, show],
  );

  /** A throw at a person (default: the partner). */
  const throwAt = useCallback(
    (kind: Kind, to?: string | null) => {
      const t = to ?? tid;
      if (!t) {
        toastRef.current("Nobody here yet. Try it on yourself from the tray 🪞", 2200);
        return false;
      }
      setFaceTray(null);
      return send(kind, t);
    },
    [send, tid],
  );

  // ---- receiving ----
  useEffect(() => {
    const ok = (id: string) => {
      const map = recvLims.current;
      if (!map.has(id)) map.set(id, recvLimiter());
      return map.get(id)!.ok();
    };
    const okCtl = (id: string) => {
      if (!recvCtl.current.has(id)) recvCtl.current.set(id, new Limiter(100, 20, 5000));
      return recvCtl.current.get(id)!.ok();
    };
    const peerOk = (id: string) => vRef.current.peers.some((p) => p.id === id && !p.screenOnly); // only people who are in the room
    const offStrike = call.onApp("strike", (p, from) => {
      if (!peerOk(from.id)) return;
      const m = parseMsg(p);
      if (!m) return;
      if (!(CONTROL.has(m.kind) ? okCtl(from.id) : ok(from.id))) return; // flood: drop
      if (set.current.muted.includes(from.name) && !(m.kind === "touch" || m.kind === "untouch")) return;
      const w = vRef.current;
      if (m.to && m.to !== w.selfId && !w.peers.some((x) => x.id === m.to) && !AMBIENT.has(m.kind)) return;
      if (m.kind === "touch") return void onPeerHold(from.id, true);
      if (m.kind === "untouch") return void onPeerHold(from.id, false);
      if (m.kind === "wished") {
        toastRef.current(`✨ ${from.name} made a wish`, 2500);
        return void show(m, from);
      }
      show(m, from);
    });
    // Old app versions: {e: "💗"} means "a heart for you".
    const offFx = call.onApp("fx", (p, from) => {
      const k = LEGACY_FX[p?.e as string];
      if (!k || !peerOk(from.id) || !ok(from.id) || set.current.muted.includes(from.name)) return;
      show({ kind: k, id: newId(), to: vRef.current.selfId }, from);
    });
    return () => {
      offStrike();
      offFx();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call, show]);

  // ---- touch together: both hold the heart button at the same time ----
  const myDown = useRef(false);
  const peerDown = useRef(new Map<string, number>());
  const merged = useRef<Handle | null>(null);
  const keep = useRef<ReturnType<typeof setInterval> | null>(null);
  const sync = useCallback(() => {
    const peer = [...peerDown.current.keys()][0] ?? "";
    const want = myDown.current && !!peer;
    if (want && !merged.current) {
      merged.current = show({ kind: "touch", id: newId(), to: "" }, null);
      if (merged.current) setHearts(addHeart());
    } else if (!want && merged.current) {
      merged.current.stop();
      merged.current = null;
      toastRef.current("💞 Hearts touched", 2000);
    }
    setTouchUI({ mine: myDown.current, peer, merged: !!merged.current });
  }, [show]);
  const onPeerHold = (id: string, down: boolean) => {
    if (down) {
      const at = Date.now();
      peerDown.current.set(id, at);
      setTimeout(() => peerDown.current.get(id) === at && (peerDown.current.delete(id), sync()), 16000); // lost "let go" message: give up
    } else peerDown.current.delete(id);
    sync();
  };
  const holdStart = useCallback(() => {
    if (myDown.current) return;
    if (vRef.current.peers.filter((p) => !p.screenOnly).length === 0) return void toastRef.current("Nobody here to touch hearts with yet", 2000);
    myDown.current = true;
    call.sendApp("strike", { kind: "touch", id: newId(), to: "" });
    keep.current = setInterval(() => call.sendApp("strike", { kind: "touch", id: newId(), to: "" }), 5000);
    vibrate([30]);
    sync();
  }, [call, sync]);
  const holdEnd = useCallback(() => {
    if (!myDown.current) return;
    myDown.current = false;
    if (keep.current) clearInterval(keep.current);
    call.sendApp("strike", { kind: "untouch", id: newId(), to: "" });
    sync();
  }, [call, sync]);
  useEffect(() => {
    // A friend left while holding: let go.
    const ids = new Set(people.map((p) => p.id));
    let changed = false;
    for (const id of [...peerDown.current.keys()])
      if (!ids.has(id)) {
        peerDown.current.delete(id);
        changed = true;
      }
    if (changed) sync();
  }, [people, sync]);
  useEffect(
    () => () => {
      if (keep.current) clearInterval(keep.current);
      merged.current?.stop();
    },
    [],
  );
  useEffect(() => {
    // Leaving the page while holding counts as letting go.
    const on = () => document.hidden && holdEnd();
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, [holdEnd]);

  /** The heart button: a tap opens the tray, a press-and-hold starts "touch together". */
  const press = useRef<{ timer: ReturnType<typeof setTimeout> | null; held: boolean }>({ timer: null, held: false });
  const heartBtn = (onTap: () => void) => {
    const end = () => {
      if (press.current.timer) clearTimeout(press.current.timer);
      press.current.timer = null;
      if (press.current.held) holdEnd();
      press.current.held = false;
    };
    return {
      onPointerDown: () => {
        press.current.held = false;
        press.current.timer = setTimeout(() => {
          press.current.held = true;
          holdStart();
        }, 380);
      },
      onPointerUp: () => {
        const wasHeld = press.current.held;
        end();
        if (!wasHeld) onTap();
      },
      onPointerCancel: end,
      onPointerLeave: end,
      onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
      onKeyDown: (e: React.KeyboardEvent) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onTap()),
    };
  };

  const wish = useCallback(() => {
    setWishOpen(false);
    send("wished", "");
  }, [send]);

  return {
    layerRef, show, send, throwAt, tid, setTarget, faceTray, openFace: setFaceTray, wishOpen, wish, touchUI, heartBtn, hearts,
    playful, sound, calm, muted,
    setPlayful: (on: boolean) => (prefs.setPlayful(on), setPlayfulS(on)),
    setSound: (on: boolean) => (prefs.setSound(on), setSoundS(on)),
    setCalm: (on: boolean) => (prefs.setCalm(on), setCalmS(on)),
    toggleMute: (name: string) => {
      const next = set.current.muted.includes(name) ? set.current.muted.filter((n) => n !== name) : [...set.current.muted, name];
      prefs.setMuted(next);
      setMutedS(next);
    },
  };
}

// ---------------------------------------------------------------- the overlay

/** One fixed layer above video, faces and the control bar, below sheets and dialogs. It never takes a touch. */
export function StrikeLayer({ ctl }: { ctl: StrikeCtl }) {
  return <div ref={ctl.layerRef} className="strike-layer" aria-hidden="true" />;
}

/** Small floating notes: make-a-wish button, touch-together hints. */
export function StrikeNotes({ ctl, people, selfName }: { ctl: StrikeCtl; people: PeerView[]; selfName: string }) {
  const t = ctl.touchUI;
  const other = people.find((p) => p.id === t.peer)?.name ?? "them";
  void selfName;
  return (
    <>
      {ctl.wishOpen && (
        <button className="wish-btn" onClick={ctl.wish}>
          ✨ Make a wish
        </button>
      )}
      {!t.merged && (t.mine || t.peer) && (
        <div className="touch-note" role="status">
          {t.mine ? `💞 Holding… waiting for ${people[0]?.name ?? "them"}` : `💞 ${other} wants to touch hearts. Press and hold 💗`}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- tray

export function StrikeTray({
  ctl, people, selfId, face, onClose, onSettings,
}: {
  ctl: StrikeCtl;
  people: PeerView[];
  selfId: string;
  face: string | null; // opened over this face
  onClose: () => void;
  onSettings: () => void;
}) {
  const [self, setSelf] = useState(face === selfId);
  const dragged = useRef(false);
  const dest = self ? selfId : (face ?? ctl.tid);
  const destName = dest === selfId ? "yourself" : (people.find((p) => p.id === dest)?.name ?? "…");
  const go = (k: Kind, to: string | null) => {
    if (!ctl.throwAt(k, to)) return;
    if (face) onClose();
  };

  // Drag an emoji onto any face (mouse or touch). A short tap just throws at the chosen person.
  const drag = (k: Kind, icon: string) => (e: React.PointerEvent<HTMLButtonElement>) => {
    const btn = e.currentTarget;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let ghost: HTMLElement | null = null;
    let over: HTMLElement | null = null;
    dragged.current = false;
    try {
      btn.setPointerCapture(e.pointerId);
    } catch {}
    const hoverAt = (x: number, y: number) => {
      const f = document.elementsFromPoint(x, y).find((n) => n instanceof HTMLElement && n.dataset.face) as HTMLElement | undefined;
      if (f !== over) {
        over?.classList.remove("drop-target");
        f?.classList.add("drop-target");
        over = f ?? null;
      }
    };
    const move = (ev: PointerEvent) => {
      if (!ghost && Math.hypot(ev.clientX - x0, ev.clientY - y0) > 10) {
        dragged.current = true;
        ghost = document.createElement("div");
        ghost.className = "drag-ghost";
        ghost.textContent = icon;
        document.body.appendChild(ghost);
      }
      if (ghost) {
        ghost.style.transform = `translate(${ev.clientX}px,${ev.clientY}px) translate(-50%,-50%) scale(1.3)`;
        hoverAt(ev.clientX, ev.clientY);
      }
    };
    const up = (ev: PointerEvent) => {
      btn.removeEventListener("pointermove", move);
      btn.removeEventListener("pointerup", up);
      btn.removeEventListener("pointercancel", up);
      ghost?.remove();
      over?.classList.remove("drop-target");
      if (dragged.current && ev.type === "pointerup" && over) go(k, over.dataset.face ?? null);
      setTimeout(() => (dragged.current = false), 0);
    };
    btn.addEventListener("pointermove", move);
    btn.addEventListener("pointerup", up);
    btn.addEventListener("pointercancel", up);
  };

  let style: React.CSSProperties | undefined;
  if (face) {
    const r = faceEl(face, selfId)?.getBoundingClientRect();
    const W = document.documentElement.clientWidth;
    const H = document.documentElement.clientHeight;
    if (r) style = { left: Math.min(Math.max(r.left + r.width / 2, 150), W - 150), top: Math.min(Math.max(r.top + 8, 8), Math.max(8, H - 330)), bottom: "auto" };
  }
  return (
    <aside className={`sheet tray ${face ? "face-tray" : ""}`} style={style} aria-label="Strikes">
      <div className="sheet-head">
        <strong>{face ? `💥 ${destName === "yourself" ? "Try it on yourself" : `For ${destName}`}` : "💥 Throw something"}</strong>
        <button className="ghost" onClick={onClose}>
          {face ? "Close" : "Done"}
        </button>
      </div>
      {!face && people.length > 1 && !self && (
        <div className="chips" role="group" aria-label="Who">
          {people.map((p) => (
            <button key={p.id} className={`chip ${ctl.tid === p.id ? "on" : ""}`} onClick={() => ctl.setTarget(p.id)}>
              {p.name}
            </button>
          ))}
        </div>
      )}
      <div className="tray-grid" role="group" aria-label="Things to throw">
        {THROWS.map((k) => (
          <button
            key={k}
            data-strike={k}
            className="tray-item"
            onPointerDown={drag(k, EFFECTS[k].icon)}
            onClick={() => !dragged.current && go(k, dest)}
            aria-label={`${EFFECTS[k].label} to ${destName}`}
          >
            <span className="tray-icon">{EFFECTS[k].icon}</span>
            <span>{EFFECTS[k].label}</span>
          </button>
        ))}
      </div>
      <div className="tray-foot">
        {!face && (
          <button className={`ghost ${self ? "on" : ""}`} onClick={() => setSelf((s) => !s)} aria-pressed={self}>
            🪞 Try it on myself
          </button>
        )}
        <button className="ghost" onClick={onSettings} aria-label="Effect settings">
          ⚙️
        </button>
        <span className="hint">💗 {ctl.hearts} today</span>
      </div>
      {!face && <p className="hint">Drag an emoji onto any face. Press and hold 💗 together with someone to touch hearts.</p>}
    </aside>
  );
}

// ---------------------------------------------------------------- animations panel

export function AnimPanel({ ctl, people, selfId, onClose }: { ctl: StrikeCtl; people: PeerView[]; selfId: string; onClose: () => void }) {
  const [note, setNote] = useState("");
  const [onMe, setOnMe] = useState(people.length === 0);
  const sticker = (k: Kind) => ctl.send(k, onMe || !ctl.tid ? selfId : ctl.tid);
  const ambient: [Kind, string][] = [["rain_hearts", "🌧️"], ["rain_petals", "🌸"], ["rain_confetti", "🎉"], ["rain_fireworks", "🎆"], ["wish", "🌠"], ["ripple", "🫶"]];
  const sendNote = (e: React.FormEvent) => {
    e.preventDefault();
    const t = note.trim().slice(0, 60);
    if (!t || !ctl.tid) return;
    if (ctl.send("plane", ctl.tid, t)) setNote("");
  };
  return (
    <aside className="sheet anim" aria-label="Animations">
      <div className="sheet-head">
        <strong>✨ Animations</strong>
        <button className="ghost" onClick={onClose}>
          Done
        </button>
      </div>
      <div className="more-grid">
        {ambient.map(([k, icon]) => (
          <button key={k} className="more-item" data-strike={k} onClick={() => ctl.send(k, k === "ripple" ? (ctl.tid ?? "") : "")} aria-label={EFFECTS[k].label}>
            <span className="more-icon">{icon}</span>
            <span>{EFFECTS[k].label}</span>
          </button>
        ))}
      </div>
      <form className="note-form" onSubmit={sendNote}>
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={60} placeholder="Love note (60 letters) ✈️" aria-label="Love note" />
        <button className="primary" disabled={!note.trim() || !ctl.tid}>
          Send
        </button>
      </form>
      <div>
        <strong className="small">Face stickers</strong>
        <div className="chips">
          <button className={`chip ${!onMe ? "on" : ""}`} disabled={people.length === 0} onClick={() => setOnMe(false)}>
            On {people.length === 1 ? people[0].name : "them"}
          </button>
          <button className={`chip ${onMe ? "on" : ""}`} onClick={() => setOnMe(true)}>
            On me
          </button>
        </div>
        <div className="chips">
          {STICKERS.map((k) => (
            <button key={k} className="chip" data-strike={k} onClick={() => sticker(k)}>
              {EFFECTS[k].icon} {EFFECTS[k].label}
            </button>
          ))}
        </div>
      </div>
      <p className="hint">💗 {ctl.hearts} hearts today (counted on this device only)</p>
    </aside>
  );
}

// ---------------------------------------------------------------- settings

export function FxSettings({ ctl, people, onClose }: { ctl: StrikeCtl; people: PeerView[]; onClose: () => void }) {
  const row = (label: string, on: boolean, fn: (v: boolean) => void, hint?: string) => (
    <label className="switch">
      <input type="checkbox" checked={on} onChange={(e) => fn(e.target.checked)} />
      <span>
        {label}
        {hint && <small className="hint"> {hint}</small>}
      </span>
    </label>
  );
  return (
    <aside className="sheet fxset" aria-label="Effect settings">
      <div className="sheet-head">
        <strong>⚙️ Effects</strong>
        <button className="ghost" onClick={onClose}>
          Done
        </button>
      </div>
      {row("Playful hits", ctl.playful, ctl.setPlayful, "Off: punches, slaps, bonks, splats and balloons arrive as a gentle heart.")}
      {row("Effects sound", ctl.sound, ctl.setSound, "Follows the app’s volume and lowers while someone talks.")}
      {row("Calm effects", ctl.calm, ctl.setCalm, "Simple fades instead of flying things. Follows your phone’s reduce-motion setting.")}
      {people.length > 0 && <strong className="small">Mute effects from</strong>}
      {people.map((p) => (
        <label key={p.id} className="switch">
          <input type="checkbox" checked={ctl.muted.includes(p.name)} onChange={() => ctl.toggleMute(p.name)} />
          <span>{p.name}</span>
        </label>
      ))}
      <p className="hint">Data saver (in Sound settings) also uses fewer particles.</p>
    </aside>
  );
}

