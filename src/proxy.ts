import { NextResponse, type NextRequest } from "next/server";

/** Hand-typed room links with broken %-encoding would crash routing; send them to a cleaned-up room. */
export function proxy(req: NextRequest) {
  const raw = req.nextUrl.pathname;
  try {
    decodeURIComponent(raw);
    return NextResponse.next();
  } catch {
    const id = raw.replace(/^\/room\//, "").replace(/%[0-9a-f]{0,2}/gi, "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 32);
    const url = req.nextUrl.clone();
    url.pathname = `/room/${id || "lobby"}`;
    return NextResponse.redirect(url);
  }
}

export const config = { matcher: "/room/:path*" };
