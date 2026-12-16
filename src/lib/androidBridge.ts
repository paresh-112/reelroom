"use client";

/**
 * Talks to the ReelRoom Android app (when the site runs inside it). The app adds `window.ReelRoomAndroid`
 * and sends events as a `reelroom-android` CustomEvent on window.
 */

type Bridge = {
  available(): boolean;
  appVersion(): string;
  isSharing(): boolean;
  startShare(json: string): void;
  stopShare(): void;
  setInRoom(inRoom: boolean): void;
  openSettings(): void;
};

export type AndroidEvent = { type: "started" | "stopped" | "error" | "replaced" | "cancelled" | "status" | "leave"; [k: string]: unknown };

function bridge(): Bridge | null {
  if (typeof window === "undefined") return null;
  const b = (window as unknown as { ReelRoomAndroid?: Bridge }).ReelRoomAndroid;
  try {
    return b && b.available() ? b : null;
  } catch {
    return null;
  }
}

export function isAndroidApp(): boolean {
  return bridge() !== null;
}

export type NativeShareConfig = {
  roomId: string;
  name: string;
  ownerId: string;
  withVideo: boolean;
  supabaseUrl: string;
  anonKey: string;
  iceServers: RTCIceServer[];
};

export const android = {
  startShare(cfg: NativeShareConfig) {
    bridge()?.startShare(JSON.stringify(cfg));
  },
  stopShare() {
    bridge()?.stopShare();
  },
  setInRoom(inRoom: boolean) {
    bridge()?.setInRoom(inRoom);
  },
  isSharing(): boolean {
    return bridge()?.isSharing() ?? false;
  },
  onEvent(fn: (e: AndroidEvent) => void): () => void {
    const h = (e: Event) => fn((e as CustomEvent<AndroidEvent>).detail);
    window.addEventListener("reelroom-android", h);
    return () => window.removeEventListener("reelroom-android", h);
  },
};
