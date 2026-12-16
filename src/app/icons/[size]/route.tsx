import { ImageResponse } from "next/og";

// App icon drawn in code, so there are no image files to keep in sync.
export async function GET(_req: Request, { params }: { params: Promise<{ size: string }> }) {
  const { size: raw } = await params;
  const size = Math.min(1024, Math.max(32, Number(raw) || 192));
  const s = size / 100;
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "linear-gradient(135deg, #ff4f7b, #7a3cff)",
        }}
      >
        <div
          style={{
            width: 46 * s,
            height: 62 * s,
            borderRadius: 10 * s,
            border: `${5 * s}px solid white`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <div
            style={{
              width: 0,
              height: 0,
              borderTop: `${11 * s}px solid transparent`,
              borderBottom: `${11 * s}px solid transparent`,
              borderLeft: `${18 * s}px solid white`,
              marginLeft: 4 * s,
            }}
          />
        </div>
      </div>
    ),
    { width: size, height: size, headers: { "Cache-Control": "public, max-age=31536000, immutable" } },
  );
}
