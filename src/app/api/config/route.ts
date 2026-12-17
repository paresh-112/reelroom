import { NextResponse } from "next/server";
import { supabaseEnv } from "@/lib/supabaseEnv";

/**
 * Public runtime settings for the browser: the Supabase URL and anon / publishable key used for signaling.
 * Read on the server at request time, so they don't need a NEXT_PUBLIC_ prefix and changing them in Vercel
 * takes effect without a rebuild. Without them the app runs in same-browser test mode.
 */

export const dynamic = "force-dynamic";

export function GET() {
  const sb = supabaseEnv();
  return NextResponse.json(
    { supabase: sb ? { url: sb.url, anonKey: sb.key } : null },
    { headers: { "Cache-Control": "no-store" } },
  );
}
