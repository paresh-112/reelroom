"use client";

import { useEffect, useRef, useState } from "react";
import { COLORS, paint, type DrawStore, type Layer } from "@/lib/draw";

export type Pen = { color: string; width: number; eraser: boolean };

/**
 * One canvas for one layer. Redraws from the store with requestAnimationFrame, only while something changed
 * or is fading. `active` = I can draw on it (pointer events on, touch-action none: only on this canvas).
 */
export function DrawCanvas({
  store,
  layer,
  active,
  pen,
  className,
  grid,
}: {
  store: DrawStore;
  layer: Layer;
  active: boolean;
  pen: Pen;
  className?: string;
  grid?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const dirty = useRef(true);
  const raf = useRef(0);
  const cur = useRef<string | null>(null);
  const size = useRef({ w: 1, h: 1, dpr: 1 });

  useEffect(() => {
    const cv = ref.current!;
    const ctx = cv.getContext("2d")!;
    const frame = () => {
      raf.current = 0;
      const { w, h, dpr } = size.current;
      if (dirty.current) {
        dirty.current = false;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        paint(ctx, w, h, layer, store.strokes[layer], performance.now());
      }
      if (layer === "m") {
        // keep animating the fade while doodles exist; the store drops expired ones
        if (store.prune()) dirty.current = true;
      }
      if (dirty.current) raf.current = requestAnimationFrame(frame);
    };
    const kick = () => {
      dirty.current = true;
      if (!raf.current && document.visibilityState === "visible") raf.current = requestAnimationFrame(frame);
    };
    const fit = () => {
      const r = cv.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      size.current = { w: Math.max(1, r.width), h: Math.max(1, r.height), dpr };
      cv.width = Math.round(r.width * dpr);
      cv.height = Math.round(r.height * dpr);
      kick();
    };
    const ro = new ResizeObserver(fit);
    ro.observe(cv);
    window.addEventListener("orientationchange", fit);
    document.addEventListener("visibilitychange", kick);
    const off = store.subscribe(kick);
    fit();
    return () => {
      off();
      ro.disconnect();
      window.removeEventListener("orientationchange", fit);
      document.removeEventListener("visibilitychange", kick);
      if (raf.current) cancelAnimationFrame(raf.current);
      raf.current = 0;
    };
  }, [store, layer]);

  const pos = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height, w: r.width, h: r.height };
  };
  const down = (e: React.PointerEvent) => {
    if (!active || e.button > 0) return;
    e.preventDefault();
    try {
      ref.current!.setPointerCapture(e.pointerId);
    } catch {}
    const p = pos(e);
    if (pen.eraser && layer === "m") {
      cur.current = "erase";
      store.eraseNear("m", p.x, p.y, p.w, p.h);
    } else cur.current = store.begin(layer, p.x, p.y, pen.color, pen.width, pen.eraser);
  };
  const move = (e: React.PointerEvent) => {
    const id = cur.current;
    if (!id) return;
    const evs = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? [];
    const list = evs.length ? evs : [e.nativeEvent as PointerEvent];
    const r = ref.current!.getBoundingClientRect();
    for (const ev of list) {
      const x = (ev.clientX - r.left) / r.width;
      const y = (ev.clientY - r.top) / r.height;
      if (id === "erase") store.eraseNear("m", x, y, r.width, r.height);
      else store.move(layer, id, x, y);
    }
  };
  const up = () => {
    const id = cur.current;
    cur.current = null;
    if (id && id !== "erase") store.end(layer, id);
  };

  return (
    <canvas
      ref={ref}
      className={`draw-canvas ${active ? "active" : ""} ${className ?? ""}`}
      data-layer={layer}
      data-grid={grid ? "1" : undefined}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    />
  );
}

/** Colours, thickness, eraser, undo, clear. Shared by the movie overlay and the board. */
export function DrawBar({
  pen,
  setPen,
  onUndo,
  onClear,
  clearLabel,
  confirmClear,
  extra,
}: {
  pen: Pen;
  setPen: (p: Pen) => void;
  onUndo: () => void;
  onClear: () => void;
  clearLabel: string;
  confirmClear?: boolean;
  extra?: React.ReactNode;
}) {
  const [ask, setAsk] = useState(false);
  return (
    <div className="draw-bar" onPointerDown={(e) => e.stopPropagation()}>
      <div className="draw-row" role="group" aria-label="Colour">
        {COLORS.map((c) => (
          <button
            key={c}
            className={`swatch ${!pen.eraser && pen.color === c ? "on" : ""}`}
            style={{ background: c }}
            aria-label={`Colour ${c}`}
            onClick={() => setPen({ ...pen, color: c, eraser: false })}
          />
        ))}
      </div>
      <div className="draw-row">
        {[0, 1, 2].map((w) => (
          <button key={w} className={`tool ${pen.width === w ? "on" : ""}`} aria-label={`Thickness ${w + 1}`} onClick={() => setPen({ ...pen, width: w })}>
            <span className="nib" style={{ width: 6 + w * 5, height: 6 + w * 5 }} />
          </button>
        ))}
        <button className={`tool ${pen.eraser ? "on" : ""}`} aria-label="Eraser" onClick={() => setPen({ ...pen, eraser: !pen.eraser })}>
          🧽
        </button>
        <button className="tool" aria-label="Undo my last stroke" onClick={onUndo}>
          ↩️
        </button>
        {ask ? (
          <>
            <button
              className="tool danger"
              onClick={() => {
                setAsk(false);
                onClear();
              }}
            >
              Yes, clear
            </button>
            <button className="tool" onClick={() => setAsk(false)}>
              No
            </button>
          </>
        ) : (
          <button className="tool" aria-label={clearLabel} onClick={() => (confirmClear ? setAsk(true) : onClear())}>
            🗑️
          </button>
        )}
        {extra}
      </div>
    </div>
  );
}

/** Save the board as a PNG on this device (never uploaded). */
export function saveBoardPng(store: DrawStore, w = 1200, h = 900) {
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext("2d")!;
  ctx.fillStyle = "#15171d";
  ctx.fillRect(0, 0, w, h);
  const layerCv = document.createElement("canvas");
  layerCv.width = w;
  layerCv.height = h;
  paint(layerCv.getContext("2d")!, w, h, "b", store.strokes.b, 0);
  ctx.drawImage(layerCv, 0, 0);
  cv.toBlob((b) => {
    if (!b) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(b);
    a.download = `reelroom-doodle-${new Date().toISOString().slice(0, 10)}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }, "image/png");
}
