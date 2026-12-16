import { NextResponse } from "next/server";

/**
 * Returns the ICE servers for WebRTC.
 * - STUN: free and unlimited, always included.
 * - TURN (backup relay, optional): Metered Open Relay free plan. Only used when a network blocks a
 *   direct connection. The API key stays on the server.
 * No paid service is used. If TURN isn't configured or its free quota runs out, calls still work on
 * most networks through STUN.
 */

export const dynamic = "force-dynamic";

const STUN: RTCIceServer = { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] };

type IceServer = { urls: string | string[]; username?: string; credential?: string };

export async function GET() {
  const domain = process.env.METERED_DOMAIN; // e.g. yourapp.metered.live
  const apiKey = process.env.METERED_API_KEY;
  if (!domain || !apiKey) return NextResponse.json({ iceServers: [STUN], turn: false });

  try {
    const res = await fetch(
      `https://${domain.replace(/^https?:\/\//, "").replace(/\/+$/, "")}/api/v1/turn/credentials?apiKey=${encodeURIComponent(apiKey)}`,
      { cache: "no-store" },
    );
    if (!res.ok) throw new Error(`Metered TURN ${res.status}`);
    const list = (await res.json()) as IceServer[];
    const turn = (Array.isArray(list) ? list : []).filter((s) =>
      (Array.isArray(s.urls) ? s.urls : [s.urls]).some((u) => u.startsWith("turn")),
    );
    return NextResponse.json({ iceServers: [STUN, ...turn], turn: turn.length > 0 });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ iceServers: [STUN], turn: false });
  }
}
