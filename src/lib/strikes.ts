/* Love Strikes: the shared vocabulary (kinds, message checks, rate limits, settings, sound, hearts counter).
   The drawing code lives in strikeKit.ts / strikeEffects.ts; the React side in components/Strikes.tsx. */

// ---------------------------------------------------------------- kinds

/** Things you throw at a face (shown in the tray, in this order). */
export const THROWS = ["punch", "heart", "kiss", "hug", "rose", "splat", "slap", "bonk", "balloon", "blow"] as const;
/** Quick reactions: the emoji flies to the face and pops. */
export const REACTS = ["r_laugh", "r_love", "r_wow", "r_fire", "r_clap"] as const;
/** Face stickers, about 3 seconds, pure CSS. */
export const STICKERS = ["s_crown", "s_eyes", "s_blush"] as const;
/** Ambient animations for everyone in the room. `touch` / `untouch` / `wished` are small control messages. */
export const SHARED = ["rain_hearts", "rain_petals", "rain_confetti", "rain_fireworks", "wish", "wished", "ripple", "plane", "touch", "untouch"] as const;

export const KINDS = [...THROWS, ...REACTS, ...STICKERS, ...SHARED] as const;
export type Kind = (typeof KINDS)[number];
const KIND_SET = new Set<string>(KINDS);
export const isKind = (k: unknown): k is Kind => typeof k === "string" && KIND_SET.has(k);

/** Old app versions sent {e: "💗"} as an "fx" message. Still understood. */
export const LEGACY_FX: Record<string, Kind> = {
  "💗": "heart", "💋": "kiss", "🤗": "hug", "😂": "r_laugh", "😍": "r_love", "😮": "r_wow", "🔥": "r_fire", "👏": "r_clap",
};
export const REACT_EMOJI: Record<(typeof REACTS)[number], string> = { r_laugh: "😂", r_love: "😍", r_wow: "😮", r_fire: "🔥", r_clap: "👏" };

// ---------------------------------------------------------------- the message

export type StrikeMsg = { kind: Kind; id: string; to: string; text?: string };
const MSG_MAX = 260; // characters of JSON

/** Checks an incoming payload from the network. Returns a clean copy, or null if anything is off. */
export function parseMsg(p: unknown): StrikeMsg | null {
  if (!p || typeof p !== "object") return null;
  try {
    if (JSON.stringify(p).length > MSG_MAX) return null; // size cap on what actually arrived, not on our clean copy
  } catch {
    return null;
  }
  const m = p as Record<string, unknown>;
  if (!isKind(m.kind) || typeof m.id !== "string" || !/^[a-z0-9]{4,12}$/.test(m.id)) return null;
  if (typeof m.to !== "string" || m.to.length > 80) return null;
  let text: string | undefined;
  if (m.kind === "plane") {
    if (typeof m.text !== "string") return null;
    // eslint-disable-next-line no-control-regex
    text = m.text.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 60);
    if (!text) return null;
  }
  const out: StrikeMsg = { kind: m.kind, id: m.id, to: m.to, ...(text ? { text } : {}) };
  return JSON.stringify(out).length <= MSG_MAX ? out : null;
}
export const newId = () => Math.random().toString(36).slice(2, 10).padEnd(6, "0");

/** Small seeded random so everyone sees the same dice rolls (variants, wobble) for the same strike id. */
export function seeded(id: string) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246477643) + 0x9e3779b9;
    h ^= h >>> 13;
    return ((h >>> 0) % 100000) / 100000;
  };
}

// ---------------------------------------------------------------- rate limits

/** At most one per `gap` ms and `burst` per `span` ms. Used when sending (500 ms / 6 per 5 s) and, looser, per friend when receiving. */
export class Limiter {
  private at: number[] = [];
  constructor(
    private gap: number,
    private burst: number,
    private span: number,
  ) {}
  ok(now = Date.now()): boolean {
    this.at = this.at.filter((t) => now - t < this.span);
    const last = this.at[this.at.length - 1];
    if (this.at.length >= this.burst || (last !== undefined && now - last < this.gap)) return false;
    this.at.push(now);
    return true;
  }
}
export const sendLimiter = () => new Limiter(500, 6, 5000);
export const recvLimiter = () => new Limiter(250, 8, 5000);

// ---------------------------------------------------------------- settings (this device only)

const LS = {
  get: (k: string) => {
    try {
      return localStorage.getItem(`reelroom:${k}`);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(`reelroom:${k}`, v);
    } catch {}
  },
};
export const prefs = {
  /** Playful hits (punch, slap, bonk, splat, balloon) land as real hits. Default: on in Couple rooms, off in Friends rooms. */
  playful: (couple: boolean) => (LS.get("playful") ?? (couple ? "1" : "0")) === "1",
  setPlayful: (on: boolean) => LS.set("playful", on ? "1" : "0"),
  sound: () => LS.get("fxSound") !== "0",
  setSound: (on: boolean) => LS.set("fxSound", on ? "1" : "0"),
  /** Calm effects: simple fades. Follows the system "reduce motion" setting until the person chooses. */
  calm: () => (LS.get("calm") ?? (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches ? "1" : "0")) === "1",
  setCalm: (on: boolean) => LS.set("calm", on ? "1" : "0"),
  muted: (): string[] => {
    try {
      const a = JSON.parse(LS.get("fxMuted") ?? "[]");
      return Array.isArray(a) ? a.filter((x) => typeof x === "string").slice(0, 20) : [];
    } catch {
      return [];
    }
  },
  setMuted: (names: string[]) => LS.set("fxMuted", JSON.stringify(names.slice(0, 20))),
};

/** Throws that can be unkind. When "Playful hits" is off they arrive as a gentle heart. */
export const ROUGH = new Set<Kind>(["punch", "slap", "bonk", "splat", "balloon"]);

// ---------------------------------------------------------------- hearts today (local only, never sent)

const day = () => new Date().toISOString().slice(0, 10);
export function heartsToday(): number {
  try {
    const j = JSON.parse(LS.get("hearts") ?? "{}") as { d?: string; n?: number };
    return j.d === day() ? Math.max(0, Number(j.n) || 0) : 0;
  } catch {
    return 0;
  }
}
export function addHeart(): number {
  const n = heartsToday() + 1;
  LS.set("hearts", JSON.stringify({ d: day(), n }));
  return n;
}
export const LOVING = new Set<Kind>(["heart", "kiss", "hug", "rose", "blow", "r_love", "touch", "wish"]);

// ---------------------------------------------------------------- tiny synthesized sounds (WebAudio, no files)

type Step = ["n" | OscillatorType, number, number, number, number, number?]; // type, f0, f1, seconds, volume, delay
const SFX: Record<string, Step[]> = {
  thump: [["sine", 170, 42, 0.2, 1], ["n", 500, 160, 0.1, 0.7]],
  pow: [["sine", 130, 36, 0.28, 1], ["n", 900, 120, 0.16, 0.9], ["square", 90, 50, 0.1, 0.25]],
  chime: [["triangle", 660, 990, 0.22, 0.5], ["triangle", 990, 1480, 0.3, 0.4, 0.1]],
  smooch: [["n", 1800, 1100, 0.05, 0.8], ["sine", 520, 250, 0.09, 0.6, 0.03]],
  squish: [["n", 1300, 220, 0.32, 0.9], ["sine", 200, 90, 0.2, 0.4]],
  slap: [["n", 3200, 1400, 0.07, 1], ["sine", 330, 110, 0.1, 0.6]],
  bonk: [["square", 240, 110, 0.12, 0.45], ["sine", 900, 480, 0.07, 0.5], ["sine", 500, 700, 0.25, 0.3, 0.12]],
  pop: [["sine", 900, 170, 0.09, 0.8], ["n", 2600, 500, 0.09, 0.6]],
  splash: [["n", 2400, 400, 0.4, 0.8]],
  hug: [["sine", 196, 262, 0.55, 0.45], ["sine", 247, 330, 0.55, 0.35, 0.06]],
  sparkle: [["triangle", 880, 880, 0.12, 0.4], ["triangle", 1175, 1175, 0.12, 0.35, 0.07], ["triangle", 1568, 1568, 0.2, 0.3, 0.14]],
  whoosh: [["n", 400, 2400, 0.25, 0.35]],
  beat: [["sine", 75, 42, 0.14, 1], ["sine", 62, 38, 0.16, 0.8, 0.2]],
  boom: [["n", 700, 70, 0.45, 0.9], ["sine", 90, 40, 0.3, 0.6]],
};

let ac: AudioContext | null = null;
let noiseBuf: AudioBuffer | null = null;
/** `level` is 0..1 (0 = silent). The caller works it out from the app's mute, "Effects sound" and ducking. */
export function sfx(name: string, level: number) {
  const steps = SFX[name];
  if (!steps || level <= 0 || typeof AudioContext === "undefined") return;
  try {
    ac ??= new AudioContext();
    if (ac.state === "suspended") void ac.resume().catch(() => {});
    if (ac.state !== "running") return; // no tap yet on this page: stay silent rather than error
    const a = ac;
    noiseBuf ??= (() => {
      const b = a.createBuffer(1, a.sampleRate / 2, a.sampleRate);
      const d = b.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      return b;
    })();
    const master = a.createGain();
    master.gain.value = 0.22 * Math.min(1, level);
    master.connect(a.destination);
    for (const [type, f0, f1, dur, vol, delay = 0] of steps) {
      const t0 = a.currentTime + delay;
      const g = a.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(vol, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      let src: AudioScheduledSourceNode;
      if (type === "n") {
        const s = a.createBufferSource();
        s.buffer = noiseBuf;
        const f = a.createBiquadFilter();
        f.type = "bandpass";
        f.Q.value = 0.8;
        f.frequency.setValueAtTime(f0, t0);
        f.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t0 + dur);
        s.connect(f).connect(g);
        src = s;
      } else {
        const o = a.createOscillator();
        o.type = type;
        o.frequency.setValueAtTime(f0, t0);
        o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
        o.connect(g);
        src = o;
      }
      g.connect(master);
      src.start(t0);
      src.stop(t0 + dur + 0.05);
    }
    setTimeout(() => master.disconnect(), 1500);
  } catch {}
}

export function vibrate(pattern: number[]) {
  try {
    navigator.vibrate?.(pattern); // Android only; iPhone ignores it
  } catch {}
}
