"use client";

import { useEffect, useRef } from "react";

/** Video only. Sound is played through the mixer in call.ts so we can control every volume. */
export function Video({
  stream,
  mirror,
  fit = "cover",
  className,
}: {
  stream: MediaStream | null;
  mirror?: boolean;
  fit?: "cover" | "contain";
  className?: string;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.srcObject !== stream) el.srcObject = stream;
    if (stream) el.play().catch(() => {});
  }, [stream]);
  return (
    <video
      ref={ref}
      className={className}
      autoPlay
      playsInline
      muted
      style={{ objectFit: fit, transform: mirror ? "scaleX(-1)" : undefined }}
    />
  );
}
