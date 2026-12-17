/**
 * Server-side only: where the Supabase settings come from.
 *
 * Preferred names are SUPABASE_URL and SUPABASE_ANON_KEY. They have no NEXT_PUBLIC_ prefix, so Vercel lets you mark
 * them Sensitive, and they are not baked into the website's code at build time: the browser asks /api/config for them
 * when a room opens. The old NEXT_PUBLIC_* names still work as a fallback so existing setups keep running.
 *
 * Both values are meant to be public (the anon / publishable key only allows what the project's security rules allow).
 * Never put a secret or service-role key here: /api/config hands these values to every visitor.
 */
export function supabaseEnv(): { url: string; key: string } | null {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
  const key = (process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim();
  if (!url || !key) return null;
  // A secret key would give every visitor full access: refuse to hand it out.
  if (key.startsWith("sb_secret_")) {
    console.error("SUPABASE_ANON_KEY is a secret key (sb_secret_...). Use the publishable / anon key instead.");
    return null;
  }
  return { url, key };
}
