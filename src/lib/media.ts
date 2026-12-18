/** Capture settings and bitrates. Kept low on purpose to save battery and mobile data. */

export type Quality = "normal" | "saver";

export const PRESETS = {
  normal: {
    cam: { width: 480, height: 360, frameRate: 15, maxBitrate: 300_000 },
    screen: { width: 1280, height: 720, frameRate: 24, maxBitrate: 1_500_000 },
  },
  saver: {
    cam: { width: 320, height: 240, frameRate: 12, maxBitrate: 120_000 },
    screen: { width: 854, height: 480, frameRate: 15, maxBitrate: 700_000 },
  },
} as const;

// Voice at 40 kbps: clearly better Opus speech than 32 kbps, still tiny next to video.
export const AUDIO_BITRATE = { mic: 40_000, screen: 64_000 };

export function cameraConstraints(q: Quality, facing: "user" | "environment"): MediaTrackConstraints {
  const p = PRESETS[q].cam;
  return {
    facingMode: facing,
    width: { ideal: p.width },
    height: { ideal: p.height },
    frameRate: { ideal: p.frameRate, max: p.frameRate },
  };
}

export const MIC_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
};

export function screenOptions(q: Quality): DisplayMediaStreamOptions {
  const p = PRESETS[q].screen;
  return {
    video: {
      width: { max: p.width },
      height: { max: p.height },
      frameRate: { ideal: p.frameRate, max: p.frameRate },
    },
    // Reels sound: keep it clean (no voice processing) so music sounds right.
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      suppressLocalAudioPlayback: false,
    } as MediaTrackConstraints,
    // Chrome hints: offer "share tab audio" and default to a tab, which is where reels play.
    ...({ systemAudio: "include", selfBrowserSurface: "exclude", surfaceSwitching: "include", preferCurrentTab: false } as object),
  };
}

export function canShareScreen(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";
}

export const DEFAULT_ICE: RTCIceServer[] = [
  { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] },
];
