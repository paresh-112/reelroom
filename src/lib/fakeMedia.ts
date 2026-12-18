"use client";

/**
 * Test-only synthetic camera, mic and screen. Turned on by adding ?fake=1 to the URL.
 * It only replaces this browser's own outgoing media, so it is harmless for real users.
 * All fake audio is silent by default; window.__fakeMedia lets tests change that and simulate errors.
 */

type FakeConfig = {
  denyUserMedia: boolean; // getUserMedia rejects with NotAllowedError
  cancelShare: boolean; // getDisplayMedia rejects as if Cancel was pressed
  shareAudio: boolean; // include tab audio when sharing
  talking: boolean; // fake mic produces a tone (for speaking / ducking tests)
  noCamera: boolean; // no camera connected: NotFoundError, no videoinput listed
  noMic: boolean;
  /** What permissions.query says for camera and mic ("prompt" = a phone dropped an "Allow this time" grant). */
  permission: PermissionState;
  /** A phone call has the mic: asking for it fails as busy (NotReadableError), or never answers at all. */
  micBusy: boolean;
  micHangs: boolean;
  /** A video call has the camera: asking for it fails as busy. */
  camBusy: boolean;
};

declare global {
  interface Window {
    __fakeMedia?: FakeConfig & {
      setTalking(on: boolean): void;
      plugCamera(): void;
      unplugCamera(): void;
      plugMic(): void;
      unplugMic(): void;
      /** Simulate the OS pausing (muting) or taking (ending) the live mic/camera, as a phone call does. */
      mute(kind: "audio" | "video", on: boolean): void;
      takeAway(kind: "audio" | "video"): void;
      /** The fake camera stays "live" but stops giving new pictures, as some phones do after the background. */
      freezeCamera(on: boolean): void;
      /** Pretend the page went to the background (switching apps on a phone) or came back. Hiding also pauses the
       *  videos, as phones do. */
      setHidden(on: boolean): void;
    };
  }
}

export function installFakeMedia() {
  if (typeof window === "undefined" || window.__fakeMedia) return;
  if (new URLSearchParams(window.location.search).get("fake") !== "1") return;
  const md = navigator.mediaDevices;
  if (!md?.getUserMedia) return; // insecure page: leave it as it is so that case can be tested

  let ctx: AudioContext | null = null;
  const frozen = new WeakSet<MediaStreamTrack>(); // cameras that stopped drawing (a reopened camera draws again)
  const voiceGains: GainNode[] = [];
  const audio = () => (ctx ??= new AudioContext());

  const tone = (freq: number, level: number) => {
    const ac = audio();
    void ac.resume();
    const osc = ac.createOscillator();
    osc.frequency.value = freq;
    const gain = ac.createGain();
    gain.gain.value = level;
    const dest = ac.createMediaStreamDestination();
    osc.connect(gain).connect(dest);
    osc.start();
    return { track: dest.stream.getAudioTracks()[0], gain };
  };

  const video = (label: string, w: number, h: number, fps: number) => {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext("2d")!;
    const as = new URLSearchParams(window.location.search).get("as");
    const name = localStorage.getItem(`reelroom:name${as ? `:${as.toLowerCase()}` : ""}`) ?? "Test";
    let frame = 0;
    let track: MediaStreamTrack | null = null;
    const timer = setInterval(() => {
      if (track && frozen.has(track)) return; // no redraw: captureStream gives no new frames
      frame++;
      g.fillStyle = `hsl(${(frame * 5) % 360} 60% 35%)`;
      g.fillRect(0, 0, w, h);
      g.fillStyle = "#fff";
      g.font = `${Math.round(h / 8)}px sans-serif`;
      g.fillText(`${label} ${name}`, 16, h / 2);
      g.fillText(String(frame), 16, h / 2 + h / 6);
    }, 1000 / fps);
    track = canvas.captureStream(fps).getVideoTracks()[0];
    track.addEventListener("ended", () => clearInterval(timer));
    const stop = track.stop.bind(track);
    track.stop = () => {
      clearInterval(timer);
      stop();
    };
    return track;
  };

  const params = new URLSearchParams(window.location.search);
  const config: FakeConfig = {
    denyUserMedia: false,
    cancelShare: false,
    shareAudio: true,
    talking: false,
    noCamera: params.get("nocam") === "1",
    noMic: params.get("nomic") === "1",
    permission: "granted",
    micBusy: false,
    micHangs: false,
    camBusy: false,
  };
  const live: MediaStreamTrack[] = [];
  const changed = () => md.dispatchEvent(new Event("devicechange"));
  const unplug = (kind: "audio" | "video") => {
    for (const t of live.filter((t) => t.kind === kind && t.readyState === "live")) {
      t.stop();
      t.dispatchEvent(new Event("ended"));
    }
  };
  window.__fakeMedia = Object.assign(config, {
    setTalking(on: boolean) {
      config.talking = on;
      for (const g of voiceGains) g.gain.value = on ? 0.05 : 0;
    },
    plugCamera() {
      config.noCamera = false;
      changed();
    },
    unplugCamera() {
      config.noCamera = true;
      unplug("video");
      changed();
    },
    plugMic() {
      config.noMic = false;
      changed();
    },
    unplugMic() {
      config.noMic = true;
      unplug("audio");
      changed();
    },
    mute(kind: "audio" | "video", on: boolean) {
      for (const t of live.filter((t) => t.kind === kind && t.readyState === "live")) {
        Object.defineProperty(t, "muted", { get: () => on, configurable: true });
        t.dispatchEvent(new Event(on ? "mute" : "unmute"));
      }
    },
    takeAway(kind: "audio" | "video") {
      unplug(kind); // the device is still there, so getting it back works
    },
    freezeCamera(on: boolean) {
      for (const t of live.filter((t) => t.kind === "video" && t.readyState === "live"))
        if (on) frozen.add(t);
        else frozen.delete(t);
    },
    setHidden(on: boolean) {
      if (on) {
        Object.defineProperty(document, "visibilityState", { get: () => "hidden", configurable: true });
        Object.defineProperty(document, "hidden", { get: () => true, configurable: true });
        document.querySelectorAll("video").forEach((v) => v.pause());
      } else {
        Reflect.deleteProperty(document, "visibilityState");
        Reflect.deleteProperty(document, "hidden");
      }
      document.dispatchEvent(new Event("visibilitychange"));
    },
  });

  // Fake devices count as already allowed (unless a test sets config.permission), so auto-recovery can be tested
  // without permission prompts.
  const realQuery = navigator.permissions?.query?.bind(navigator.permissions);
  if (realQuery)
    navigator.permissions.query = (async (d: PermissionDescriptor) =>
      (d.name as string) === "camera" || (d.name as string) === "microphone"
        ? ({ state: config.permission } as PermissionStatus)
        : realQuery(d)) as typeof navigator.permissions.query;

  md.enumerateDevices = async () => {
    const list: MediaDeviceInfo[] = [];
    const dev = (kind: MediaDeviceKind, label: string) =>
      ({ kind, label, deviceId: label, groupId: "fake", toJSON: () => ({}) }) as MediaDeviceInfo;
    if (!config.noMic) list.push(dev("audioinput", "Fake mic"));
    if (!config.noCamera) list.push(dev("videoinput", "Fake camera"));
    list.push(dev("audiooutput", "Fake speaker"));
    return list;
  };

  md.getUserMedia = async (c?: MediaStreamConstraints) => {
    if (config.denyUserMedia) throw new DOMException("Permission denied", "NotAllowedError");
    if ((c?.video && config.noCamera) || (c?.audio && config.noMic))
      throw new DOMException("Requested device not found", "NotFoundError");
    if ((c?.audio && config.micBusy) || (c?.video && config.camBusy))
      throw new DOMException("Could not start source", "NotReadableError");
    if (c?.audio && config.micHangs) return new Promise<MediaStream>(() => {}); // never answers
    const out = new MediaStream();
    if (c?.video) out.addTrack(video("CAM", 320, 240, 15));
    if (c?.audio) {
      const t = tone(440, config.talking ? 0.05 : 0);
      voiceGains.push(t.gain);
      out.addTrack(t.track);
    }
    live.push(...out.getTracks());
    return out;
  };

  md.getDisplayMedia = async () => {
    if (config.cancelShare) throw new DOMException("Permission denied by user", "NotAllowedError");
    const out = new MediaStream([video("REELS", 640, 360, 15)]);
    if (config.shareAudio) out.addTrack(tone(660, 0).track);
    return out;
  };
}
