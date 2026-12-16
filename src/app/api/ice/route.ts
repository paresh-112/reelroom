import { NextResponse } from "next/server";

/**
 * Returns the ICE servers for WebRTC. STUN (free) always; Cloudflare TURN (backup relay) when keys are set.
 * The TURN API token stays on the server; browsers only get short-lived credentials.
 */

export const dynamic = "force-dynamic";

const STUN: RTCIceServer = { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] };

type CfServer = { urls: string | string[]; username?: string; credential?: string };

export async function GET() {
  const keyId = process.env.CF_TURN_KEY_ID;
  const token = process.env.CF_TURN_API_TOKEN;
  if (!keyId || !token) return NextResponse.json({ iceServers: [STUN], turn: false });

  try {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ttl: 86400 }),
        cache: "no-store",
      },
    );
    if (!res.ok) throw new Error(`Cloudflare TURN ${res.status}`);
    const json = (await res.json()) as { iceServers: CfServer | CfServer[] };
    const list = Array.isArray(json.iceServers) ? json.iceServers : [json.iceServers];
    // Browsers time out on port 53, so drop those URLs.
    const iceServers = list
      .map((s) => ({ ...s, urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => !/:53(\?|$)/.test(u)) }))
      .filter((s) => s.urls.length > 0);
    return NextResponse.json({ iceServers: [STUN, ...iceServers], turn: true });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ iceServers: [STUN], turn: false });
  }
}
