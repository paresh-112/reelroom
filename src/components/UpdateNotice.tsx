"use client";

import { useEffect, useRef, useState } from "react";
import { android, isAndroidApp } from "@/lib/androidBridge";

/**
 * Tells people when something new is out:
 * - Website: the page remembers which release it loaded (/api/version). Every 10 minutes, and whenever you come back
 *   to the tab, it asks again; a different answer means a new release, so it offers "Refresh". During a call it only
 *   says so, because refreshing would drop the call.
 * - Android app: the website above already updates itself. When a newer app (APK) is out, it offers "Update", which
 *   opens the app's own update (download, then Android's Install). Not during a call.
 */

const EVERY = 10 * 60_000;

type AppInfo = { versionCode: number; versionName: string };

/** "1.0.10" > "1.0.9". */
function newerName(a: string, b: string) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0;
  }
  return false;
}

export function UpdateNotice() {
  const mine = useRef<string | null>(null);
  const [site, setSite] = useState(false); // a new website release is live
  const [app, setApp] = useState<AppInfo | null>(null); // a newer Android app is out
  const [inCall, setInCall] = useState(false);
  const [hidden, setHidden] = useState(false); // "Later"

  useEffect(() => {
    let dead = false;
    const check = async () => {
      if (dead || document.visibilityState !== "visible") return;
      try {
        const r = await fetch("/api/version", { cache: "no-store" });
        const { build } = (await r.json()) as { build?: unknown };
        if (dead || typeof build !== "string") return;
        if (mine.current === null) mine.current = build;
        else if (build !== mine.current) setSite(true);
      } catch {}
      if (!isAndroidApp()) return;
      try {
        const latest = (await (await fetch("/api/app-version", { cache: "no-store" })).json()) as AppInfo;
        const code = android.versionCode();
        const have = android.version();
        const newer = code !== null ? latest.versionCode > code : !!have && !!latest.versionName && newerName(latest.versionName, have);
        if (!dead && newer) setApp(latest);
      } catch {}
    };
    void check();
    const t = setInterval(check, EVERY);
    const onBack = () => void check();
    document.addEventListener("visibilitychange", onBack);
    window.addEventListener("focus", onBack);
    return () => {
      dead = true;
      clearInterval(t);
      document.removeEventListener("visibilitychange", onBack);
      window.removeEventListener("focus", onBack);
    };
  }, []);

  // Are we in a call right now? (Checked while there's something to say, so the message can change after the call.)
  useEffect(() => {
    if (!site && !app) return;
    const look = () => setInCall(!!document.querySelector("main.call"));
    look();
    const t = setInterval(look, 2000);
    return () => clearInterval(t);
  }, [site, app]);

  if (hidden) return null;
  if (site) {
    return (
      <div className="update-bar" role="status">
        <span>{inCall ? "✨ ReelRoom has an update. Refresh after this call." : "✨ A new version of ReelRoom is ready."}</span>
        {inCall ? (
          <button className="ghost" onClick={() => setHidden(true)}>
            OK
          </button>
        ) : (
          <button className="primary" onClick={() => window.location.reload()}>
            Refresh
          </button>
        )}
      </div>
    );
  }
  if (app && !inCall) {
    return (
      <div className="update-bar" role="status">
        <span>📲 ReelRoom app {app.versionName} is ready.</span>
        <button className="primary" onClick={() => android.checkForUpdate()}>
          Update
        </button>
        <button className="ghost" onClick={() => setHidden(true)}>
          Later
        </button>
      </div>
    );
  }
  return null;
}
