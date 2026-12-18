import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ANDROID_APP_ON } from "@/lib/features";

export const metadata: Metadata = {
  title: "Download ReelRoom for Android",
  description: "Free Android app: everything the website does, plus share your phone screen with sound.",
};

// Where the APK lives: a file in the public releases repo. Override with NEXT_PUBLIC_APK_URL.
const APK_URL =
  process.env.NEXT_PUBLIC_APK_URL || "https://raw.githubusercontent.com/paresh-112/reelroom-releases/main/reelroom.apk";

export default function DownloadPage() {
  // The Android app can be hidden again with the switch in src/lib/features.ts.
  if (!ANDROID_APP_ON) redirect("/");
  return (
    <main className="center">
      <div className="card download">
        <h1>ReelRoom for Android</h1>
        <p className="lead">
          Free app. Everything the website does, plus two things a phone browser can&apos;t: <strong>share your phone
          screen with its sound</strong> (Instagram reels, YouTube…) and <strong>keep listening with the screen off</strong>.
        </p>
        <a className="primary big" href={APK_URL} download="reelroom.apk">
          Download Android app
        </a>
        <p className="hint">Android 10 or newer · about 20 MB · no Play Store needed · no account</p>

        <h2>Install in 5 steps</h2>
        <ol className="steps">
          <li>
            Tap <strong>Download Android app</strong> above. If Chrome warns about the file type, tap{" "}
            <strong>Download anyway</strong>.
          </li>
          <li>
            Open the downloaded file (<strong>reelroom.apk</strong>) from the notification or the Downloads app.
          </li>
          <li>
            The first time, Android asks to <strong>allow installs from Chrome</strong>: tap <strong>Settings</strong>, turn
            on <strong>Allow from this source</strong>, then go back.
          </li>
          <li>
            Tap <strong>Install</strong>.
          </li>
          <li>
            If <strong>Google Play Protect</strong> says &quot;App scan recommended&quot; (it does this for every app that
            isn&apos;t on the Play Store), tap <strong>More details</strong> → <strong>Install without scanning</strong>. Then
            tap <strong>Open</strong>.
          </li>
        </ol>

        <h2>First time you open it</h2>
        <ul className="steps">
          <li>
            Allow <strong>notifications</strong>: they show that you&apos;re in a room (with Stop sharing and Leave) and tell
            you when an app update is ready.
          </li>
          <li>Join or start a room, then allow the <strong>camera</strong> and <strong>microphone</strong>.</li>
        </ul>

        <h2>Join a friend&apos;s room</h2>
        <ul className="steps">
          <li>
            Tap the invite link your friend sent. It opens straight in the app. If it opens in Chrome instead, open
            ReelRoom, tap <strong>Have a link?</strong> and paste it.
          </li>
          <li>Type your name, tap <strong>Ask to join</strong>, and wait for the host to let you in.</li>
          <li>
            To invite someone yourself, tap <strong>Invite</strong>: Android&apos;s share menu opens, so you can send the
            link on WhatsApp in one tap.
          </li>
        </ul>

        <h2>Share your phone screen</h2>
        <ol className="steps">
          <li>
            In a room, tap the <strong>share</strong> button in the bottom bar.
          </li>
          <li>
            Android asks what to share: <strong>Share entire screen</strong> (everything you open), or{" "}
            <strong>Share one app</strong> and pick Instagram, YouTube… Then tap <strong>Share screen</strong>.
          </li>
          <li>
            Open the app you want to watch. Your friends see it and hear its sound, and you can still talk.
          </li>
          <li>
            Stop with the <strong>stop</strong> button in ReelRoom, or <strong>Stop sharing</strong> in the notification.
          </li>
        </ol>
        <p className="hint">
          Some apps block their sound from being shared (friends then see the screen without sound). Use headphones while
          sharing so your mic doesn&apos;t pick up the sound twice.
        </p>

        <h2>Everything else works like the website</h2>
        <ul className="steps">
          <li>
            <strong>Faces</strong>: drag them anywhere, pinch or use the corner handle to resize, double-tap to make one big.
          </li>
          <li>
            <strong>📺 Watch together</strong>: paste a YouTube or Shorts link and it plays on everyone&apos;s screen, in sync.
          </li>
          <li>
            <strong>🎧 Listen mode</strong>: sound only, and it keeps playing with your phone locked (More → Listen mode).
          </li>
          <li>
            Hearts, cards, chat, the doodle board and the 📸 memory photo, which saves straight to your Photos.
          </li>
          <li>
            A phone call in the middle? Answer it, then come back to ReelRoom: your camera stays on and your voice comes
            back by itself when the call ends.
          </li>
        </ul>

        <h2>Updates</h2>
        <ul className="steps">
          <li>
            <strong>New features on the website</strong> reach the app by themselves. If one comes out while ReelRoom is
            open, a bar says <strong>A new version is ready</strong>: tap <strong>Refresh</strong> (during a call it waits
            until the call is over).
          </li>
          <li>
            <strong>A new app version</strong>: you get a notification, and the app shows <strong>Update available</strong>.
            Tap <strong>Update</strong>, then <strong>Install</strong> in Android&apos;s window. The first time, Android asks
            you to allow ReelRoom to install updates: turn on <strong>Allow from this source</strong> and come back; the
            update continues by itself. Your settings stay.
          </li>
        </ul>

        <h2>iPhone?</h2>
        <p className="hint">
          There&apos;s no iPhone app (Apple charges for that). On an iPhone, use the website: watch YouTube together with 📺,
          or let a friend on a laptop share their screen.
        </p>

        <a className="ghost" href="/">
          ← Back to ReelRoom
        </a>
      </div>
    </main>
  );
}
