"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { isAndroidApp } from "@/lib/androidBridge";

function newRoomId() {
  const words = ["reel", "chai", "masti", "vibe", "scroll", "loop", "chill", "yaar"];
  const w = words[Math.floor(Math.random() * words.length)];
  return `${w}-${Math.random().toString(36).slice(2, 6)}`;
}

export default function Home() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [inApp, setInApp] = useState(true);
  useEffect(() => setInApp(isAndroidApp()), []);

  return (
    <main className="center">
      <div className="card">
        <h1>ReelRoom</h1>
        <p className="lead">Watch reels together with your friends: faces on, sound mixed the way you like.</p>
        <button className="primary" onClick={() => router.push(`/room/${newRoomId()}${window.location.search}`)}>
          Start a room
        </button>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            const c = code.trim().toLowerCase();
            if (c) router.push(`/room/${encodeURIComponent(c)}${window.location.search}`);
          }}
        >
          <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Room code" aria-label="Room code" />
          <button className="secondary">Join</button>
        </form>
        <p className="hint">
          Tip: use the same room code every day (for example “our-gang”) and keep it as a home-screen app.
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
