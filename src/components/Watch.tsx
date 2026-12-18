"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Call } from "@/lib/call";
import { EMPTY_WATCH, MAX_QUEUE, expectedPos, fromWire, isNewer, parseVideoLink, thumbUrl, toWire, type WatchState } from "@/lib/watch";
import { Icon } from "./Icon";

// ---------------------------------------------------------------- YouTube's free embedded player (loaded on demand)

type YTPlayer = {
  loadVideoById(o: { videoId: string; startSeconds?: number }): void;
  cueVideoById(o: { videoId: string; startSeconds?: number }): void;
  playVideo(): void;
  pauseVideo(): void;
  seekTo(s: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  getVideoData?(): { video_id?: string };
  setVolume(v: number): void;
  mute(): void;
  unMute(): void;
  destroy(): void;
};
type YTNamespace = {
  Player: new (el: HTMLElement, opts: Record<string, unknown>) => YTPlayer;
  PlayerState: { ENDED: number; PLAYING: number; PAUSED: number; BUFFERING: number; CUED: number };
};
declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytLoading: Promise<YTNamespace> | null = null;
function loadYouTube(): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  ytLoading ??= new Promise<YTNamespace>((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      if (window.YT) resolve(window.YT);
    };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    s.async = true;
    s.onerror = () => {
      ytLoading = null;
      reject(new Error("YouTube player couldn't load"));
    };
    document.head.appendChild(s);
  });
  return ytLoading;
}

// ---------------------------------------------------------------- shared state

export type Watch = ReturnType<typeof useWatch>;

/** The room's shared "watch a link" state. Anyone can change it; the newest change wins on every device. */
export function useWatch(call: Call, selfId: string, selfName: string, toast: (t: string) => void) {
  const [state, setState] = useState<WatchState>(EMPTY_WATCH);
  const ref = useRef(state);
  /** Set by the player: where the video is right now on this device. */
  const playerTime = useRef<() => number | null>(() => null);

  const commit = useCallback(
    (change: (cur: WatchState) => Partial<WatchState>) => {
      const cur = ref.current;
      const next: WatchState = { ...cur, ...change(cur), v: cur.v + 1, by: selfId, at: Date.now() };
      if (!next.queue.length) Object.assign(next, { i: 0, playing: false, pos: 0 });
      ref.current = next;
      setState(next);
      call.sendApp("watch", toWire(next));
    },
    [call, selfId],
  );

  useEffect(() => {
    const offMsg = call.onApp("watch", (raw, from) => {
      const s = fromWire(raw);
      if (!s || !isNewer(s, ref.current)) return;
      const prev = ref.current;
      ref.current = s;
      setState(s);
      // Say what the other person did, so a sudden pause or stop is never a mystery.
      const who = from?.name || "Your partner";
      if (prev.queue.length && !s.queue.length) toast(`${who} stopped watching`);
      else if (prev.queue.length && s.queue.length > prev.queue.length) toast(`${who} added a video`);
      else if (prev.playing && !s.playing && s.i === prev.i && s.pos > 1) toast(`${who} paused`);
    });
    // Someone (re)joined: bring them up to date.
    const offOpen = call.onPeerOpen((id) => {
      const cur = ref.current;
      if (cur.v > 0) call.sendApp("watch", toWire({ ...cur, pos: expectedPos(cur), at: Date.now() }), id);
    });
    return () => {
      offMsg();
      offOpen();
    };
  }, [call, toast]);

  const now = () => playerTime.current() ?? expectedPos(ref.current);

  const add = useCallback(
    (link: string): string | null => {
      const r = parseVideoLink(link);
      if ("error" in r) return r.error;
      const cur = ref.current;
      if (cur.queue.length >= MAX_QUEUE) return `The list is full (${MAX_QUEUE} videos).`;
      const item = { id: r.id, by: selfName };
      if (!cur.queue.length) commit(() => ({ queue: [item], i: 0, playing: true, pos: 0 }));
      else {
        commit((c) => ({ queue: [...c.queue, item], pos: now() }));
        toast("Added to the list");
      }
      return null;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commit, selfName, toast],
  );

  return {
    state,
    playerTime,
    add,
    toggle: () => commit((c) => ({ playing: !c.playing, pos: now() })),
    play: () => commit(() => ({ playing: true, pos: now() })),
    seek: (t: number) => commit(() => ({ pos: Math.max(0, t) })),
    jump: (i: number) => commit((c) => (i >= 0 && i < c.queue.length ? { i, pos: 0, playing: true } : {})),
    next: () => commit((c) => (c.i + 1 < c.queue.length ? { i: c.i + 1, pos: 0, playing: true } : { playing: false, pos: now() })),
    prev: () => commit((c) => (c.i > 0 ? { i: c.i - 1, pos: 0, playing: true } : { pos: 0 })),
    remove: (i: number) =>
      commit((c) => {
        const queue = c.queue.filter((_, k) => k !== i);
        if (i === c.i) return { queue, i: Math.min(c.i, Math.max(0, queue.length - 1)), pos: 0 };
        return { queue, i: i < c.i ? c.i - 1 : c.i, pos: now() };
      }),
    close: () => commit(() => ({ queue: [] })),
    /** The video ended on this device: move on (only if nobody already did). */
    ended: (atIndex: number) => {
      const c = ref.current;
      if (c.i !== atIndex || !c.playing) return;
      commit((s) => (s.i + 1 < s.queue.length ? { i: s.i + 1, pos: 0, playing: true } : { playing: false, pos: 0 }));
    },
  };
}

// ---------------------------------------------------------------- the player stage

const fmt = (s: number) => {
  if (!Number.isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
};

/**
 * Plays the shared video on this device and keeps it in step with everyone else.
 * The YouTube frame takes no touches (a cover sits on top), so every control goes through the shared state;
 * only when a phone blocks playback with sound do we let one tap through to the player to start it.
 */
export function WatchStage({
  w,
  volume,
  duck,
  onTap,
}: {
  w: Watch;
  /** 0..100, the reels volume. */
  volume: number;
  /** Voice priority right now (1 = normal, lower while a friend talks). */
  duck?: () => number;
  onTap: () => void;
}) {
  const { state } = w;
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<YTPlayer | null>(null);
  const yt = useRef<YTNamespace | null>(null);
  const loadedId = useRef<string | null>(null);
  const wantSince = useRef(0);
  const [ready, setReady] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [failed, setFailed] = useState(false);
  const [clock, setClock] = useState({ t: 0, d: 0 });
  const stateRef = useRef(state);
  stateRef.current = state;
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const duckRef = useRef(duck);
  duckRef.current = duck;
  const item = state.queue[state.i];

  // Create the player once.
  useEffect(() => {
    let dead = false;
    loadYouTube()
      .then((Y) => {
        if (dead || !host.current) return;
        yt.current = Y;
        const el = document.createElement("div");
        host.current.appendChild(el);
        player.current = new Y.Player(el, {
          host: "https://www.youtube-nocookie.com",
          width: "100%",
          height: "100%",
          // Start muted when the reels volume is 0%, so not even the first moment makes a sound.
          playerVars: { playsinline: 1, controls: 0, rel: 0, modestbranding: 1, iv_load_policy: 3, disablekb: 1, fs: 0, mute: volumeRef.current <= 0 ? 1 : 0, origin: location.origin },
          events: {
            onReady: () => !dead && setReady(true),
            onStateChange: (e: { data: number }) => {
              if (e.data === Y.PlayerState.PLAYING) setBlocked(false);
              if (e.data === Y.PlayerState.ENDED) w.ended(stateRef.current.i);
            },
            onError: () => {
              // Usually: the owner doesn't allow embedding. Skip it so the night goes on.
              w.ended(stateRef.current.i);
            },
          },
        });
      })
      .catch(() => !dead && setFailed(true));
    return () => {
      dead = true;
      try {
        player.current?.destroy();
      } catch {}
      player.current = null;
      w.playerTime.current = () => null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Tell the shared state where we are (used when someone presses pause or adds a video).
  useEffect(() => {
    w.playerTime.current = () => {
      const p = player.current;
      if (!p || !ready || loadedId.current !== stateRef.current.queue[stateRef.current.i]?.id) return null;
      try {
        return p.getCurrentTime();
      } catch {
        return null;
      }
    };
  }, [ready, w.playerTime]);

  // Apply the shared state: right video, playing or paused, at the right spot.
  const sync = useCallback(() => {
    const p = player.current;
    const Y = yt.current;
    const s = stateRef.current;
    const it = s.queue[s.i];
    if (!p || !Y || !ready || !it) return;
    const want = expectedPos(s);
    try {
      if (loadedId.current !== it.id) {
        loadedId.current = it.id;
        if (s.playing) p.loadVideoById({ videoId: it.id, startSeconds: want });
        else p.cueVideoById({ videoId: it.id, startSeconds: want });
        wantSince.current = Date.now();
        return;
      }
      const st = p.getPlayerState();
      const playingNow = st === Y.PlayerState.PLAYING || st === Y.PlayerState.BUFFERING;
      if (Math.abs(p.getCurrentTime() - want) > 1.5) p.seekTo(want, true);
      if (s.playing && !playingNow) {
        if (!wantSince.current) wantSince.current = Date.now();
        p.playVideo();
        // Phones may refuse to start a video with sound without a tap on the video itself.
        if (Date.now() - wantSince.current > 2500) setBlocked(true);
      } else if (!s.playing) {
        wantSince.current = 0;
        setBlocked(false);
        if (playingNow) p.pauseVideo();
      } else wantSince.current = 0;
    } catch {}
  }, [ready]);

  useEffect(() => {
    wantSince.current = 0;
    sync();
  }, [state, sync]);
  useEffect(() => {
    const t = setInterval(() => {
      sync();
      const p = player.current;
      if (p && ready)
        try {
          setClock({ t: p.getCurrentTime() || 0, d: p.getDuration() || 0 });
        } catch {}
    }, 1000);
    return () => clearInterval(t);
  }, [sync, ready]);

  // Volume with voice priority: checked every 50 ms, so a friend's voice makes it glide down and back up in small
  // steps instead of jumping. Only changes are sent to the player.
  useEffect(() => {
    if (!ready) return;
    let sentVol = -1;
    let sentBase = -1;
    const apply = () => {
      const p = player.current;
      if (!p) return;
      const base = volumeRef.current;
      const want = Math.round(base * (duckRef.current?.() ?? 1));
      try {
        if (want !== sentVol) p.setVolume(want);
        sentVol = want;
        if (base !== sentBase) {
          if (base <= 0) p.mute();
          else p.unMute();
        }
        sentBase = base;
      } catch {}
    };
    apply();
    const t = setInterval(apply, 50);
    return () => clearInterval(t);
  }, [ready]);

  // Progress line: tap to jump, or drag to scrub (the picture moves for everyone when you let go).
  const [scrub, setScrub] = useState<number | null>(null); // 0..1 while dragging
  const share = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  };
  const scrubStart = (e: React.PointerEvent<HTMLDivElement>) => {
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    setScrub(share(e));
  };
  const scrubMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (scrub !== null) setScrub(share(e));
  };
  const scrubEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const f = scrub ?? share(e);
    setScrub(null);
    if (clock.d > 0) w.seek(f * clock.d);
  };
  const shownT = scrub !== null ? scrub * clock.d : clock.t;

  // Keyboard, like YouTube: Space or K plays/pauses, ← → jump 10 s, Shift+N next video. Never while typing.
  const wRef = useRef(w);
  wRef.current = w;
  const clockRef = useRef(clock);
  clockRef.current = clock;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (e.metaKey || e.ctrlKey || e.altKey || t?.closest("input, textarea, select, button, [contenteditable]")) return;
      const ww = wRef.current;
      const k = e.key.toLowerCase();
      if (k === " " || k === "k") {
        e.preventDefault();
        ww.toggle();
      } else if (k === "arrowright" || k === "l") ww.seek(clockRef.current.t + 10);
      else if (k === "arrowleft" || k === "j") ww.seek(Math.max(0, clockRef.current.t - 10));
      else if (k === "n" && e.shiftKey) ww.next();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  return (
    <section className="stage watch-stage">
      <div className="watch-frame" ref={host} />
      {/* YouTube draws its own title (top) and logo (bottom) in the black bars above and below the picture: cover them. */}
      <div className="watch-mask top" aria-hidden="true" />
      <div className="watch-mask bottom" aria-hidden="true" />
      {/* Taps go to us (show controls), not to YouTube; when a phone blocks sound, one tap may reach the player. */}
      <div className={`watch-cover ${blocked ? "pass" : ""}`} onPointerUp={onTap} />
      {failed && <div className="watch-note">YouTube couldn&apos;t load. Check the connection and try again.</div>}
      {blocked && (
        <div className="watch-note tap">
          <Icon name="play" size={18} /> Tap the video to start it on this phone
        </div>
      )}
      {/* Controls sit on the video itself, like YouTube's: no bar, no extra space. They hide with the rest of the
          controls; while paused the big play button stays, so anyone can start it again. Stop is in the top bar. */}
      {!blocked && (
        <div className={`watch-ctl ${state.playing ? "" : "paused"}`}>
          <button className="watch-skip" onClick={w.prev} aria-label="Previous video" disabled={state.i === 0}>
            <Icon name="prev" size={22} />
          </button>
          <button className="watch-play" onClick={w.toggle} aria-label={state.playing ? "Pause for everyone" : "Play for everyone"}>
            <Icon name={state.playing ? "pause" : "play"} size={30} />
          </button>
          <button className="watch-skip" onClick={w.next} aria-label="Next video" disabled={state.i + 1 >= state.queue.length}>
            <Icon name="next" size={22} />
          </button>
        </div>
      )}
      <div className="watch-scrub" title={item?.by ? `Added by ${item.by}` : undefined}>
        <span className="watch-time">{fmt(shownT)}</span>
        <div
          className={`watch-progress ${scrub !== null ? "scrubbing" : ""}`}
          onPointerDown={scrubStart}
          onPointerMove={scrubMove}
          onPointerUp={scrubEnd}
          onPointerCancel={() => setScrub(null)}
          role="slider"
          aria-label="Position"
          aria-valuemin={0}
          aria-valuemax={Math.round(clock.d)}
          aria-valuenow={Math.round(shownT)}
        >
          <span style={{ width: `${clock.d ? Math.min(100, (shownT / clock.d) * 100) : 0}%` }} />
        </div>
        <span className="watch-time">{fmt(clock.d)}</span>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- add a link + the list

export function WatchSheet({ w, onClose }: { w: Watch; onClose: () => void }) {
  const [link, setLink] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const { state } = w;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const problem = w.add(link);
    setErr(problem);
    if (!problem) {
      setLink("");
      if (state.queue.length === 0) onClose();
    }
  };
  const paste = async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (t) setLink(t.trim());
    } catch {}
  };
  return (
    <aside className="sheet watch-sheet" aria-label="Watch a link together">
      <div className="sheet-head">
        <strong>Watch a link together</strong>
        <button className="ghost" onClick={onClose}>
          Done
        </button>
      </div>
      <form className="row" onSubmit={submit}>
        <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="Paste a YouTube or Shorts link" aria-label="Video link" inputMode="url" autoFocus />
        <button type="button" className="secondary" onClick={() => void paste()}>
          Paste
        </button>
        <button className="primary">{state.queue.length ? "Add" : "Play"}</button>
      </form>
      {err && (
        <p className="hint err" role="alert">
          {err}
        </p>
      )}
      <p className="hint">Plays on everyone&apos;s screen at the same time, and anyone can pause, skip or stop it.</p>
      {state.queue.length > 0 && (
        <ol className="watch-list">
          {state.queue.map((x, k) => (
            <li key={`${x.id}-${k}`} className={k === state.i ? "on" : ""}>
              <button className="watch-item" onClick={() => w.jump(k)} aria-label={`Play video ${k + 1}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={thumbUrl(x.id)} alt="" loading="lazy" referrerPolicy="no-referrer" />
                <span>
                  {k === state.i ? (state.playing ? "Playing now" : "Paused") : `Video ${k + 1}`}
                  {x.by && <small>from {x.by}</small>}
                </span>
              </button>
              <button className="tool" onClick={() => w.remove(k)} aria-label={`Remove video ${k + 1}`}>
                <Icon name="close" size={16} />
              </button>
            </li>
          ))}
        </ol>
      )}
      {state.queue.length > 0 && (
        <button
          className="secondary watch-stop-all"
          onClick={() => {
            w.close();
            onClose();
          }}
        >
          <Icon name="close" size={16} /> Stop watching for everyone
        </button>
      )}
    </aside>
  );
}
