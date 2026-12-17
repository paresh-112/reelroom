"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Cropping the top and bottom of a camera picture cuts off foreheads and chins, so in "face" mode we only allow a
 * little of it: if more than this share of the height would be cut, the whole picture is shown with dark bars
 * instead. Cropping the sides is fine (faces are centered), so a tall tile always fills.
 */
const MAX_HEIGHT_CROP = 0.2;

/** Video only. Sound is played through the mixer in call.ts so we can control every volume. */
export function Video({
  stream,
  mirror,
  fit = "face",
  className,
}: {
  stream: MediaStream | null;
  mirror?: boolean;
  /** "face": fill the box but never cut much of the top/bottom (cameras). "contain": always the whole picture. */
  fit?: "face" | "cover" | "contain";
  className?: string;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [faceFit, setFaceFit] = useState<"cover" | "contain">("cover");

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.srcObject !== stream) el.srcObject = stream;
    if (stream) el.play().catch(() => {});
  }, [stream]);

  // Pick cover or contain from the picture's shape vs the box's shape. Both change: the box when the window or grid
  // changes, the picture when a phone rotates or the camera switches.
  useEffect(() => {
    const el = ref.current;
    if (!el || fit !== "face") return;
    const update = () => {
      const vw = el.videoWidth;
      const vh = el.videoHeight;
      const bw = el.clientWidth;
      const bh = el.clientHeight;
      if (!vw || !vh || !bw || !bh) return;
      // Share of the picture's height that stays visible when it covers the box.
      const visibleHeight = Math.min(1, vw / vh / (bw / bh));
      setFaceFit(visibleHeight < 1 - MAX_HEIGHT_CROP ? "contain" : "cover");
    };
    update();
    el.addEventListener("loadedmetadata", update);
    el.addEventListener("resize", update); // the picture's size changed (rotation, camera switch)
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener("loadedmetadata", update);
      el.removeEventListener("resize", update);
      ro.disconnect();
    };
  }, [fit, stream]);

  return (
    <video
      ref={ref}
      className={className}
      autoPlay
      playsInline
      muted
      style={{ objectFit: fit === "face" ? faceFit : fit, transform: mirror ? "scaleX(-1)" : undefined }}
    />
  );
}
