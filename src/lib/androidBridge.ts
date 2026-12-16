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
  /** Newer app versions only: pushes a new room key after the host removed someone. */
  updateKey?(json: string): void;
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
  /** Secured rooms: the current room key (base64url, 32 bytes) and its epoch. */
  roomKey: string;
  epoch: number;
};

export const android = {
  /** Old app versions don't have updateKey: they can't join secured rooms. */
  canSecureShare: () => typeof bridge()?.updateKey === "function",
  updateKey(k: { epoch: number; key: string; rm?: string[] }) {
    bridge()?.updateKey?.(JSON.stringify(k));
  },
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
