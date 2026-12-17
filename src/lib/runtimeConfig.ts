"use client";

/**
 * Browser side of /api/config: the Supabase settings for signaling, loaded once per page.
 * null means the site has no Supabase settings, so the app runs in same-browser test mode.
 */

export type SupabaseConfig = { url: string; anonKey: string };

let cached: SupabaseConfig | null | undefined;
let pending: Promise<SupabaseConfig | null> | null = null;

async function fetchConfig(): Promise<SupabaseConfig | null> {
  let lastError: unknown = null;
  // A short network blip must not drop a real room into test mode, so try a few times.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("/api/config", { cache: "no-store" });
      if (!res.ok) throw new Error(`config ${res.status}`);
      const json = (await res.json()) as { supabase?: { url?: unknown; anonKey?: unknown } | null };
      const sb = json.supabase;
      if (sb && typeof sb.url === "string" && typeof sb.anonKey === "string" && sb.url && sb.anonKey)
        return { url: sb.url, anonKey: sb.anonKey };
      return null;
    } catch (e) {
      lastError = e;
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }
  throw new Error(`Couldn't reach ReelRoom. Check your internet connection and try again. (${String(lastError)})`);
}

/** Loads the settings (once; later calls reuse the answer). Throws if the site can't be reached. */
export function loadSupabaseConfig(): Promise<SupabaseConfig | null> {
  if (cached !== undefined) return Promise.resolve(cached);
  pending ??= fetchConfig().then(
    (c) => (cached = c),
    (e) => {
      pending = null; // let the next join try again
      throw e;
    },
  );
  return pending;
}

/** The settings if they're already loaded (after joining a room), else undefined. */
export function supabaseConfigNow(): SupabaseConfig | null | undefined {
  return cached;
}
