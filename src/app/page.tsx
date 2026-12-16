"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { isAndroidApp } from "@/lib/androidBridge";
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

  return (
    <main className="center">
      <div className="card">
        <h1>ReelRoom</h1>
        <p className="lead">Watch reels together with the people you love: faces on, sound mixed the way you like. Private by link and by invitation.</p>
        {!secure ? (
          <p className="banner warn" role="alert">
            Open the secure (https) link. Private rooms can&apos;t start on plain http.
          </p>
        ) : (
          <>
            <div className="chips" role="group" aria-label="Theme">
              <button type="button" className={`chip ${theme === "couple" ? "on" : ""}`} onClick={() => setTheme("couple")}>
                💞 Couple
              </button>
              <button type="button" className={`chip ${theme === "friends" ? "on" : ""}`} onClick={() => setTheme("friends")}>
                🎬 Friends
              </button>
            </div>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={24} placeholder="Your name (optional)" aria-label="Your name" />
            <button className="primary" onClick={() => void start()}>
              Start a room
            </button>
            {last && (
              <button className="ghost" onClick={() => go(last.id, last.theme)}>
                Open my last room
              </button>
            )}
          </>
        )}
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            const r = readLink(code);
            if (!r) return setErr("That doesn't look like a ReelRoom link or code.");
            setErr("");
            go(r.id, r.theme);
          }}
        >
          <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Paste a room link or code" aria-label="Room link or code" />
          <button className="secondary">Join</button>
        </form>
        {err && <p className="hint err" role="alert">{err}</p>}
        <p className="hint">
          Only people with your link can knock, and you decide who comes in. Open the same link on this device any day to return as host.
        </p>
        {!inApp && (
          <p className="home-links">
            <a href="/download">📱 Get the Android app (share your phone screen)</a>
          </p>
        )}
      </div>
    </main>
  );
}
