/* Love Strikes: the registry. One entry per kind: label, icon, vibration, and `run(ctx)` that draws it.
   To add a throwable: add its name to strikes.ts (THROWS) and an entry here. See docs/ANIMATIONS.md. */

import { REACT_EMOJI, seeded, sfx, vibrate, type Kind } from "./strikes";
import {
  anim, armSvg, balloonSvg, burst, calmShow, center, clampPt, easeIO, easeIn, easeOut, fly, follow, glow, hammerSvg, handSvg, heartSvg,
  lerp, lipsSvg, orbit, pow, put, ring, rm, shake, spot, splatSvg, squash, starSvg, unit, wait, planeSvg, type Ctx, type Pt,
} from "./strikeKit";

export type Def = {
  label: string;
  icon: string; // tray button
  vibe: number[]; // Android vibration when it lands on me (strength = length of the pattern)
  calm: string; // emoji shown by the reduced-motion version
  run: (c: Ctx) => Promise<void>;
  max?: number; // safety cut-off in ms (default 6500)
};

const HEART_COL = "rgba(255,90,150,.95)";
const hit = (c: Ctx, at: Pt, snd: string, extra: Record<string, unknown> = {}) => {
  c.emit("impact", { x: at.x, y: at.y, ...extra });
  c.sfx(snd);
};
/** Face-centred points: the middle of the face, and a cheek. */
const faceAt = (r: DOMRect) => center(r, 0.5, 0.46);
const cheekAt = (r: DOMRect) => center(r, 0.66, 0.56);
const rise = (c: Ctx, at: Pt, glyph: string, n: number, size = 20) => burst(c, glyph, n, at, { r: 70, size, ms: 1100, fall: -60, cone: [-Math.PI * 0.95, -Math.PI * 0.05] });

// ---------------------------------------------------------------- throwables

const punch: Def = {
  label: "Mukka", icon: "👊", vibe: [70, 40, 110], calm: "👊",
  async run(c) {
    const U = unit(c.rect());
    const f = await fly(c, "👊", { ms: 420, size: U * 0.7, arc: 0.1, spin: [0, 0, -22], s0: 0.3, s1: 1.25, z0: -460, ghosts: 4, ease: (t) => easeIn(t) ** 0.85 });
    hit(c, f.at, "pow");
    await wait(100); // the 100 ms impact freeze: the fist stays pressed in before everything reacts
    pow(c, { x: f.at.x - U * 0.1, y: f.at.y - U * 0.36 }, "POW!", U * 0.95);
    ring(c, f.at, U * 0.5, "rgba(255,255,255,.9)", 520, 3);
    squash(c, 0.93, 380);
    shake(c, 14, 560, 1.6);
    void anim(f.i, [{ transform: "scale(1)", opacity: 1 }, { transform: "scale(.82) translate(-8px,-8px)", opacity: 1, offset: 0.25 }, { transform: "scale(.6) translate(-30px,-24px)", opacity: 0 }], { duration: 420, easing: "ease-in" }).then(() => rm(c, f.box));
    orbit(c, "★", 5, 1550, { fx: 0.5, fy: 0.2 }, U * 0.34, U * 0.17);
    await wait(1700);
  },
};

const heart: Def = {
  label: "Heart", icon: "💗", vibe: [40, 40, 40], calm: "💗",
  async run(c) {
    const U = unit(c.rect());
    const f = await fly(c, heartSvg(), { ms: 780, size: U * 0.55, arc: 0.3, spin: [0, 360, 0], s0: 0.35, s1: 1, z0: -380, ease: easeIO, to: cheekAt });
    f.i.classList.add("sx-pulse");
    hit(c, f.at, "chime");
    follow(c, f.box, 0.66, 0.5, f.tf);
    glow(c, HEART_COL, 1400);
    ring(c, f.at, U * 0.4, "rgba(255,120,170,.9)", 700, 2.8);
    rise(c, f.at, "💗", 8);
    await wait(1250);
    await anim(f.i, [{ opacity: 1 }, { opacity: 0, transform: "scale(1.3)" }], { duration: 350 });
    rm(c, f.box);
  },
};

const kiss: Def = {
  label: "Kiss", icon: "💋", vibe: [30, 50, 30], calm: "💋",
  async run(c) {
    const U = unit(c.rect());
    const f = await fly(c, "💋", { ms: 600, size: U * 0.5, arc: 0.22, spin: [20, 540, 15], s0: 0.35, s1: 1.1, z0: -360, ease: easeIO, to: cheekAt });
    hit(c, f.at, "smooch");
    rm(c, f.box);
    // the lipstick mark: stamped on the cheek, stays about 4 seconds, then fades
    const rot = -14 - c.rnd() * 14;
    const { box, i } = spot(c, f.at, lipsSvg(), "sx-mark");
    i.style.width = `${U * 0.42}px`;
    follow(c, box, 0.66, 0.56, `rotate(${rot}deg)`);
    void anim(i, [{ transform: "scale(1.9)", opacity: 0 }, { transform: "scale(.9)", opacity: 1, offset: 0.35 }, { transform: "scale(1)", opacity: 0.95, offset: 0.5 }, { transform: "scale(1)", opacity: 0.9, offset: 0.88 }, { transform: "scale(1)", opacity: 0 }], { duration: 4300 }).then(() => rm(c, box));
    rise(c, f.at, "💗", 7);
    glow(c, "rgba(255,70,120,.8)", 900, 0.6);
    await wait(4400);
  },
};

const hug: Def = {
  label: "Hug", icon: "🤗", vibe: [120, 60, 120, 60, 120], calm: "🤗", max: 5000,
  async run(c) {
    const r = c.rect();
    const U = unit(r);
    const w = Math.max(U * 0.9, 110);
    const mk = (side: -1 | 1, fy: number) => {
      const { box, i } = spot(c, { x: 0, y: 0 }, armSvg(), "sx-arm");
      i.style.width = `${w}px`;
      follow(c, box, side < 0 ? 0 : 1, fy, "", 0, 0);
      i.style.setProperty("--s", String(side));
      return { box, i, side };
    };
    const arms = [mk(-1, 0.52), mk(1, 0.64)];
    c.sfx("whoosh");
    const run = (a: (typeof arms)[number], k: number[]) =>
      anim(a.i, [
        { transform: `translateX(${a.side * w * 0.9}px) scaleX(${-a.side})`, opacity: 0 },
        { transform: `translateX(${-a.side * w * k[0]}px) scaleX(${-a.side})`, opacity: 1, offset: 0.3 },
        { transform: `translateX(${-a.side * w * k[1]}px) scaleX(${-a.side})`, opacity: 1, offset: 0.4 },
        { transform: `translateX(${-a.side * w * k[0]}px) scaleX(${-a.side})`, opacity: 1, offset: 0.5 },
        { transform: `translateX(${-a.side * w * k[1]}px) scaleX(${-a.side})`, opacity: 1, offset: 0.62 },
        { transform: `translateX(${-a.side * w * k[1]}px) scaleX(${-a.side})`, opacity: 1, offset: 0.78 },
        { transform: `translateX(${a.side * w * 0.9}px) scaleX(${-a.side})`, opacity: 0 },
      ], { duration: 2600, easing: "ease-in-out" });
    void Promise.all(arms.map((a, k) => run(a, k ? [0.62, 0.7] : [0.6, 0.68])));
    await wait(780);
    hit(c, center(r), "hug");
    glow(c, "rgba(255,150,190,.8)", 1500, 0.7);
    for (let k = 0; k < 2; k++) {
      squash(c, 0.95, 420);
      await wait(520);
    }
    rise(c, center(c.rect()), "💗", 6, 18);
    await wait(900);
    arms.forEach((a) => rm(c, a.box));
  },
};

const rose: Def = {
  label: "Rose", icon: "🌹", vibe: [40, 30, 40], calm: "🌹", max: 6000,
  async run(c) {
    const U = unit(c.rect());
    const f = await fly(c, "🌹", { ms: 780, size: U * 0.5, arc: 0.28, spin: [0, 1080, 30], s0: 0.35, s1: 1, z0: -380, ease: easeIO, to: (r) => center(r, 0.74, 0.3) });
    hit(c, f.at, "sparkle");
    follow(c, f.box, 0.74, 0.3, f.tf);
    void anim(f.i, [{ transform: "rotate(0deg) scale(1.2)" }, { transform: "rotate(-9deg) scale(1)", offset: 0.3 }, { transform: "rotate(4deg) scale(1)", offset: 0.6 }, { transform: "rotate(0deg) scale(1)" }], { duration: 700 });
    // petals drifting down from it
    const n = 8;
    for (let k = 0; k < n; k++) {
      const { box, i } = spot(c, f.at, "", "sx-petal");
      i.style.width = `${U * 0.07}px`;
      i.style.height = `${U * 0.1}px`;
      const x = (c.rnd() - 0.5) * U * 0.6;
      const d = 1900 + c.rnd() * 900;
      follow(c, box, 0.74, 0.3);
      void wait(150 + k * 110).then(() =>
        anim(i, [
          { transform: "translate(0,0) rotate(0deg) rotateY(0deg)", opacity: 0 },
          { transform: `translate(${x * 0.4}px,${U * 0.15}px) rotate(80deg) rotateY(120deg)`, opacity: 1, offset: 0.15 },
          { transform: `translate(${x}px,${U * 0.9}px) rotate(300deg) rotateY(540deg)`, opacity: 0 },
        ], { duration: d, easing: "ease-in" }).then(() => rm(c, box)),
      );
    }
    await wait(3300);
    await anim(f.i, [{ opacity: 1 }, { opacity: 0 }], { duration: 500 });
    rm(c, f.box);
  },
};

const splat: Def = {
  label: "Splat", icon: "🍅", vibe: [60, 30, 90], calm: "🍅", max: 6500,
  async run(c) {
    const U = unit(c.rect());
    const cream = c.rnd() > 0.55;
    const f = await fly(c, cream ? "🥧" : "🍅", { ms: 440, size: U * 0.4, arc: 0.1, spin: [0, 0, 540], s0: 0.35, s1: 1.2, z0: -420, ghosts: 3 });
    hit(c, f.at, "squish");
    rm(c, f.box);
    shake(c, 8, 420, 1);
    const col = cream ? "#fff4e2" : "#d8321f";
    const rot = (c.rnd() - 0.5) * 50;
    const { box, i } = spot(c, f.at, splatSvg(col, "#fff"), "sx-splat");
    i.style.width = `${U * 0.95}px`;
    follow(c, box, 0.5, 0.46, `rotate(${rot}deg)`);
    void anim(i, [{ transform: "scale(.15)", opacity: 0 }, { transform: "scale(1.12)", opacity: 1, offset: 0.12 }, { transform: "scale(1)", opacity: 1, offset: 0.2 }, { transform: "scale(1)", opacity: 1, offset: 0.7 }, { transform: "scale(1.02)", opacity: 0 }], { duration: 4500, easing: "ease-out" }).then(() => rm(c, box));
    // slow drips (grow downwards from the blob)
    for (let k = 0; k < 4; k++) {
      const d = spot(c, f.at, "", "sx-drip");
      d.i.style.width = `${U * 0.055}px`;
      d.i.style.height = `${U * (0.35 + c.rnd() * 0.35)}px`;
      d.i.style.background = col;
      d.i.style.transformOrigin = "50% 0";
      follow(c, d.box, 0.5, 0.46, "", (k - 1.5) * U * 0.17, U * 0.12);
      void anim(d.i, [{ transform: "scaleY(0)", opacity: 0 }, { transform: "scaleY(.15)", opacity: 1, offset: 0.1 }, { transform: "scaleY(1)", opacity: 1, offset: 0.75 }, { transform: "scaleY(1)", opacity: 0 }], { duration: 4300, easing: "cubic-bezier(.3,.1,.6,1)", delay: 250 + k * 200 }).then(() => rm(c, d.box));
    }
    // then a wiper sweeps the "glass" clean
    await wait(2900);
    const r = c.rect();
    const w = spot(c, { x: 0, y: 0 }, "", "sx-wiper");
    w.i.style.height = `${r.height}px`;
    w.i.style.width = `${Math.max(14, r.width * 0.16)}px`;
    follow(c, w.box, 0, 0.5);
    void anim(w.i, [{ transform: `translateX(0px)`, opacity: 0.0 }, { transform: `translateX(${r.width * 0.2}px)`, opacity: 0.85, offset: 0.1 }, { transform: `translateX(${r.width}px)`, opacity: 0.85, offset: 0.9 }, { transform: `translateX(${r.width * 1.1}px)`, opacity: 0 }], { duration: 1100, easing: "ease-in-out" }).then(() => rm(c, w.box));
    await wait(1500);
  },
};

const slap: Def = {
  label: "Slap", icon: "🖐️", vibe: [30, 30, 80], calm: "🖐️",
  async run(c) {
    const U = unit(c.rect());
    const five = c.rnd() < 0.25; // sometimes it is a friendly high-five instead
    const f = await fly(c, five ? "✋" : "🖐️", { ms: 360, size: U * 0.7, arc: 0.4, spin: [0, 0, 80], s0: 0.35, s1: 1.2, z0: -380, ghosts: 4 });
    hit(c, f.at, five ? "pop" : "slap");
    await wait(70);
    const at = center(c.rect(), 0.62, 0.52);
    if (five) {
      burst(c, ["✨", "⭐", "💥"], 10, f.at, { r: U * 0.7, size: 20 });
      shake(c, 6, 360, 0);
    } else {
      const { box, i } = spot(c, at, handSvg("#ff2d4d"), "sx-print");
      i.style.width = `${U * 0.42}px`;
      follow(c, box, 0.62, 0.52, `rotate(${-12 + c.rnd() * 24}deg)`);
      void anim(i, [{ opacity: 0.0, transform: "scale(1.3)" }, { opacity: 0.8, transform: "scale(1)", offset: 0.15 }, { opacity: 0.6, offset: 0.55 }, { opacity: 0 }], { duration: 1600 }).then(() => rm(c, box));
      // sting lines
      for (let k = 0; k < 7; k++) {
        const a = -0.9 + (k / 6) * 1.8 + Math.PI;
        const l = spot(c, at, "", "sx-line");
        l.i.style.width = `${U * 0.17}px`;
        l.i.style.transform = `rotate(${a}rad)`;
        void anim(l.i, [{ transform: `rotate(${a}rad) translateX(${U * 0.14}px) scaleX(.2)`, opacity: 1 }, { transform: `rotate(${a}rad) translateX(${U * 0.34}px) scaleX(1)`, opacity: 0 }], { duration: 520, easing: "ease-out" }).then(() => rm(c, l.box));
      }
      glow(c, "rgba(255,40,70,.9)", 800, 0.55);
      void c.el?.animate([{ rotate: "0deg", translate: "0 0" }, { rotate: "-6deg", translate: "-10px 0", offset: 0.2 }, { rotate: "3deg", translate: "5px 0", offset: 0.5 }, { rotate: "0deg", translate: "0 0" }], { duration: 520, easing: "ease-out" });
    }
    await anim(f.i, [{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(.85) translate(24px,-10px)" }], { duration: 380, delay: 80 });
    rm(c, f.box);
    await wait(1100);
  },
};

const bonk: Def = {
  label: "Bonk", icon: "🔨", vibe: [80, 40, 100], calm: "🔨", max: 6000,
  async run(c) {
    const U = unit(c.rect());
    const f = await fly(c, hammerSvg(), { ms: 440, size: U * 0.5, arc: -0.25, spin: [0, 0, 80], s0: 0.35, s1: 1.1, z0: -360, ghosts: 3, to: (r) => center(r, 0.5, 0.2) });
    hit(c, f.at, "bonk");
    await wait(90);
    pow(c, { x: f.at.x + U * 0.2, y: f.at.y - U * 0.12 }, "BONK!", U * 0.62, "#ffe66b", "#c2410c");
    squash(c, 0.9, 420, "50% 100%");
    shake(c, 6, 420, 1);
    void anim(f.i, [{ transform: "rotate(0deg)", opacity: 1 }, { transform: "rotate(-30deg) translateY(-30px)", opacity: 1, offset: 0.4 }, { transform: "rotate(-45deg) translateY(-60px)", opacity: 0 }], { duration: 520, delay: 80 }).then(() => rm(c, f.box));
    // a bump on top and birds circling it
    const bump = spot(c, f.at, `<svg viewBox="0 0 100 60" width="100%"><ellipse cx="50" cy="38" rx="42" ry="22" fill="#ff8a7a"/><ellipse cx="40" cy="30" rx="16" ry="7" fill="#fff" opacity=".45"/></svg>`, "sx-bump");
    bump.i.style.width = `${U * 0.3}px`;
    follow(c, bump.box, 0.5, 0.1);
    void anim(bump.i, [{ transform: "scale(0)", opacity: 0 }, { transform: "scale(1.3)", opacity: 1, offset: 0.2 }, { transform: "scale(1)", opacity: 1, offset: 0.3 }, { transform: "scale(1)", opacity: 1, offset: 0.85 }, { transform: "scale(.9)", opacity: 0 }], { duration: 2800 }).then(() => rm(c, bump.box));
    orbit(c, "🐦", 3, 2200, { fx: 0.5, fy: 0.06 }, U * 0.3, U * 0.2, "sx-bird");
    await wait(2900);
  },
};

const balloon: Def = {
  label: "Water balloon", icon: "💦", vibe: [50, 30, 50, 30, 50], calm: "💦",
  async run(c) {
    const U = unit(c.rect());
    const f = await fly(c, balloonSvg(), { ms: 640, size: U * 0.4, arc: 0.3, spin: [0, 0, -18], s0: 0.35, s1: 1, z0: -380, ease: (t) => lerp(easeIO(t), easeIn(t), 0.5) });
    hit(c, f.at, "splash");
    void anim(f.i, [{ transform: "scale(1)", opacity: 1 }, { transform: "scale(1.5)", opacity: 0 }], { duration: 130 }).then(() => rm(c, f.box));
    ring(c, f.at, U * 0.45, "rgba(120,200,255,.95)", 560, 3.2);
    burst(c, "💧", 12, f.at, { r: U * 0.75, size: 20, ms: 1000, fall: 60 });
    shake(c, 9, 480, 1.2);
    // the splash over the glass: a wash that runs down and clears
    const r = c.rect();
    const wash = spot(c, { x: 0, y: 0 }, "", "sx-wash");
    wash.i.style.width = `${r.width}px`;
    wash.i.style.height = `${r.height}px`;
    follow(c, wash.box, 0.5, 0.5);
    void anim(wash.i, [{ transform: "scaleY(.15)", opacity: 0, transformOrigin: "50% 0" }, { transform: "scaleY(1)", opacity: 0.65, offset: 0.1, transformOrigin: "50% 0" }, { transform: "scaleY(1)", opacity: 0.45, offset: 0.5, transformOrigin: "50% 0" }, { transform: "translateY(30px)", opacity: 0, transformOrigin: "50% 0" }], { duration: 2400, easing: "ease-out" }).then(() => rm(c, wash.box));
    await wait(2500);
  },
};

const blow: Def = {
  label: "Blown kiss", icon: "😘", vibe: [25, 40, 25], calm: "😘", max: 5000,
  async run(c) {
    const U = unit(c.rect());
    let lastAt = 0;
    const f = await fly(c, "😘", {
      ms: 980, size: U * 0.3, arc: 0.45, spin: [0, 0, 0], s0: 0.5, s1: 1, z0: -200, ease: easeIO, ghosts: 0, streak: false, to: (r) => cheekAt(r),
      tick: (p, t) => {
        const now = performance.now();
        if (now - lastAt < 85 || t > 0.97) return;
        lastAt = now;
        const { box, i } = spot(c, p, "💗", "sx-bit");
        i.style.fontSize = `${U * (0.09 + c.rnd() * 0.05)}px`;
        void anim(i, [{ transform: "scale(.3)", opacity: 0 }, { transform: "scale(1) translateY(-6px)", opacity: 1, offset: 0.25 }, { transform: `scale(.8) translate(${(c.rnd() - 0.5) * 30}px,-40px)`, opacity: 0 }], { duration: 900 }).then(() => rm(c, box));
      },
    });
    hit(c, f.at, "smooch");
    rm(c, f.box);
    glow(c, "rgba(255,110,160,.9)", 1300, 0.7);
    rise(c, f.at, "💗", 6, 18);
    const b = spot(c, f.at, `<svg viewBox="0 0 100 60" width="100%"><ellipse cx="50" cy="30" rx="46" ry="24" fill="#ff7aa8" opacity=".75"/></svg>`, "sx-blush");
    b.i.style.width = `${U * 0.3}px`;
    follow(c, b.box, 0.66, 0.56);
    void anim(b.i, [{ opacity: 0, transform: "scale(.4)" }, { opacity: 0.9, transform: "scale(1)", offset: 0.2 }, { opacity: 0.8, offset: 0.7 }, { opacity: 0 }], { duration: 2200 }).then(() => rm(c, b.box));
    await wait(2300);
  },
};

// ---------------------------------------------------------------- reactions and stickers

const reaction = (k: keyof typeof REACT_EMOJI, label: string): Def => ({
  label, icon: REACT_EMOJI[k], vibe: [30], calm: REACT_EMOJI[k], max: 4000,
  async run(c) {
    const e = REACT_EMOJI[k];
    const U = unit(c.rect());
    const f = await fly(c, e, { ms: 520, size: U * 0.32, arc: 0.3, spin: [0, 360, 0], s0: 0.4, s1: 1, z0: -280, ease: easeOut });
    hit(c, f.at, "pop");
    void anim(f.i, [{ transform: "scale(1)", opacity: 1 }, { transform: "scale(1.7)", opacity: 0 }], { duration: 380 }).then(() => rm(c, f.box));
    rise(c, f.at, e, 6, 24);
    await wait(1400);
  },
});

const sticker = (icon: string, label: string, run: (c: Ctx) => void): Def => ({
  label, icon, vibe: [20], calm: icon, max: 4500,
  async run(c) {
    run(c);
    await wait(3600);
  },
});
const fade3 = (ms = 3200): Keyframe[] => [{ opacity: 0, transform: "scale(.6)" }, { opacity: 1, transform: "scale(1)", offset: 0.12 }, { opacity: 1, offset: 0.85 }, { opacity: 0, transform: "scale(1)" }].map((k) => ({ ...k }));

const crown = sticker("👑", "Crown", (c) => {
  const U = unit(c.rect());
  const { box, i } = spot(c, center(c.rect()), "👑", "sx-obj");
  i.style.fontSize = `${U * 0.42}px`;
  follow(c, box, 0.5, 0.06);
  c.sfx("sparkle");
  c.emit("impact", { ...center(c.rect(), 0.5, 0.06) });
  void anim(i, [{ transform: "translateY(-50px) rotate(-14deg) scale(.7)", opacity: 0 }, { transform: "translateY(4px) rotate(5deg) scale(1.05)", opacity: 1, offset: 0.15 }, { transform: "translateY(0) rotate(-3deg) scale(1)", opacity: 1, offset: 0.25 }, { transform: "translateY(-2px) rotate(3deg) scale(1)", opacity: 1, offset: 0.55 }, { transform: "translateY(0) rotate(-3deg)", opacity: 1, offset: 0.88 }, { transform: "translateY(-10px)", opacity: 0 }], { duration: 3400 }).then(() => rm(c, box));
  burst(c, ["✨", "⭐"], 6, center(c.rect(), 0.5, 0.06), { r: U * 0.45, size: 16 });
});
const eyes = sticker("😍", "Heart eyes", (c) => {
  const U = unit(c.rect());
  c.sfx("chime");
  c.emit("impact", { ...center(c.rect(), 0.5, 0.38) });
  for (const fx of [0.34, 0.66]) {
    const { box, i } = spot(c, center(c.rect()), heartSvg("#ff8fb7", "#ff2f6f"), "sx-obj");
    i.style.width = `${U * 0.2}px`;
    follow(c, box, fx, 0.38);
    void anim(i, fade3().map((k, n) => (n === 2 ? { ...k, transform: "scale(1.25)" } : k)), { duration: 3200 }).then(() => rm(c, box));
    i.classList.add("sx-pulse");
  }
});
const blush = sticker("😊", "Blush", (c) => {
  const U = unit(c.rect());
  c.sfx("sparkle");
  c.emit("impact", { ...center(c.rect(), 0.5, 0.56) });
  for (const fx of [0.3, 0.7]) {
    const { box, i } = spot(c, center(c.rect()), `<svg viewBox="0 0 100 60" width="100%"><defs><radialGradient id="bl"><stop offset="0" stop-color="#ff5e92" stop-opacity=".95"/><stop offset="1" stop-color="#ff5e92" stop-opacity="0"/></radialGradient></defs><ellipse cx="50" cy="30" rx="50" ry="30" fill="url(#bl)"/></svg>`, "sx-blush");
    i.style.width = `${U * 0.3}px`;
    follow(c, box, fx, 0.56);
    void anim(i, [{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 0.7, offset: 0.5 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }], { duration: 3200 }).then(() => rm(c, box));
  }
});

// ---------------------------------------------------------------- shared animations (everyone in the room sees them)

const vw = () => document.documentElement.clientWidth;
const vh = () => document.documentElement.clientHeight;

/** Things falling over the whole screen for about 6 seconds. */
const rain = (icon: string, label: string, make: (c: Ctx, k: number) => { html: string; cls: string; size: number; bg?: string }, calm: string): Def => ({
  label, icon, vibe: [20, 30, 20], calm, max: 8800,
  async run(c) {
    const n = c.saver ? 14 : 30;
    c.sfx("sparkle");
    for (let k = 0; k < n; k++) {
      const a = make(c, k);
      const x = c.rnd() * vw();
      const { box, i } = spot(c, { x, y: 0 }, a.html, a.cls);
      i.style.fontSize = `${a.size}px`;
      if (!a.cls.includes("sx-bit")) {
        i.style.width = `${a.size}px`;
        i.style.height = `${Math.round(a.size * 1.4)}px`;
      }
      if (a.bg) i.style.background = a.bg;
      const d = 2600 + c.rnd() * 1800;
      const sway = (c.rnd() - 0.5) * 120;
      void wait((k / n) * 3600).then(() =>
        anim(i, [
          { transform: `translate(0,-60px) rotate(0deg) rotateY(0deg)`, opacity: 0 },
          { transform: `translate(${sway * 0.3}px,${vh() * 0.1}px) rotate(40deg) rotateY(120deg)`, opacity: 1, offset: 0.1 },
          { transform: `translate(${-sway}px,${vh() * 0.55}px) rotate(160deg) rotateY(480deg)`, opacity: 1, offset: 0.6 },
          { transform: `translate(${sway}px,${vh() + 40}px) rotate(300deg) rotateY(900deg)`, opacity: 0.9 },
        ], { duration: d, easing: "cubic-bezier(.35,.1,.65,.9)" }).then(() => rm(c, box)),
      );
    }
    await wait(6600);
  },
});
const PETAL = ["#ff7aa8", "#ff4f86", "#ffb3cb", "#ff6b9a"];
const CONF = ["#ff4f86", "#ffd23f", "#3ec9ff", "#7bed9f", "#b388ff", "#ff9f43"];
const rainHearts = rain("💗", "Rain of hearts", (c, k) => ({ html: ["💗", "💕", "💖", "❤️"][k % 4], cls: "sx-bit", size: 20 + c.rnd() * 20 }), "💗");
const rainPetals = rain("🌸", "Rose petals", (c, k) => ({ html: "", cls: "sx-petal", size: 14 + c.rnd() * 8, bg: PETAL[k % 4] }), "🌸");
const rainConfetti = rain("🎉", "Confetti", (c, k) => ({ html: "", cls: "sx-conf", size: 8 + c.rnd() * 6, bg: CONF[k % CONF.length] }), "🎉");

const fireworks: Def = {
  label: "Fireworks", icon: "🎆", vibe: [30, 60, 30, 60, 30], calm: "🎆", max: 6500,
  async run(c) {
    const bursts = c.saver ? 2 : 3;
    for (let b = 0; b < bursts; b++) {
      const at = { x: vw() * (0.2 + c.rnd() * 0.6), y: vh() * (0.18 + c.rnd() * 0.3) };
      // rocket goes up, then the burst
      const rk = spot(c, { x: at.x, y: vh() }, "", "sx-rocket");
      void anim(rk.i, [{ transform: "translateY(0)", opacity: 1 }, { transform: `translateY(${at.y - vh()}px)`, opacity: 1, offset: 0.9 }, { transform: `translateY(${at.y - vh()}px)`, opacity: 0 }], { duration: 650, easing: "ease-out" }).then(() => rm(c, rk.box));
      await wait(650);
      c.sfx("boom");
      const col = CONF[Math.floor(c.rnd() * CONF.length)];
      const n = Math.min(12, 40);
      const keep = c.nodes.size; // sparks are plain nodes: budgeted by the 12 per burst
      void keep;
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2 + c.rnd() * 0.3;
        const r = 70 + c.rnd() * 70;
        const s = spot(c, at, "", "sx-spark");
        s.i.style.background = col;
        void anim(s.i, [{ transform: "translate(0,0) scale(1)", opacity: 1 }, { transform: `translate(${Math.cos(a) * r}px,${Math.sin(a) * r}px) scale(.9)`, opacity: 1, offset: 0.55 }, { transform: `translate(${Math.cos(a) * r * 1.1}px,${Math.sin(a) * r * 1.1 + 50}px) scale(.3)`, opacity: 0 }], { duration: 1500, easing: "cubic-bezier(.1,.8,.3,1)" }).then(() => rm(c, s.box));
      }
      await wait(c.rnd() * 250 + 350);
    }
    await wait(1700);
  },
};

/** Shooting star across both screens. The "Make a wish" button is in the UI (Strikes.tsx). */
const wish: Def = {
  label: "Shooting star", icon: "🌠", vibe: [20, 40, 20], calm: "🌠", max: 5000,
  async run(c) {
    const W = vw();
    const H = vh();
    c.sfx("whoosh");
    let lastAt = 0;
    const f = await fly(c, starSvg(), {
      ms: 2600, size: Math.min(W, H) * 0.12, arc: -0.08, spin: [0, 0, 360], s0: 1, s1: 1, z0: 0, ease: (t) => t, ghosts: 5, from: { x: -40, y: H * 0.12 }, to: () => ({ x: W + 60, y: H * 0.5 }),
      tick: (p, t) => {
        const now = performance.now();
        if (now - lastAt < 90 || c.saver) return;
        lastAt = now;
        const { box, i } = spot(c, p, "✨", "sx-bit");
        i.style.fontSize = "16px";
        void anim(i, [{ transform: "scale(.4)", opacity: 0 }, { transform: "scale(1)", opacity: 1, offset: 0.2 }, { transform: `scale(.3) translateY(26px)`, opacity: 0 }], { duration: 900 }).then(() => rm(c, box));
        void t;
      },
    });
    rm(c, f.box);
    await wait(300);
  },
};
const wished: Def = {
  label: "Wish", icon: "✨", vibe: [15], calm: "✨", max: 3000,
  async run(c) {
    c.sfx("sparkle");
    const at = { x: vw() / 2, y: vh() * 0.3 };
    c.emit("impact", { ...at });
    burst(c, ["✨", "⭐", "💫"], 14, at, { r: Math.min(vw(), vh()) * 0.3, size: 22, ms: 1300 });
    await wait(1700);
  },
};

/** "Missing you": rings pulse outward from the other person's tile. */
const ripple: Def = {
  label: "Missing you", icon: "🫶", vibe: [40, 60, 40, 60, 40], calm: "🫶", max: 5500,
  async run(c) {
    const at = center(c.rect());
    const U = unit(c.rect());
    const far = Math.hypot(Math.max(at.x, vw() - at.x), Math.max(at.y, vh() - at.y));
    c.emit("impact", { ...at });
    glow(c, "rgba(255,90,150,.9)", 3200, 0.8);
    for (let k = 0; k < 4; k++) {
      c.sfx("chime");
      ring(c, at, U * 0.5, "rgba(255,120,175,.85)", 1900, (far * 2.1) / (U * 0.5));
      const h = spot(c, at, "💗", "sx-bit");
      h.i.style.fontSize = `${U * 0.35}px`;
      void anim(h.i, [{ transform: "scale(.5)", opacity: 0 }, { transform: "scale(1.2)", opacity: 1, offset: 0.2 }, { transform: "scale(1)", opacity: 0 }], { duration: 1000 }).then(() => rm(c, h.box));
      await wait(850);
    }
    await wait(900);
  },
};

/** Paper-plane love note: flies to the face, unfolds into the note. */
const plane: Def = {
  label: "Love note", icon: "✈️", vibe: [30, 40, 30], calm: "💌", max: 9000,
  async run(c) {
    const r0 = c.rect();
    const U = unit(r0);
    c.sfx("whoosh");
    const f = await fly(c, planeSvg(), { ms: 1300, size: Math.max(52, U * 0.3), arc: 0.28, spin: [25, 0, 18], s0: 0.5, s1: 0.9, z0: -220, ease: easeIO, ghosts: 3 });
    c.emit("impact", { x: f.at.x, y: f.at.y });
    c.sfx("sparkle");
    void anim(f.i, [{ transform: "scale(1)", opacity: 1 }, { transform: "scale(.2) rotate(40deg)", opacity: 0 }], { duration: 260 }).then(() => rm(c, f.box));
    // the note unfolds (rotateX like paper opening), centred on the face and kept inside the screen
    const w = Math.min(Math.max(180, c.rect().width * 0.9), 270, vw() - 24);
    const at = clampPt(center(c.rect()), w / 2 + 12);
    const { box, i } = spot(c, at, "", "sx-note");
    i.style.width = `${w}px`;
    const t = document.createElement("span");
    t.textContent = c.text; // user text: never innerHTML
    const from = document.createElement("small");
    from.textContent = c.mine ? `💌 from ${c.name}` : "💌 love note";
    i.append(t, from);
    box.style.perspective = "700px";
    clampBox(box, at, w);
    void anim(i, [
      { transform: "rotateX(-90deg) scale(.4)", opacity: 0, transformOrigin: "50% 0" },
      { transform: "rotateX(15deg) scale(1.04)", opacity: 1, offset: 0.35, transformOrigin: "50% 0" },
      { transform: "rotateX(0deg) scale(1)", opacity: 1, offset: 0.5, transformOrigin: "50% 0" },
      { transform: "rotateX(0deg) scale(1)", opacity: 1, offset: 0.92, transformOrigin: "50% 0" },
      { transform: "rotateX(0deg) scale(.96)", opacity: 0, transformOrigin: "50% 0" },
    ], { duration: 6000 }).then(() => rm(c, box));
    rise(c, at, "💗", 6, 18);
    await wait(6100);
  },
};
const clampBox = (box: HTMLElement, at: Pt, w: number) => put(box, clampPt(at, w / 2 + 12));

/** Touch together: two hearts glide to the middle, merge, and beat in time until someone lets go. */
const touch: Def = {
  label: "Touch together", icon: "💞", vibe: [90, 70, 90], calm: "💞", max: 25000,
  async run(c) {
    const W = vw();
    const H = vh();
    const S = Math.min(W, H);
    c.emit("impact", { x: W / 2, y: H / 2 });
    const vg = spot(c, { x: W / 2, y: H / 2 }, "", "sx-vignette");
    vg.i.style.width = `${W}px`;
    vg.i.style.height = `${H}px`;
    const hs = [-1, 1].map((side) => {
      const h = spot(c, { x: W / 2 + side * W * 0.38, y: H / 2 }, heartSvg(), "sx-obj");
      h.i.style.width = `${S * 0.22}px`;
      return { ...h, side };
    });
    void anim(vg.i, [{ opacity: 0 }, { opacity: 0.85 }], { duration: 700 });
    await Promise.all(hs.map((h) => anim(h.i, [{ transform: `translateX(0)`, opacity: 0 }, { transform: `translateX(0)`, opacity: 1, offset: 0.2 }, { transform: `translateX(${-h.side * W * 0.38}px) scale(1.1)`, opacity: 1 }], { duration: 1000, easing: "ease-in-out" })));
    // merge flash, one big heart
    hs.forEach((h) => rm(c, h.box));
    c.sfx("chime");
    ring(c, { x: W / 2, y: H / 2 }, S * 0.2, "rgba(255,255,255,.9)", 700, 4);
    const big = spot(c, { x: W / 2, y: H / 2 }, heartSvg("#ffb3cf", "#ff2f6f"), "sx-obj");
    big.i.style.width = `${S * 0.42}px`;
    void anim(big.i, [{ transform: "scale(1)" }, { transform: "scale(1.2)", offset: 0.15 }, { transform: "scale(1)", offset: 0.3 }, { transform: "scale(1.12)", offset: 0.45 }, { transform: "scale(1)", offset: 0.65 }], { duration: 1200, iterations: Infinity });
    void anim(vg.i, [{ opacity: 0.55 }, { opacity: 0.95, offset: 0.15 }, { opacity: 0.55, offset: 0.3 }, { opacity: 0.8, offset: 0.45 }, { opacity: 0.55, offset: 0.65 }], { duration: 1200, iterations: Infinity });
    const beat = () => {
      if (!c.alive()) return;
      c.sfx("beat");
      vibrate([80, 90, 80]);
    };
    beat();
    const t = setInterval(beat, 1200);
    await c.hold; // held until one of the two lets go
    clearInterval(t);
    void anim(big.i, [{ opacity: 1 }, { opacity: 0, transform: "scale(1.5)" }], { duration: 500 });
    void anim(vg.i, [{ opacity: 0.6 }, { opacity: 0 }], { duration: 600 });
    await wait(650);
  },
};
const untouch: Def = { label: "", icon: "", vibe: [], calm: "", async run() {}, max: 100 };

export const EFFECTS: Record<Kind, Def> = {
  punch, heart, kiss, hug, rose, splat, slap, bonk, balloon, blow,
  r_laugh: reaction("r_laugh", "Laugh"), r_love: reaction("r_love", "Love"), r_wow: reaction("r_wow", "Wow"), r_fire: reaction("r_fire", "Fire"), r_clap: reaction("r_clap", "Clap"),
  s_crown: crown, s_eyes: eyes, s_blush: blush,
  rain_hearts: rainHearts, rain_petals: rainPetals, rain_confetti: rainConfetti, rain_fireworks: fireworks,
  wish, wished, ripple, plane, touch, untouch,
};

// ---------------------------------------------------------------- the engine

export type PlayOpts = {
  kind: Kind;
  id: string;
  layer: HTMLElement;
  fromEl: HTMLElement | null; // the thrower's face (tray button if null)
  toEl: HTMLElement | null; // the face it lands on
  fromPt?: Pt; // used when fromEl is missing (the tray button)
  mine: boolean; // lands on me
  name: string;
  text?: string;
  calm: boolean;
  saver: boolean;
  level: () => number; // 0..1 sound level (0 = silent)
};
export type Handle = { stop: () => void };
const MAX_ACTIVE = 4;
let active = 0;
export const activeCount = () => active;

/** Draws one effect. Returns null when it was dropped (too many at once, or the page is hidden). */
export function play(o: PlayOpts): Handle | null {
  const def = EFFECTS[o.kind];
  if (!def || document.hidden || active >= MAX_ACTIVE) return null;
  const vwid = document.documentElement.clientWidth;
  const vhei = document.documentElement.clientHeight;
  const screen = new DOMRect(0, 0, vwid, vhei);
  let last = o.toEl?.getBoundingClientRect() ?? new DOMRect(vwid * 0.3, vhei * 0.3, vwid * 0.4, vhei * 0.4);
  let dead = false;
  let release: () => void = () => {};
  const rnd = seeded(o.id);
  const c: Ctx = {
    kind: o.kind,
    rnd,
    layer: o.layer,
    origin: o.fromEl?.isConnected ? center(o.fromEl.getBoundingClientRect()) : (o.fromPt ?? { x: vwid / 2, y: vhei - 40 }),
    rect: () => {
      if (o.toEl?.isConnected) last = o.toEl.getBoundingClientRect();
      return last;
    },
    el: o.toEl,
    mine: o.mine,
    calm: o.calm,
    saver: o.saver,
    name: o.name,
    text: o.text ?? "",
    sfx: (n) => sfx(n, o.level()),
    alive: () => !dead,
    nodes: new Set(),
    emit: (phase, d = {}) => {
      const r = c.rect();
      window.dispatchEvent(new CustomEvent("strike", { detail: { phase, kind: o.kind, id: o.id, mine: o.mine, rect: { l: r.left, t: r.top, w: r.width, h: r.height }, ...d } }));
    },
    hold: new Promise<void>((r) => (release = r)),
    followers: [],
    loop: false,
  };
  const ambient = !o.toEl;
  if (ambient) last = screen;
  active++;
  c.emit("start");
  const finish = () => {
    if (dead) return;
    dead = true;
    c.nodes.forEach((n) => n.remove());
    c.nodes.clear();
    active--;
    c.emit("end");
  };
  const body = o.calm && o.kind !== "touch" ? calmShow(c, def.calm, ambient ? { x: vwid / 2, y: vhei * 0.4 } : undefined).then(() => c.emit("impact", { ...center(c.rect()) })) : def.run(c);
  const cap = setTimeout(finish, def.max ?? 6500);
  void body.catch((e) => console.warn("strike", e)).finally(() => {
    clearTimeout(cap);
    finish();
  });
  return {
    stop: () => {
      release();
      setTimeout(finish, 900);
    },
  };
}

export const vibrationFor = (k: Kind) => EFFECTS[k]?.vibe ?? [];
