/* Love Strikes: the toolbox the effects are built from. DOM + Web Animations + requestAnimationFrame only.
   Every moving thing animates `transform` / `opacity`; every node is tracked in `ctx.nodes` and removed when the effect ends. */

import type { Kind } from "./strikes";

export type Pt = { x: number; y: number };

export type Ctx = {
  kind: Kind;
  rnd: () => number; // seeded by the strike id, so every screen rolls the same dice
  layer: HTMLElement;
  origin: Pt; // where it was thrown from (sender's face, or the tray)
  rect: () => DOMRect; // the target face, read live so it can move or resize mid-flight
  el: HTMLElement | null; // the target element (shaken / squashed on impact)
  mine: boolean; // I am the one being hit
  calm: boolean; // reduced motion
  saver: boolean; // data saver: fewer particles, no motion trails
  name: string; // who sent it
  text: string; // plane notes
  sfx: (n: string) => void;
  alive: () => boolean;
  nodes: Set<Element>;
  emit: (phase: string, d?: Record<string, unknown>) => void;
  hold: Promise<void>; // resolves when someone stops a long-lived effect (touch together)
  followers: Follower[];
  loop: boolean;
};
type Follower = { box: HTMLElement; fx: number; fy: number; tf: string; dx: number; dy: number };

// ---------------------------------------------------------------- small maths

export const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const easeIn = (t: number) => t * t * t;
export const easeOut = (t: number) => 1 - (1 - t) ** 3;
export const easeIO = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
export const center = (r: DOMRect, fx = 0.5, fy = 0.5): Pt => ({ x: r.left + r.width * fx, y: r.top + r.height * fy });
/** One "face unit" in px: decals and objects are sized from it so they look right on a big tile and on a small bubble. */
export const unit = (r: DOMRect) => Math.max(80, Math.min(360, Math.min(r.width, r.height)));
const vw = () => document.documentElement.clientWidth;
const vh = () => document.documentElement.clientHeight;
export const clampPt = (p: Pt, m: number): Pt => ({ x: Math.min(Math.max(m, p.x), vw() - m), y: Math.min(Math.max(m, p.y), vh() - m) });

// ---------------------------------------------------------------- nodes

/** A positioned box (placed by `put`) with one inner element that can be animated freely. */
export function spot(c: Ctx, p: Pt, html = "", cls = "", tf = ""): { box: HTMLElement; i: HTMLElement } {
  const box = document.createElement("div");
  box.className = "sx";
  const i = document.createElement("i");
  i.className = `sx-i ${cls}`;
  if (html) i.innerHTML = html; // only our own static art goes through innerHTML; user text uses textContent
  box.appendChild(i);
  put(box, p, tf);
  if (c.alive()) {
    c.layer.appendChild(box);
    c.nodes.add(box);
  }
  return { box, i };
}
export function put(e: HTMLElement, p: Pt, tf = "") {
  e.style.transform = `translate3d(${p.x}px,${p.y}px,0) ${tf}`;
}
export function rm(c: Ctx, box: Element) {
  box.remove();
  c.nodes.delete(box);
}
export function anim(e: Element, kf: Keyframe[], o: KeyframeAnimationOptions = {}) {
  return e.animate(kf, { fill: "both", ...o }).finished.then(
    () => undefined,
    () => undefined,
  );
}
/** Pin a box to a spot on the target face (fx, fy are 0..1 of its rectangle). Follows it when the bubble is dragged or resized. */
export function follow(c: Ctx, box: HTMLElement, fx: number, fy: number, tf = "", dx = 0, dy = 0) {
  c.followers.push({ box, fx, fy, tf, dx, dy });
  const tick = () => {
    if (!c.alive()) return void (c.loop = false);
    const r = c.rect();
    let any = false;
    for (const f of c.followers)
      if (f.box.isConnected) {
        any = true;
        put(f.box, { x: r.left + r.width * f.fx + f.dx, y: r.top + r.height * f.fy + f.dy }, f.tf);
      }
    if (any) requestAnimationFrame(tick);
    else c.loop = false;
  };
  put(box, { x: c.rect().left + c.rect().width * fx + dx, y: c.rect().top + c.rect().height * fy + dy }, tf);
  if (!c.loop) {
    c.loop = true;
    requestAnimationFrame(tick);
  }
}

// ---------------------------------------------------------------- flying things (the 3D part)

export type FlyOpts = {
  ms?: number;
  size?: number; // px
  arc?: number; // sideways bend of the path, as a fraction of the distance (negative = other way)
  spin?: [number, number, number]; // total degrees of rotateX / rotateY / rotateZ by the end
  s0?: number; // scale at launch
  s1?: number; // scale at landing
  z0?: number; // translateZ at launch (negative = far away, so it grows as it comes closer)
  ease?: (t: number) => number;
  ghosts?: number; // motion-blur copies behind it
  from?: Pt;
  to?: (r: DOMRect) => Pt;
  tick?: (p: Pt, t: number) => void;
  streak?: boolean;
};

/** Flies a glyph (emoji text or an <svg> string) from the thrower to the target, re-reading the target every frame. */
export function fly(c: Ctx, glyph: string, o: FlyOpts = {}): Promise<{ box: HTMLElement; i: HTMLElement; at: Pt; tf: string }> {
  const ms = o.ms ?? 520;
  const size = o.size ?? 80;
  const p0 = o.from ?? c.origin;
  const ease = o.ease ?? easeIn;
  const [rx, ry, rz] = o.spin ?? [0, 0, 0];
  const s0 = o.s0 ?? 0.4;
  const s1 = o.s1 ?? 1.1;
  const z0 = o.z0 ?? -320;
  const arc = o.arc ?? 0.2;
  const make = (alpha: number) => {
    const { box, i } = spot(c, p0, glyph, "sx-obj");
    i.style.fontSize = `${size}px`;
    if (glyph.startsWith("<svg")) i.style.width = `${size}px`;
    box.style.opacity = String(alpha);
    return { box, i };
  };
  const main = make(1);
  const ghosts = c.saver || c.calm ? [] : Array.from({ length: o.ghosts ?? 3 }, (_, k) => make(0.42 - k * 0.11));
  const streak = o.streak === false || c.saver ? null : spot(c, p0, "", "sx-streak");
  const hist: { p: Pt; tf: string }[] = [];
  const t0 = performance.now();
  return new Promise((resolve) => {
    let last: Pt = p0;
    let tf = "";
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / ms);
      const e = ease(t);
      const p2 = (o.to ?? ((r) => center(r, 0.5, 0.46)))(c.rect());
      const dx = p2.x - p0.x;
      const dy = p2.y - p0.y;
      const d = Math.hypot(dx, dy) || 1;
      const k = { x: (p0.x + p2.x) / 2 - (dy / d) * d * arc, y: (p0.y + p2.y) / 2 + (dx / d) * d * arc - d * 0.12 };
      const u = 1 - e;
      const p = { x: u * u * p0.x + 2 * u * e * k.x + e * e * p2.x, y: u * u * p0.y + 2 * u * e * k.y + e * e * p2.y };
      tf = `translateZ(${lerp(z0, 0, e)}px) rotateX(${rx * e}deg) rotateY(${ry * e}deg) rotateZ(${rz * e}deg) scale(${lerp(s0, s1, e)})`;
      put(main.box, p, tf);
      hist.push({ p, tf });
      ghosts.forEach((g, gi) => {
        const h = hist[Math.max(0, hist.length - 1 - (gi + 1) * 2)];
        put(g.box, h.p, h.tf);
      });
      if (streak) {
        const v = hist[Math.max(0, hist.length - 4)].p;
        const len = Math.hypot(p.x - v.x, p.y - v.y);
        put(streak.box, { x: (p.x + v.x) / 2, y: (p.y + v.y) / 2 }, `rotate(${Math.atan2(p.y - v.y, p.x - v.x)}rad) scaleX(${Math.max(0.01, len / 40)})`);
        streak.box.style.opacity = String(Math.min(0.8, len / 30) * (1 - t * 0.6));
      }
      o.tick?.(p, t);
      last = p;
      if (t < 1 && c.alive()) return void requestAnimationFrame(step);
      ghosts.forEach((g) => rm(c, g.box));
      if (streak) rm(c, streak.box);
      resolve({ box: main.box, i: main.i, at: last, tf });
    };
    requestAnimationFrame(step);
  });
}

// ---------------------------------------------------------------- impacts and aftermath

let live = 0; // particles alive right now, over all effects (cap: 40)
export const MAX_PARTICLES = 40;
const grant = (c: Ctx, n: number) => {
  const k = Math.max(0, Math.min(Math.round(n * (c.saver ? 0.5 : 1)), MAX_PARTICLES - live));
  live += k;
  return k;
};

/** Little things flying outward from a point. `glyphs` are emoji, or a "css:" class for shapes. */
export function burst(c: Ctx, glyphs: string | string[], n: number, at: Pt, o: { r?: number; size?: number; ms?: number; fall?: number; cone?: [number, number]; cls?: string } = {}) {
  const k = grant(c, n);
  const list = Array.isArray(glyphs) ? glyphs : [glyphs];
  const [a0, a1] = o.cone ?? [0, Math.PI * 2];
  for (let j = 0; j < k; j++) {
    const { box, i } = spot(c, at, list[j % list.length], o.cls ?? "sx-bit");
    i.style.fontSize = `${(o.size ?? 18) * (0.7 + c.rnd() * 0.6)}px`;
    const a = lerp(a0, a1, (j + c.rnd() * 0.8) / k);
    const r = (o.r ?? 90) * (0.55 + c.rnd() * 0.6);
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    const g = o.fall ?? 40;
    void anim(
      i,
      [
        { transform: "translate(0,0) scale(.3) rotate(0deg)", opacity: 1 },
        { transform: `translate(${x}px,${y}px) scale(1) rotate(${(c.rnd() - 0.5) * 90}deg)`, opacity: 1, offset: 0.55 },
        { transform: `translate(${x * 1.15}px,${y * 1.15 + g}px) scale(.8) rotate(${(c.rnd() - 0.5) * 140}deg)`, opacity: 0 },
      ],
      { duration: (o.ms ?? 900) + c.rnd() * 300, easing: "cubic-bezier(.2,.7,.3,1)" },
    ).then(() => {
      rm(c, box);
      live--;
    });
  }
}

/** Ring that expands from a point (shock wave / ripple). */
export function ring(c: Ctx, at: Pt, size: number, color: string, ms = 520, to = 2.6) {
  const { box, i } = spot(c, at, "", "sx-ring");
  i.style.width = i.style.height = `${size}px`;
  i.style.borderColor = color;
  void anim(i, [{ transform: "scale(.2)", opacity: 0.9 }, { transform: `scale(${to})`, opacity: 0 }], { duration: ms, easing: "ease-out" }).then(() => rm(c, box));
}

/** Shake the target element (it is the real tile or bubble; `translate` / `scale` / `rotate` don't fight its own transform). */
export function shake(c: Ctx, amp = 10, ms = 520, rot = 0) {
  const n = 9;
  const kf = Array.from({ length: n }, (_, k) => {
    const f = (1 - k / (n - 1)) * (k % 2 ? 1 : -1);
    return { translate: `${f * amp}px ${-Math.abs(f) * amp * 0.3}px`, rotate: `${f * rot}deg` };
  });
  void c.el?.animate([...kf, { translate: "0 0", rotate: "0deg" }], { duration: ms, easing: "ease-out" });
}
export function squash(c: Ctx, from: number, ms = 360, origin = "50% 50%") {
  if (!c.el) return;
  c.el.style.transformOrigin = origin;
  void c.el.animate([{ scale: "1" }, { scale: String(from) }, { scale: String(1 + (1 - from) * 0.4) }, { scale: "1" }], { duration: ms, easing: "ease-out" }).finished.then(
    () => c.el && (c.el.style.transformOrigin = ""),
    () => {},
  );
}

/** A coloured glow over the whole target face. */
export function glow(c: Ctx, color: string, ms = 900, peak = 0.9) {
  const r = c.rect();
  const { box, i } = spot(c, { x: 0, y: 0 }, "", "sx-glow");
  i.style.width = `${r.width}px`;
  i.style.height = `${r.height}px`;
  i.style.boxShadow = `inset 0 0 ${Math.round(unit(r) * 0.3)}px ${color}, 0 0 ${Math.round(unit(r) * 0.2)}px ${color}`;
  follow(c, box, 0.5, 0.5);
  void anim(i, [{ opacity: 0 }, { opacity: peak, offset: 0.25 }, { opacity: 0 }], { duration: ms, easing: "ease-in-out" }).then(() => rm(c, box));
}

/** Lets something orbit above the head (dizzy stars, birds). */
export function orbit(c: Ctx, glyph: string, n: number, ms: number, at: { fx: number; fy: number }, rx: number, size: number, cls = "sx-star") {
  const { box } = spot(c, { x: 0, y: 0 });
  follow(c, box, at.fx, at.fy);
  const period = 1100;
  const steps = 14;
  for (let s = 0; s < n; s++) {
    const i = document.createElement("i");
    i.className = `sx-i sx-abs ${cls}`;
    i.textContent = glyph;
    i.style.fontSize = `${size}px`;
    box.appendChild(i);
    const kf: Keyframe[] = Array.from({ length: steps + 1 }, (_, k) => {
      const th = ((s / n + k / steps) % 1) * Math.PI * 2;
      const depth = (Math.sin(th) + 1) / 2; // 0 far, 1 near
      return { transform: `translate(calc(-50% + ${Math.cos(th) * rx}px), calc(-50% + ${Math.sin(th) * rx * 0.28}px)) scale(${0.65 + depth * 0.5})`, opacity: 0.55 + depth * 0.45, zIndex: String(Math.round(depth * 10)) };
    });
    void anim(i, kf, { duration: period, iterations: Math.max(1, Math.round(ms / period)) });
  }
  void wait(ms + 200).then(() => rm(c, box));
  void anim(box, [{ opacity: 0 }, { opacity: 1, offset: 0.08 }, { opacity: 1, offset: 0.85 }, { opacity: 0 }], { duration: ms + 150 });
}

export function pow(c: Ctx, at: Pt, label: string, size: number, fill = "#ffd23f", stroke = "#e0243b") {
  const a = clampPt(at, size * 0.5);
  const r = (c.rnd() - 0.5) * 24;
  const { box, i } = spot(c, a, burstSvg(label, fill, stroke), "sx-pow");
  i.style.width = i.style.height = `${size}px`;
  void anim(
    i,
    [
      { transform: `scale(.2) rotate(${r - 25}deg)`, opacity: 0 },
      { transform: `scale(1.22) rotate(${r}deg)`, opacity: 1, offset: 0.22 },
      { transform: `scale(1) rotate(${r}deg)`, opacity: 1, offset: 0.7 },
      { transform: `scale(1.06) rotate(${r}deg)`, opacity: 0 },
    ],
    { duration: 950 },
  ).then(() => rm(c, box));
}

/** Simple version for people who asked for less motion: the emoji just fades in on the face and out again. */
export async function calmShow(c: Ctx, glyph: string, at?: Pt) {
  const r = c.rect();
  const { box, i } = spot(c, at ?? center(r), glyph, "sx-obj");
  i.style.fontSize = `${Math.round(unit(r) * 0.5)}px`;
  await anim(i, [{ opacity: 0, transform: "scale(.85)" }, { opacity: 1, transform: "scale(1)", offset: 0.2 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }], { duration: 1500 });
  rm(c, box);
}

// ---------------------------------------------------------------- original art (inline SVG)

const star = (n: number, ro: number, ri: number) =>
  Array.from({ length: n * 2 }, (_, k) => {
    const a = (k / (n * 2)) * Math.PI * 2 - Math.PI / 2;
    const r = k % 2 ? ri : ro;
    return `${(100 + Math.cos(a) * r).toFixed(1)},${(100 + Math.sin(a) * r).toFixed(1)}`;
  }).join(" ");

export const burstSvg = (label: string, fill: string, stroke: string) =>
  `<svg viewBox="0 0 200 200" width="100%" height="100%"><polygon points="${star(11, 98, 62)}" fill="${stroke}" transform="translate(4 5)"/><polygon points="${star(11, 96, 60)}" fill="${fill}" stroke="${stroke}" stroke-width="5" stroke-linejoin="round"/><text x="100" y="118" text-anchor="middle" font-family="system-ui,Impact,sans-serif" font-weight="900" font-size="${label.length > 4 ? 40 : 52}" fill="${stroke}" stroke="#fff" stroke-width="2" paint-order="stroke">${label}</text></svg>`;

export const heartSvg = (a = "#ff7aa8", b = "#e0245e") =>
  `<svg viewBox="0 0 100 92" width="100%"><defs><radialGradient id="hg" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></radialGradient></defs><path d="M50 88C10 58 4 30 22 17 36 8 50 17 50 28 50 17 64 8 78 17 96 30 90 58 50 88Z" fill="url(#hg)"/><ellipse cx="30" cy="27" rx="9" ry="5.5" fill="#fff" opacity=".55" transform="rotate(-35 30 27)"/></svg>`;

export const lipsSvg = (fill = "#d4123f") =>
  `<svg viewBox="0 0 100 76" width="100%"><g stroke="#fff" stroke-opacity=".75" stroke-width="3" stroke-linejoin="round"><path d="M6 36C18 16 38 14 50 26 62 14 82 16 94 36 78 40 62 38 50 40 38 38 22 40 6 36Z" fill="${fill}"/><path d="M6 36C22 40 38 38 50 40 62 38 78 40 94 36 86 58 66 66 50 66 34 66 14 58 6 36Z" fill="${fill}"/></g><path d="M12 36C30 39 40 37 50 39 60 37 70 39 88 36" stroke="#8a0f33" stroke-width="2" fill="none" opacity=".5"/><ellipse cx="38" cy="26" rx="9" ry="3.2" fill="#fff" opacity=".4" transform="rotate(-12 38 26)"/><ellipse cx="50" cy="55" rx="14" ry="4" fill="#fff" opacity=".25"/></svg>`;

export const splatSvg = (fill: string, hi: string) =>
  `<svg viewBox="0 0 200 200" width="100%"><g fill="${fill}"><path d="M100 18C128 8 146 38 168 44 196 52 192 90 172 104 190 130 162 162 132 152 112 178 82 168 70 146 40 156 18 126 34 104 8 88 18 54 50 50 60 26 80 26 100 18Z"/><circle cx="178" cy="150" r="9"/><circle cx="26" cy="40" r="7"/><circle cx="150" cy="14" r="6"/><circle cx="14" cy="150" r="5"/></g><g fill="${hi}" opacity=".55"><ellipse cx="78" cy="62" rx="22" ry="9" transform="rotate(-25 78 62)"/><circle cx="130" cy="80" r="6"/><circle cx="96" cy="120" r="8"/></g></svg>`;

export const handSvg = (fill = "#ff4b5c") =>
  `<svg viewBox="0 0 120 150" width="100%"><g fill="${fill}"><rect x="30" y="66" width="62" height="70" rx="28"/><rect x="26" y="14" width="15" height="62" rx="7.5" transform="rotate(-8 33 45)"/><rect x="45" y="6" width="15" height="68" rx="7.5" transform="rotate(-2 52 40)"/><rect x="64" y="8" width="15" height="68" rx="7.5" transform="rotate(4 71 42)"/><rect x="82" y="20" width="14" height="58" rx="7" transform="rotate(12 89 49)"/><rect x="4" y="78" width="14" height="46" rx="7" transform="rotate(-38 11 101)"/></g></svg>`;

export const hammerSvg = () =>
  `<svg viewBox="0 0 120 120" width="100%"><rect x="52" y="34" width="16" height="82" rx="7" fill="#c98a4b"/><rect x="52" y="34" width="6" height="82" rx="3" fill="#e6b172" opacity=".7"/><rect x="14" y="6" width="92" height="40" rx="10" fill="#e4524a"/><rect x="14" y="6" width="92" height="12" rx="6" fill="#fff" opacity=".28"/><rect x="14" y="14" width="14" height="24" rx="5" fill="#b53a34"/><rect x="92" y="14" width="14" height="24" rx="5" fill="#b53a34"/></svg>`;

export const balloonSvg = () =>
  `<svg viewBox="0 0 100 120" width="100%"><defs><radialGradient id="bg" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#bfe8ff"/><stop offset="1" stop-color="#2f8cf0"/></radialGradient></defs><path d="M50 108 44 118 56 118Z" fill="#2f8cf0"/><ellipse cx="50" cy="55" rx="42" ry="52" fill="url(#bg)"/><ellipse cx="34" cy="34" rx="10" ry="16" fill="#fff" opacity=".5" transform="rotate(25 34 34)"/></svg>`;

/** One arm: sleeve + hand. Mirrored for the other side. */
export const armSvg = () =>
  `<svg viewBox="0 0 170 80" width="100%"><path d="M0 40H112" stroke="#ff8fb7" stroke-width="40" stroke-linecap="round"/><path d="M0 28H112" stroke="#fff" stroke-width="5" opacity=".35" stroke-linecap="round"/><circle cx="134" cy="40" r="24" fill="#ffd2b3"/><circle cx="144" cy="34" r="5" fill="#fff" opacity=".4"/></svg>`;

export const planeSvg = () =>
  `<svg viewBox="0 0 120 90" width="100%"><path d="M4 44 116 4 76 86 56 56Z" fill="#fff"/><path d="M4 44 56 56 116 4Z" fill="#dfe6ff"/><path d="M56 56 76 86 66 54Z" fill="#b9c6f5"/></svg>`;

export const starSvg = () =>
  `<svg viewBox="0 0 200 200" width="100%"><defs><radialGradient id="sg"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#ffd86b"/></radialGradient></defs><polygon points="${star(5, 90, 38)}" fill="url(#sg)" stroke="#fff3b0" stroke-width="4" stroke-linejoin="round"/></svg>`;
