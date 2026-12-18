import { NextResponse } from "next/server";

/**
 * The newest Android app, read from version.json in the public releases repo (the same file the app's own update
 * check reads). The website asks here instead of GitHub directly, so the security headers stay as they are.
 * Cached for 10 minutes; free, no key.
 */

export const revalidate = 600;

const VERSION_URL = "https://raw.githubusercontent.com/paresh-112/reelroom-releases/main/version.json";

export async function GET() {
  try {
    const r = await fetch(VERSION_URL, { next: { revalidate: 600 } });
    if (!r.ok) throw new Error(String(r.status));
    const j = (await r.json()) as { versionCode?: unknown; versionName?: unknown; notes?: unknown };
    const versionCode = typeof j.versionCode === "number" ? j.versionCode : 0;
    const versionName = typeof j.versionName === "string" ? j.versionName.slice(0, 20) : "";
    const notes = typeof j.notes === "string" ? j.notes.slice(0, 300) : "";
    return NextResponse.json({ versionCode, versionName, notes });
  } catch {
    return NextResponse.json({ versionCode: 0, versionName: "", notes: "" });
  }
}
