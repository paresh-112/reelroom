import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextResponse } from "next/server";

/**
 * Which build of the website is live. Open pages ask now and then; when the answer changes, a new version was
 * released and they offer "Refresh". Vercel gives every release its own commit / deployment id; a local
 * `next start` uses Next's build id. Nothing secret, no new settings.
 */

export const dynamic = "force-dynamic";

function buildId(): string {
  const id = process.env.VERCEL_GIT_COMMIT_SHA || process.env.VERCEL_DEPLOYMENT_ID;
  if (id) return id;
  try {
    return readFileSync(join(process.cwd(), ".next", "BUILD_ID"), "utf8").trim();
  } catch {
    return "dev";
  }
}

const BUILD = buildId();

export function GET() {
  return NextResponse.json({ build: BUILD }, { headers: { "Cache-Control": "no-store" } });
}
