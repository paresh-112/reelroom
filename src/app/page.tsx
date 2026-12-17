"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { isAndroidApp } from "@/lib/androidBridge";
import { Icon } from "@/components/Icon";
import { ANDROID_APP_ON } from "@/lib/features";
import { hasCrypto, loadIdentity, lsGet, lsSet, makeRoomId, parseRoomId } from "@/lib/crypto";

const WORDS = ["reel", "chai", "masti", "vibe", "scroll", "loop", "chill", "yaar", "cozy", "nest"];
const newSlug = () => `${WORDS[Math.floor(Math.random() * WORDS.length)]}-${Math.random().toString(36).slice(2, 6)}`;

/** Accepts a pasted room link (https://…/room/<id>?t=couple) or just the room code. */
function readLink(input: string): { id: string; theme: string | null } | null {
  let t = input.trim().toLowerCase();
  let theme: string | null = null;
  const m = t.match(/\/room\/([^/?#\s]+)/);
  if (m) {
    t = m[1];
    theme = input.match(/[?&]t=(couple|friends)/i)?.[1]?.toLowerCase() ?? null;
  }
  try {
    t = decodeURIComponent(t);
  } catch {}
  t = t.replace(/[^a-z0-9-]/g, "");
  return parseRoomId(t) ? { id: t, theme } : null;
}

export default function Home() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [theme, setTheme] = useState<"couple" | "friends">("couple");
  const [name, setName] = useState("");
  const [inApp, setInApp] = useState(true);
  const [secure, setSecure] = useState(true);
  const [err, setErr] = useState("");
  const [last, setLast] = useState<{ id: string; theme: string } | null>(null);
  const [showJoin, setShowJoin] = useState(false);
  useEffect(() => {
    setInApp(isAndroidApp());
    setSecure(hasCrypto());
    setName(lsGet("name") ?? "");
    try {
      setLast(JSON.parse(lsGet("lastroom") || "null"));
    } catch {}
  }, []);

  const go = (id: string, t: string | null) => {
    const q = new URLSearchParams(window.location.search);
    if (t) q.set("t", t);
    else q.delete("t");
    router.push(`/room/${id}?${q}`);
  };

  async function start() {
    const host = await loadIdentity("hostkey", true);
    if (!host) return;
    if (name.trim()) lsSet("name", name.trim().slice(0, 24));
    const id = makeRoomId(newSlug(), host.fp);
    lsSet("lastroom", JSON.stringify({ id, theme }));
    go(id, theme);
  }

  const join = (e: React.FormEvent) => {
    e.preventDefault();
    const r = readLink(code);
    if (!r) return setErr("That doesn't look like a ReelRoom link or code.");
    setErr("");
    go(r.id, r.theme);
  };

  return (
    <main className={`center home ${theme === "couple" ? "theme-couple" : ""}`}>
      <div className="card home-card">
        <header className="brand">
          <BrandMark />
          <div>
            <h1>ReelRoom</h1>
            <p className="tagline">Reels are better together.</p>
          </div>
        </header>
        <p className="lead">Faces on, sound mixed your way, private by invitation.</p>
        {!secure ? (
          <p className="banner warn" role="alert">
            Open the secure (https) link. Private rooms can&apos;t start on plain http.
          </p>
        ) : (
          <>
            {last && (
              <button className="resume-pill" onClick={() => go(last.id, last.theme)}>
                <Icon name="back" size={16} />
                <span>
                  Welcome back · <b>{parseRoomId(last.id)?.slug ?? "your room"}</b>
                </span>
              </button>
            )}
            <div className="theme-cards" role="radiogroup" aria-label="Room type">
              <button
                type="button"
                role="radio"
                aria-checked={theme === "couple"}
                className={`theme-card couple ${theme === "couple" ? "on" : ""}`}
                onClick={() => setTheme("couple")}
              >
                <span className="theme-icon"><Icon name="heart" size={22} /></span>
                <b>Couple</b>
                <small>Just the two of you</small>
                {theme === "couple" && <span className="theme-check"><Icon name="check" size={14} /></span>}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={theme === "friends"}
                className={`theme-card friends ${theme === "friends" ? "on" : ""}`}
                onClick={() => setTheme("friends")}
              >
                <span className="theme-icon"><Icon name="people" size={22} /></span>
                <b>Friends</b>
                <small>Up to 4 people</small>
                {theme === "friends" && <span className="theme-check"><Icon name="check" size={14} /></span>}
              </button>
            </div>
            <label className="name-field">
              <span className="name-initial" aria-hidden="true">{(name.trim()[0] || "?").toUpperCase()}</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={24} placeholder="Your name (optional)" aria-label="Your name" />
            </label>
            <button className="primary big-cta" onClick={() => void start()}>
              <Icon name="play" size={20} /> Start a room
            </button>
          </>
        )}
        {showJoin || !secure ? (
          <form className="row join-reveal" onSubmit={join}>
            <input autoFocus={showJoin} value={code} onChange={(e) => setCode(e.target.value)} placeholder="Paste a room link or code" aria-label="Room link or code" />
            <button className="secondary">Join</button>
          </form>
        ) : (
          <button className="text-link" onClick={() => setShowJoin(true)}>
            Have a link? <b>Join a room</b>
          </button>
        )}
        {err && <p className="hint err" role="alert">{err}</p>}
        <p className="hint privacy">
          <Icon name="lock" size={14} /> Only people with your link can knock, and you decide who comes in.
        </p>
        {ANDROID_APP_ON && !inApp && (
          <p className="home-links">
            <a href="/download">Get the Android app to share your phone screen</a>
          </p>
        )}
      </div>
    </main>
  );
}

/** Two "faces" around a play button: watching together. */
function BrandMark() {
  return (
    <svg className="brand-mark" width="48" height="48" viewBox="0 0 48 48" aria-hidden="true">
      <defs>
        <linearGradient id="bm" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--accent)" />
          <stop offset="1" stopColor="var(--accent-2)" />
        </linearGradient>
      </defs>
      <rect x="2" y="6" width="30" height="36" rx="10" fill="url(#bm)" opacity="0.55" />
      <rect x="16" y="6" width="30" height="36" rx="10" fill="url(#bm)" />
      <path d="M27 17v14l11-7-11-7Z" fill="#fff" />
    </svg>
  );
}
