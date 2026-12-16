"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Call, CallView, PeerView } from "@/lib/call";
import { DECKS, DECK_IDS, type DeckId } from "@/lib/cards";

/* Small features that ride on the call's data channel. Everything is ephemeral and stays on the two devices. */

// ---------------------------------------------------------------- toasts

export function useToasts() {
  const [list, setList] = useState<{ id: number; text: string }[]>([]);
  const n = useRef(0);
  const push = useCallback((text: string, ms = 3000) => {
    const id = ++n.current;
    setList((l) => [...l.slice(-2), { id, text }]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), ms);
  }, []);
  return { list, push };
}
export function Toasts({ list }: { list: { id: number; text: string }[] }) {
  return (
    <div className="toasts" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className="toast">
          {t.text}
        </div>
      ))}
    </div>
  );
}

export function useNow(ms: number) {
  const [n, setN] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setN(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return n;
}

/** "🕒 11:40 pm there", only when their time zone shows a different time than mine. */
export function thereTime(tz: string, now: number): string | null {
  if (!tz) return null;
  try {
    const mine = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const f = (z: string) => new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: z }).format(now);
    if (tz === mine || f(tz) === f(mine)) return null;
    return `🕒 ${f(tz).toLowerCase()} there`;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- hearts, kisses, reactions

const FX_OK = new Set(["💗", "💋", "🤗", "😂", "😍", "😮", "🔥", "👏"]);
type Fx = { id: number; e: string; x: number; dx: number; d: number; delay: number; s: number };

export function useFx(call: Call, enabled: boolean) {
  const [items, setItems] = useState<Fx[]>([]);
  const n = useRef(0);
  const live = useRef(enabled);
  live.current = enabled;
  const burst = useCallback((e: string, count: number) => {
    if (!live.current) return;
    const add: Fx[] = Array.from({ length: count }, () => ({
      id: ++n.current,
      e,
      x: 8 + Math.random() * 84,
      dx: (Math.random() - 0.5) * 70,
      d: 2200 + Math.random() * 1200,
      delay: Math.random() * 300,
      s: 24 + Math.random() * 22,
    }));
    setItems((l) => [...l, ...add].slice(-36));
    setTimeout(() => setItems((l) => l.filter((i) => !add.includes(i))), 3800);
  }, []);
  useEffect(() => call.onApp("fx", (p) => FX_OK.has(p?.e) && burst(p.e, 6)), [call, burst]);
  const send = useCallback(
    (e: string) => {
      if (!FX_OK.has(e)) return;
      call.sendApp("fx", { e });
      burst(e, 7);
    },
    [call, burst],
  );
  return { items, send };
}
export function FxLayer({ items }: { items: Fx[] }) {
  return (
    <div className="fx" aria-hidden="true">
      {items.map((i) => (
        <span
          key={i.id}
          className="fx-item"
          style={{ left: `${i.x}%`, fontSize: i.s, animationDuration: `${i.d}ms`, animationDelay: `${i.delay}ms`, ["--dx" as string]: `${i.dx}px` }}
        >
          {i.e}
        </span>
      ))}
    </div>
  );
}

/** Cheap CSS-only floating hearts behind the call (couple theme). Paused when hidden or in movie mode. */
export function FloatingHearts({ paused }: { paused: boolean }) {
  return (
    <div className={`hearts ${paused ? "paused" : ""}`} aria-hidden="true">
      {Array.from({ length: 9 }, (_, i) => (
        <span key={i} style={{ left: `${6 + i * 11}%`, animationDelay: `${-i * 2.1}s`, animationDuration: `${14 + (i % 4) * 3}s`, fontSize: 14 + (i % 3) * 8 }}>
          {i % 3 === 0 ? "💗" : i % 3 === 1 ? "💕" : "♥"}
        </span>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- thinking of you

export function useNudge(call: Call, push: (t: string, ms?: number) => void) {
  const last = useRef(0);
  useEffect(
    () =>
      call.onApp("nudge", (_p, from) => {
        push(`💗 ${from.name} is thinking of you`, 4000);
        try {
          navigator.vibrate?.([200, 100, 200]); // Android only; iPhone ignores it
        } catch {}
      }),
    [call, push],
  );
  return useCallback(() => {
    const now = Date.now();
    if (now - last.current < 3000) return push("Give it a moment before the next one", 1500);
    last.current = now;
    call.sendApp("nudge", {});
    push("💗 Sent", 1500);
  }, [call, push]);
}

// ---------------------------------------------------------------- cards

export type Card = { d: DeckId; i: number };
export function useCards(call: Call, onRemote: () => void) {
  const [card, setCard] = useState<Card | null>(null);
  useEffect(
    () =>
      call.onApp("card", (p) => {
        if (p && DECK_IDS.includes(p.d) && Number.isInteger(p.i) && p.i >= 0 && p.i < DECKS[p.d as DeckId].cards.length) {
          setCard({ d: p.d, i: p.i });
          onRemote();
        }
      }),
    [call, onRemote],
  );
  const show = useCallback(
    (c: Card) => {
      setCard(c);
      call.sendApp("card", c);
    },
    [call],
  );
  return { card, show };
}

export function CardsPanel({ card, show, onClose }: { card: Card | null; show: (c: Card) => void; onClose: () => void }) {
  const deck: DeckId = card?.d ?? "deep";
  const n = DECKS[deck].cards.length;
  const draw = (d: DeckId, i?: number) => show({ d, i: i ?? Math.floor(Math.random() * DECKS[d].cards.length) });
  return (
    <aside className="sheet cards" aria-label="Cards">
      <div className="sheet-head">
        <strong>Cards</strong>
        <button className="ghost" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="chips">
        {DECK_IDS.map((d) => (
          <button key={d} className={`chip ${card?.d === d ? "on" : ""}`} onClick={() => draw(d)}>
            {DECKS[d].emoji} {DECKS[d].title}
          </button>
        ))}
      </div>
      {card ? (
        <div className="card-face" data-card={`${card.d}:${card.i}`}>
          <small>
            {DECKS[card.d].title} · {card.i + 1}/{n}
          </small>
          <p>{DECKS[card.d].cards[card.i]}</p>
        </div>
      ) : (
        <p className="hint">Pick a deck. The same card shows on both screens.</p>
      )}
      {card && (
        <div className="row">
          <button className="secondary" onClick={() => draw(deck, (card.i + 1) % n)}>
            Next
          </button>
          <button className="secondary" onClick={() => draw(deck)}>
            Shuffle
          </button>
        </div>
      )}
    </aside>
  );
}

// ---------------------------------------------------------------- goodnight timer

export function useGoodnight(call: Call, v: CallView, push: (t: string, ms?: number) => void, stopMyShare: () => void) {
  const [endAt, setEndAt] = useState<number | null>(null);
  const now = useNow(endAt ? 250 : 60_000);
  const remain = endAt ? Math.max(0, (endAt - now) / 1000) : null;
  const fade = remain === null ? 1 : Math.min(1, remain / 30);
  const stopped = useRef(false);

  useEffect(() => {
    call.setFade(fade);
  }, [call, fade]);
  useEffect(() => {
    if (remain === 0 && !stopped.current) {
      stopped.current = true;
      if (v.sharing || v.nativeSharing) stopMyShare();
    }
    if (remain === null) stopped.current = false;
  }, [remain, v.sharing, v.nativeSharing, stopMyShare]);
  useEffect(() => () => call.setFade(1), [call]);

  const start = useCallback(
    (ms: number, everyone: boolean) => {
      setEndAt(ms > 0 ? Date.now() + ms : null);
      if (everyone) call.sendApp("gn", { ms });
    },
    [call],
  );
  useEffect(
    () =>
      call.onApp("gn", (p, from) => {
        const ms = Number(p?.ms);
        if (!Number.isFinite(ms) || ms < 0 || ms > 4 * 3600_000) return;
        setEndAt(ms > 0 ? Date.now() + ms : null);
        push(ms > 0 ? `🌙 ${from.name} set a goodnight timer: ${Math.round(ms / 60000) || "<1"} min` : `🌙 ${from.name} turned the goodnight timer off`, 4000);
      }),
    [call, push],
  );
  return { endAt, remain, start, wake: () => setEndAt(null) };
}

export function GoodnightPanel({
  active,
  remain,
  start,
  onClose,
  test,
}: {
  active: boolean;
  remain: number | null;
  start: (ms: number, everyone: boolean) => void;
  onClose: () => void;
  test: boolean;
}) {
  const [everyone, setEveryone] = useState(true);
  const go = (ms: number) => {
    start(ms, everyone);
    onClose();
  };
  return (
    <aside className="sheet" aria-label="Goodnight timer">
      <div className="sheet-head">
        <strong>🌙 Goodnight timer</strong>
        <button className="ghost" onClick={onClose}>
          Close
        </button>
      </div>
      <p className="hint">
        {active && remain !== null ? `Ends in ${Math.ceil(remain / 60)} min.` : "The sound fades, the screen dims and any share stops. Tap the screen to wake it."}
      </p>
      <div className="chips">
        {[15, 30, 60].map((m) => (
          <button key={m} className="chip" onClick={() => go(m * 60_000)}>
            {m} min
          </button>
        ))}
        {test && (
          <button className="chip" onClick={() => go(40_000)} data-test="gn-test">
            40 s (test)
          </button>
        )}
        <button className="chip" onClick={() => go(0)}>
          Off
        </button>
      </div>
      <label className="switch">
        <input type="checkbox" checked={everyone} onChange={(e) => setEveryone(e.target.checked)} />
        <span>For everyone (sends the timer to the others)</span>
      </label>
    </aside>
  );
}

export function GoodnightOverlay({ remain, onWake }: { remain: number | null; onWake: () => void }) {
  const now = useNow(10_000);
  if (remain === null || remain > 30) return null;
  const dim = Math.min(1, 1 - remain / 30);
  return (
    <div className="goodnight" style={{ opacity: dim }} onPointerDown={onWake} role="button" aria-label="Tap to wake the screen">
      <div className="gn-text">Goodnight 🌙</div>
      <div className="gn-clock">{new Date(now).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</div>
    </div>
  );
}

// ---------------------------------------------------------------- chat

export type ChatMsg = { id: number; name: string; mine: boolean; text: string };
export function useChat(call: Call, open: boolean) {
  const [msgs, setMsgs] = useState<ChatMsg[]>([]);
  const [unread, setUnread] = useState(0);
  const n = useRef(0);
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    if (open) setUnread(0);
  }, [open]);
  useEffect(
    () =>
      call.onApp("chat", (p, from) => {
        const text = typeof p?.t === "string" ? p.t.slice(0, 500) : "";
        if (!text.trim()) return;
        setMsgs((l) => [...l.slice(-199), { id: ++n.current, name: from.name, mine: false, text }]);
        if (!openRef.current) setUnread((u) => u + 1);
      }),
    [call],
  );
  const send = useCallback(
    (raw: string) => {
      const text = raw.trim().slice(0, 500);
      if (!text) return;
      call.sendApp("chat", { t: text });
      setMsgs((l) => [...l.slice(-199), { id: ++n.current, name: "You", mine: true, text }]);
    },
    [call],
  );
  return { msgs, unread, send };
}

export function ChatPanel({ msgs, send, onClose }: { msgs: ChatMsg[]; send: (t: string) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "end" });
  }, [msgs.length]);
  return (
    <aside className="sheet chat" aria-label="Chat">
      <div className="sheet-head">
        <strong>Chat</strong>
        <button className="ghost" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="chat-list">
        {msgs.length === 0 && <p className="hint">Messages disappear when you leave the room. Nothing is saved.</p>}
        {msgs.map((m) => (
          <div key={m.id} className={`msg ${m.mine ? "mine" : ""}`}>
            {!m.mine && <b>{m.name}</b>}
            <span className="msg-text">{m.text}</span>
          </div>
        ))}
        <div ref={end} />
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
          setText("");
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value.slice(0, 500))} maxLength={500} placeholder="Say something" aria-label="Message" />
        <button className="secondary">Send</button>
      </form>
    </aside>
  );
}

// ---------------------------------------------------------------- memory photo (stays on the device)

async function frameOf(stream: MediaStream | null): Promise<HTMLVideoElement | null> {
  if (!stream || !stream.getVideoTracks().length) return null;
  const el = document.createElement("video");
  el.muted = true;
  el.playsInline = true;
  el.srcObject = stream;
  try {
    await el.play();
  } catch {}
  for (let i = 0; i < 30 && (el.readyState < 2 || !el.videoWidth); i++) await new Promise((r) => setTimeout(r, 100));
  return el.videoWidth ? el : null;
}

export async function makeMemoryPhoto(mine: { name: string; stream: MediaStream | null }, theirs: { name: string; stream: MediaStream | null }[]): Promise<Blob | null> {
  const people = [mine, ...theirs.slice(0, 1)];
  const W = 1200;
  const H = 760;
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const g = cv.getContext("2d")!;
  const bg = g.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#ff7aa8");
  bg.addColorStop(1, "#8a5bff");
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  g.fillStyle = "rgba(255,255,255,.85)";
  g.font = "34px sans-serif";
  g.textAlign = "center";
  for (let x = 40; x < W; x += 70) {
    g.fillText("♥", x, 44);
    g.fillText("♥", x, H - 14);
  }
  for (let y = 110; y < H - 40; y += 70) {
    g.fillText("♥", 28, y);
    g.fillText("♥", W - 28, y);
  }
  const fw = 520;
  const fh = 560;
  const gap = 60;
  const x0 = (W - (fw * people.length + gap * (people.length - 1))) / 2;
  for (let k = 0; k < people.length; k++) {
    const x = x0 + k * (fw + gap);
    const y = 90;
    g.save();
    g.beginPath();
    g.roundRect(x, y, fw, fh, 32);
    g.clip();
    g.fillStyle = "#2b1d3d";
    g.fillRect(x, y, fw, fh);
    const el = await frameOf(people[k].stream);
    if (el) {
      const s = Math.max(fw / el.videoWidth, fh / el.videoHeight);
      g.drawImage(el, x + (fw - el.videoWidth * s) / 2, y + (fh - el.videoHeight * s) / 2, el.videoWidth * s, el.videoHeight * s);
      el.srcObject = null;
    } else {
      g.fillStyle = "#ffffff33";
      g.beginPath();
      g.arc(x + fw / 2, y + fh / 2, 90, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = "#fff";
      g.font = "bold 96px sans-serif";
      g.fillText(people[k].name.slice(0, 1).toUpperCase(), x + fw / 2, y + fh / 2 + 32);
    }
    g.restore();
    g.fillStyle = "#fff";
    g.font = "bold 40px sans-serif";
    g.textAlign = "center";
    g.fillText(people[k].name, x + fw / 2, y + fh + 52);
  }
  g.font = "28px sans-serif";
  g.fillText(`💗 ${new Date().toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })} 💗`, W / 2, H - 46);
  return new Promise((r) => cv.toBlob((b) => r(b), "image/jpeg", 0.92));
}

export function PhotoPanel({ mine, theirs, onClose }: { mine: { name: string; stream: MediaStream | null }; theirs: { name: string; stream: MediaStream | null }[]; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [busy, setBusy] = useState(true);
  const run = useRef(0);
  const take = useCallback(async () => {
    const id = ++run.current;
    setBusy(true);
    const b = await makeMemoryPhoto(mine, theirs);
    if (id !== run.current) return;
    setBlob(b);
    setUrl((old) => {
      if (old) URL.revokeObjectURL(old);
      return b ? URL.createObjectURL(b) : null;
    });
    setBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    void take();
    return () => {
      run.current++;
    };
  }, [take]);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  const file = () => (blob ? new File([blob], `reelroom-${new Date().toISOString().slice(0, 10)}.jpg`, { type: "image/jpeg" }) : null);
  const save = () => {
    if (!url) return;
    const a = document.createElement("a");
    a.href = url;
    a.download = file()!.name;
    a.click();
  };
  const f = file();
  const canShare = !!f && typeof navigator.canShare === "function" && navigator.canShare({ files: [f] });
  return (
    <aside className="sheet photo" aria-label="Memory photo">
      <div className="sheet-head">
        <strong>📸 Memory photo</strong>
        <button className="ghost" onClick={onClose}>
          Close
        </button>
      </div>
      {busy && <p className="hint">Taking the picture…</p>}
      {url && <img src={url} alt="Memory photo preview" className="photo-img" />}
      <p className="hint">Saved only on this device. It is never uploaded.</p>
      <div className="row">
        <button className="secondary" onClick={save} disabled={!url}>
          Save
        </button>
        {canShare && (
          <button className="secondary" onClick={() => void navigator.share({ files: [f!], title: "Our memory" }).catch(() => {})}>
            Share
          </button>
        )}
        <button className="secondary" onClick={() => void take()}>
          Retake
        </button>
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------- host: knocks and people

export function ConfirmButton({ label, ask, onYes, className }: { label: string; ask?: string; onYes: () => void; className?: string }) {
  const [open, setOpen] = useState(false);
  return open ? (
    <span className="confirm">
      {ask ?? "Sure?"}
      <button className="tool danger" onClick={() => (setOpen(false), onYes())}>
        Yes
      </button>
      <button className="tool" onClick={() => setOpen(false)}>
        No
      </button>
    </span>
  ) : (
    <button className={className ?? "tool"} onClick={() => setOpen(true)} aria-label={label} title={label}>
      {label === "Remove" ? "✕" : label}
    </button>
  );
}

export function KnockBanner({ call, v }: { call: Call; v: CallView }) {
  const [rem, setRem] = useState<Record<string, boolean>>({});
  const list = v.secure?.pending ?? [];
  if (!list.length) return null;
  return (
    <div className="knocks" role="alert">
      {list.map((k) => (
        <div className="knock" key={k.key}>
          <span className="knock-name">💌 {k.name} wants to join</span>
          <label className="switch small">
            <input type="checkbox" checked={rem[k.key] ?? true} onChange={(e) => setRem({ ...rem, [k.key]: e.target.checked })} />
            <span>Remember this person</span>
          </label>
          <div className="row">
            <button className="primary" onClick={() => void call.admit(k.key, rem[k.key] ?? true)}>
              Admit
            </button>
            <button className="secondary" onClick={() => void call.decline(k.key)}>
              Decline
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

export function PeoplePanel({
  call,
  v,
  people,
  isHost,
  now,
  onInvite,
  onEnd,
  onClose,
}: {
  call: Call;
  v: CallView;
  people: PeerView[];
  isHost: boolean;
  now: number;
  onInvite: () => void;
  onEnd: () => void;
  onClose: () => void;
}) {
  const s = v.secure;
  return (
    <aside className="sheet people" aria-label="People">
      <div className="sheet-head">
        <strong>People</strong>
        <button className="ghost" onClick={onClose}>
          Done
        </button>
      </div>
      <ul className="plist">
        <li>
          <span>
            You {isHost && <span className="badge">👑 Host</span>}
          </span>
        </li>
        {people.map((p) => (
          <li key={p.id}>
            <span>
              {p.name} {p.host && <span className="badge">👑 Host</span>}
              {thereTime(p.tz, now) && <small className="there"> {thereTime(p.tz, now)}</small>}
            </span>
            {isHost && !p.host && <ConfirmButton label="Remove" ask={`Remove ${p.name}?`} onYes={() => void call.kick(p.id)} />}
          </li>
        ))}
      </ul>
      <button className="ghost" onClick={onInvite}>
        Copy invite link
      </button>
      {isHost && s && (
        <>
          {s.pending.map((k) => (
            <div key={k.key} className="knock">
              <span>💌 {k.name} wants to join</span>
              <div className="row">
                <button className="primary" onClick={() => void call.admit(k.key, true)}>
                  Admit + remember
                </button>
                <button className="secondary" onClick={() => void call.decline(k.key)}>
                  Decline
                </button>
              </div>
            </div>
          ))}
          <label className="switch">
            <input type="checkbox" checked={s.locked} onChange={(e) => call.setLock(e.target.checked)} />
            <span>Lock room (new people are turned away)</span>
          </label>
          <div>
            <strong className="small">Trusted people</strong>
            {s.trusted.length === 0 && <p className="hint">Nobody yet. Tick “Remember this person” when you admit someone.</p>}
            <ul className="plist">
              {s.trusted.map((t) => (
                <li key={t.id}>
                  <span>{t.name}</span>
                  <button className="tool" onClick={() => call.revoke(t.id)}>
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          </div>
          {s.banned.length > 0 && (
            <div>
              <strong className="small">Removed people</strong>
              <ul className="plist">
                {s.banned.map((t) => (
                  <li key={t.id}>
                    <span>{t.name}</span>
                    <button className="tool" onClick={() => call.allowAgain(t.id)}>
                      Allow again
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <ConfirmButton label="End room for everyone" ask="End it for everyone?" onYes={onEnd} className="tool danger" />
        </>
      )}
    </aside>
  );
}
