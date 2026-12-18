/**
 * Voice priority ("ducking"): while someone talks, the reels and shared sound go down so their voice comes through.
 * One curve for every player (shared screen sound, listen-mode audio, Watch together, effect sounds), kept here so
 * they all move together.
 */

export type DuckStrength = "light" | "medium" | "strong";

/**
 * Reels level while someone talks. Medium, 0.2, is about -14 dB: a voice sits clearly on top and the reel still
 * plays softly underneath. Light is about -8 dB, strong about -20 dB.
 */
export const DUCK_LEVEL: Record<DuckStrength, number> = { light: 0.4, medium: 0.2, strong: 0.1 };
export const DUCK_ATTACK_MS = 150; // drop fast, so the first words aren't lost
export const DUCK_HOLD_MS = 1000; // stay down through the short pauses between words, so it doesn't pump
export const DUCK_RELEASE_MS = 600; // then come back up smoothly

export function storedDuckStrength(): DuckStrength {
  const s = typeof localStorage !== "undefined" ? localStorage.getItem("reelroom:duckStrength") : null;
  return s === "light" || s === "strong" ? s : "medium";
}

/** A level that glides to its target: down in 150 ms, up in 600 ms. It moves evenly in decibels, which sounds smooth. */
export class Ducker {
  private from = 1;
  private to = 1;
  private at = 0;
  private ms = 0;

  /** Returns true when the target changed (a glide starts). */
  set(target: number, now = performance.now()) {
    if (target === this.to) return false;
    this.from = this.value(now);
    this.to = target;
    this.at = now;
    this.ms = target < this.from ? DUCK_ATTACK_MS : DUCK_RELEASE_MS;
    return true;
  }

  /** The level right now, 0.1..1. */
  value(now = performance.now()) {
    const k = this.ms > 0 ? Math.min(1, Math.max(0, (now - this.at) / this.ms)) : 1;
    return this.from * Math.pow(this.to / this.from, k);
  }

  moving(now = performance.now()) {
    return now - this.at < this.ms;
  }
}
