/**
 * "Watch a link together": everyone in the room plays the same YouTube video or Short in their own browser, kept in
 * sync. Anyone can play, pause, seek, skip or close. Works in phone browsers too, because nobody shares a screen:
 * each device loads the video itself from YouTube's free embedded player.
 *
 * Sync rule: every change sends the whole (small) state with a version number. The newest version wins everywhere
 * (ties broken by sender id), so two people pressing buttons at once still end up in the same place.
 */

export type WatchItem = { id: string; by: string };

export type WatchState = {
  /** Version: bumps on every change. */
  v: number;
  /** Who made this version. */
  by: string;
  queue: WatchItem[];
  /** Index of the playing item in the queue. */
  i: number;
  playing: boolean;
  /** Position in seconds at time `at`. */
  pos: number;
  /** Local time (ms) when this state was made or received. Never sent: each device uses its own clock. */
  at: number;
};

export const EMPTY_WATCH: WatchState = { v: 0, by: "", queue: [], i: 0, playing: false, pos: 0, at: 0 };

export const MAX_QUEUE = 50;
const ID = /^[A-Za-z0-9_-]{11}$/;

/** Pulls a YouTube video id out of a pasted link (watch, youtu.be, shorts, embed, live) or a bare id. */
export function parseVideoLink(input: string): { id: string } | { error: string } {
  const text = input.trim();
  if (!text) return { error: "Paste a YouTube or Shorts link." };
  if (ID.test(text)) return { id: text };
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return { error: "That doesn't look like a link." };
  }
  const host = url.hostname.replace(/^(www|m|music)\./, "");
  if (/(^|\.)instagram\.com$|(^|\.)tiktok\.com$/.test(host))
    return { error: "Instagram and TikTok don't allow playing together. Share your screen from a laptop instead." };
  let id: string | null = null;
  if (host === "youtu.be") id = url.pathname.split("/")[1] ?? null;
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "watch") id = url.searchParams.get("v");
    else if (["shorts", "embed", "live", "v"].includes(parts[0])) id = parts[1] ?? null;
  }
  if (id && ID.test(id)) return { id };
  return { error: "Only YouTube and YouTube Shorts links work here." };
}

/** Is `a` newer than `b`? */
export function isNewer(a: WatchState, b: WatchState) {
  return a.v > b.v || (a.v === b.v && a.by > b.by);
}

/** Where the video should be right now. */
export function expectedPos(s: WatchState, now = Date.now()) {
  return s.playing ? s.pos + Math.max(0, now - s.at) / 1000 : s.pos;
}

/** What goes over the wire (no local time). */
export function toWire(s: WatchState) {
  return { v: s.v, by: s.by, q: s.queue.map((x) => [x.id, x.by]), i: s.i, p: s.playing ? 1 : 0, t: Math.round(s.pos * 10) / 10 };
}

/** Checks a received message; anything odd is rejected. */
export function fromWire(raw: unknown, now = Date.now()): WatchState | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.v !== "number" || !Number.isFinite(r.v) || r.v < 0) return null;
  if (typeof r.by !== "string" || r.by.length > 80) return null;
  if (!Array.isArray(r.q) || r.q.length > MAX_QUEUE) return null;
  const queue: WatchItem[] = [];
  for (const x of r.q) {
    if (!Array.isArray(x) || typeof x[0] !== "string" || !ID.test(x[0])) return null;
    queue.push({ id: x[0], by: typeof x[1] === "string" ? x[1].slice(0, 24) : "" });
  }
  const i = typeof r.i === "number" && Number.isInteger(r.i) ? r.i : 0;
  if (queue.length && (i < 0 || i >= queue.length)) return null;
  const t = typeof r.t === "number" && Number.isFinite(r.t) ? Math.max(0, r.t) : 0;
  return { v: r.v, by: r.by, queue, i: queue.length ? i : 0, playing: r.p === 1 && queue.length > 0, pos: t, at: now };
}

export const thumbUrl = (id: string) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
