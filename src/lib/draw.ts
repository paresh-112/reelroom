"use client";

import type { Call } from "./call";

/**
 * Draw together. Two layers share one store: "m" = doodles on the movie (fade after a few seconds),
 * "b" = the doodle board (stays until cleared). Strokes travel as normalised (0..1000) point batches over the
 * call's data channel; each person's colour is part of the stroke. Nothing is stored anywhere but in memory.
 */

export type Layer = "m" | "b";
export type Stroke = { id: string; who: string; c: string; w: number; e: boolean; p: number[]; done: boolean; at: number };

export const COLORS = ["#ff4f7b", "#ffb020", "#ffe14a", "#34c759", "#30c5ff", "#8a6bff", "#ffffff", "#2b2d35"];
export const WIDTHS = [0.006, 0.012, 0.024]; // fraction of the canvas's short side
export const HOLD_MS = 3000; // movie doodles stay solid this long after the last point...
export const FADE_MS = 1000; // ...then fade out over this long
const BATCH_MS = 30;
const MSG_PTS = 300; // numbers per message (150 points)
const STROKE_PTS = 1600; // numbers per stroke (800 points)
const MAX_STROKES = 400;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export class DrawStore {
  strokes: Record<Layer, Map<string, Stroke>> = { m: new Map(), b: new Map() };
  version = 0;
  private mine: Record<Layer, string[]> = { m: [], b: [] };
  private out = new Map<string, { layer: Layer; s: Stroke; from: number }>(); // strokes with points not yet sent
  private timer: ReturnType<typeof setTimeout> | null = null;
  private subs = new Set<() => void>();
  private n = 0;
  private offs: (() => void)[] = [];
  private prefix = Math.random().toString(36).slice(2, 8);
  /** Called when a friend draws on the board while it is closed. */
  onRemoteBoard: (() => void) | null = null;

  constructor(private call: Call) {
    this.offs.push(call.onApp("draw", (p, from) => this.recv(p, from.id)));
    this.offs.push(call.onPeerOpen((id) => call.sendApp("draw", { k: "req" }, id)));
  }
  dispose() {
    for (const f of this.offs) f();
    if (this.timer) clearTimeout(this.timer);
  }
  subscribe(fn: () => void) {
    this.subs.add(fn);
    return () => void this.subs.delete(fn);
  }
  private bump() {
    this.version++;
    for (const f of this.subs) f();
  }

  // ---------------------------------------------------------------- my strokes
  begin(layer: Layer, x: number, y: number, c: string, w: number, e: boolean): string {
    const id = `${this.prefix}-${++this.n}`;
    const s: Stroke = { id, who: this.call.selfId, c, w, e, p: [], done: false, at: performance.now() };
    this.addPoint(s, x, y);
    this.put(layer, s);
    this.mine[layer].push(id);
    this.out.set(id, { layer, s, from: 0 });
    this.arm();
    this.bump();
    return id;
  }
  move(layer: Layer, id: string, x: number, y: number) {
    const s = this.strokes[layer].get(id);
    if (!s || s.done || s.p.length >= STROKE_PTS) return;
    const lx = s.p[s.p.length - 2];
    const ly = s.p[s.p.length - 1];
    const q = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1000);
    if (Math.abs(q(x) - lx) + Math.abs(q(y) - ly) < 2) return;
    this.addPoint(s, x, y);
    s.at = performance.now();
    this.arm();
    this.bump();
  }
  end(layer: Layer, id: string) {
    const s = this.strokes[layer].get(id);
    if (!s) return;
    s.done = true;
    s.at = performance.now();
    this.flush();
    this.bump();
  }
  private addPoint(s: Stroke, x: number, y: number) {
    s.p.push(Math.round(Math.min(1, Math.max(0, x)) * 1000), Math.round(Math.min(1, Math.max(0, y)) * 1000));
  }
  private put(layer: Layer, s: Stroke) {
    const m = this.strokes[layer];
    m.set(s.id, s);
    while (m.size > MAX_STROKES) m.delete(m.keys().next().value as string);
  }

  private arm() {
    if (!this.timer) this.timer = setTimeout(() => this.flush(), BATCH_MS);
  }
  private flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const [id, o] of this.out) {
      const pts = o.s.p.slice(o.from, o.from + MSG_PTS);
      const last = o.from + pts.length >= o.s.p.length;
      if (pts.length || (o.s.done && last)) {
        this.call.sendApp("draw", { l: o.layer, i: id, c: o.s.c, w: o.s.w, e: o.s.e ? 1 : 0, p: pts, d: o.s.done && last ? 1 : 0 });
        o.from += pts.length;
      }
      if (o.s.done && o.from >= o.s.p.length) this.out.delete(id);
    }
    if (this.out.size) this.arm();
  }

  undo(layer: Layer) {
    const id = this.mine[layer].pop();
    if (!id) return;
    this.strokes[layer].delete(id);
    this.out.delete(id);
    this.call.sendApp("draw", { l: layer, u: id });
    this.bump();
  }
  /** Remove only my strokes (movie layer), or everything on the board. */
  clear(layer: Layer, all = false) {
    if (all) this.strokes[layer].clear();
    else for (const [k, s] of this.strokes[layer]) if (s.who === this.call.selfId) this.strokes[layer].delete(k);
    this.mine[layer] = [];
    this.out.clear();
    this.call.sendApp("draw", { l: layer, x: all ? 2 : 1 });
    this.bump();
  }
  /** Movie-layer eraser: delete my strokes that pass near this point (pixel space w x h). */
  eraseNear(layer: Layer, x: number, y: number, w: number, h: number, r = 18) {
    for (const [id, s] of this.strokes[layer]) {
      if (s.who !== this.call.selfId) continue;
      for (let i = 0; i < s.p.length; i += 2) {
        if (Math.hypot((s.p[i] / 1000 - x) * w, (s.p[i + 1] / 1000 - y) * h) < r) {
          this.strokes[layer].delete(id);
          this.mine[layer] = this.mine[layer].filter((m) => m !== id);
          this.call.sendApp("draw", { l: layer, u: id });
          this.bump();
          break;
        }
      }
    }
  }

  // ---------------------------------------------------------------- friends' strokes
  private recv(p: unknown, from: string) {
    const m = p as { l?: string; k?: string; i?: string; u?: string; x?: number; c?: string; w?: number; e?: number; p?: number[]; d?: number; s?: number };
    if (!m || typeof m !== "object") return;
    if (m.k === "req") return this.snapshotTo(from);
    const layer = m.l === "m" || m.l === "b" ? m.l : null;
    if (!layer) return;
    if (m.x === 1 || m.x === 2) {
      if (m.x === 2 && layer === "b") this.strokes.b.clear();
      else for (const [k, s] of this.strokes[layer]) if (s.who === from) this.strokes[layer].delete(k);
      return this.bump();
    }
    if (typeof m.u === "string") {
      const s = this.strokes[layer].get(m.u);
      if (s && s.who === from) {
        this.strokes[layer].delete(m.u);
        this.bump();
      }
      return;
    }
    if (typeof m.i !== "string" || m.i.length > 40 || !Array.isArray(m.p) || m.p.length > MSG_PTS) return;
    const pts = m.p.filter((v) => typeof v === "number" && v >= 0 && v <= 1000).map(Math.round);
    let s = this.strokes[layer].get(m.i);
    if (s && s.who !== from) return; // can't overwrite someone else's stroke
    if (!s) {
      s = {
        id: m.i,
        who: from,
        c: typeof m.c === "string" && COLOR_RE.test(m.c) ? m.c : "#ffffff",
        w: m.w === 0 || m.w === 1 || m.w === 2 ? m.w : 1,
        e: m.e === 1 && layer === "b",
        p: [],
        done: false,
        at: 0,
      };
      this.put(layer, s);
      if (layer === "b") this.onRemoteBoard?.();
    }
    if (s.p.length + pts.length <= STROKE_PTS) s.p.push(...pts);
    if (m.d === 1) s.done = true;
    s.at = performance.now();
    this.bump();
  }

  /** A friend just joined: send them the board, one stroke at a time (so the rate limit is never hit). */
  private snapshotTo(to: string) {
    let delay = 0;
    for (const s of this.strokes.b.values()) {
      for (let from = 0; from < s.p.length || from === 0; from += MSG_PTS) {
        const pts = s.p.slice(from, from + MSG_PTS);
        const done = s.done && from + MSG_PTS >= s.p.length ? 1 : 0;
        setTimeout(() => this.call.sendApp("draw", { l: "b", i: s.id, c: s.c, w: s.w, e: s.e ? 1 : 0, p: pts, d: done }, to), (delay += 20));
        if (s.p.length === 0) break;
      }
    }
  }

  /** Drop expired movie doodles. True while something is still on screen (so the renderer keeps animating). */
  prune(now = performance.now()): boolean {
    const m = this.strokes.m;
    for (const [k, s] of m) if (now - s.at > HOLD_MS + FADE_MS) m.delete(k);
    return m.size > 0;
  }
}

// ---------------------------------------------------------------- rendering

export function paint(ctx: CanvasRenderingContext2D, w: number, h: number, layer: Layer, strokes: Map<string, Stroke>, now: number) {
  ctx.clearRect(0, 0, w, h);
  const short = Math.min(w, h);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const s of strokes.values()) {
    if (s.p.length < 2) continue;
    let alpha = 1;
    if (layer === "m") {
      const age = now - s.at;
      alpha = age <= HOLD_MS ? 1 : Math.max(0, 1 - (age - HOLD_MS) / FADE_MS);
      if (alpha <= 0) continue;
    }
    const lw = Math.max(2, WIDTHS[s.w] * short * (s.e ? 4 : 1));
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = s.e ? "destination-out" : "source-over";
    ctx.strokeStyle = s.c;
    ctx.fillStyle = s.c;
    ctx.lineWidth = lw;
    if (s.p.length === 2) {
      ctx.beginPath();
      ctx.arc((s.p[0] / 1000) * w, (s.p[1] / 1000) * h, lw / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    ctx.moveTo((s.p[0] / 1000) * w, (s.p[1] / 1000) * h);
    for (let i = 2; i < s.p.length - 2; i += 2) {
      const cx = (s.p[i] / 1000) * w;
      const cy = (s.p[i + 1] / 1000) * h;
      ctx.quadraticCurveTo(cx, cy, (cx + (s.p[i + 2] / 1000) * w) / 2, (cy + (s.p[i + 3] / 1000) * h) / 2);
    }
    ctx.lineTo((s.p[s.p.length - 2] / 1000) * w, (s.p[s.p.length - 1] / 1000) * h);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
}
