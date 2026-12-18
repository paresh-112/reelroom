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
  /** App 1.1.0+: saves a data: image URL to the phone's gallery (the WebView can't download blob: links). */
  saveImage?(dataUrl: string, fileName: string): void;
  /** App 1.1.0+: Android's share sheet (WhatsApp…); the WebView has no navigator.share. */
  shareText?(text: string, url: string): void;
  /** App 1.1.0+: "Check for updates" now, and the app's version number. */
  checkForUpdate?(): void;
  appVersionCode?(): number;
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

/**
 * Save a picture on this device. In a browser: a normal download. In the Android app (1.1.0+): straight to the
 * gallery, because the app's WebView ignores downloads. Never uploaded anywhere.
 */
export function saveImageFile(blob: Blob, fileName: string) {
  const b = bridge();
  if (typeof b?.saveImage === "function") {
    const r = new FileReader();
    r.onload = () => typeof r.result === "string" && b.saveImage!(r.result, fileName);
    r.readAsDataURL(blob);
    return;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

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
  /** The app's version number (1.1.0+), else null. */
  versionCode(): number | null {
    try {
      const b = bridge();
      return typeof b?.appVersionCode === "function" ? b.appVersionCode() : null;
    } catch {
      return null;
    }
  },
  /** "1.0.0" inside the app, null in a browser. */
  version(): string | null {
    try {
      return bridge()?.appVersion() ?? null;
    } catch {
      return null;
    }
  },
  /** Opens the app's update check (1.1.0+), or its settings with the "Check for updates" button (1.0.0). */
  checkForUpdate() {
    const b = bridge();
    if (typeof b?.checkForUpdate === "function") b.checkForUpdate();
    else b?.openSettings();
  },
  /** Share sheet inside the app; false when the app can't (browser, or app 1.0.0). */
  shareText(text: string, url: string): boolean {
    const b = bridge();
    if (typeof b?.shareText !== "function") return false;
    b.shareText(text, url);
    return true;
  },
  onEvent(fn: (e: AndroidEvent) => void): () => void {
    const h = (e: Event) => fn((e as CustomEvent<AndroidEvent>).detail);
    window.addEventListener("reelroom-android", h);
    return () => window.removeEventListener("reelroom-android", h);
  },
};
