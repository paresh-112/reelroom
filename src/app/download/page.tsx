import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ANDROID_APP_ON } from "@/lib/features";

export const metadata: Metadata = {
  title: "Download ReelRoom for Android",
  description: "Free Android app: share your phone screen and sound with friends.",
};

// Where the APK lives: a file in the public releases repo. Override with NEXT_PUBLIC_APK_URL.
const APK_URL =
  process.env.NEXT_PUBLIC_APK_URL || "https://raw.githubusercontent.com/paresh-112/reelroom-releases/main/reelroom.apk";

export default function DownloadPage() {
  // The Android app is hidden for now (see src/lib/features.ts): send visitors to the home page instead.
  if (!ANDROID_APP_ON) redirect("/");
  return (
    <main className="center">
      <div className="card download">
        <h1>ReelRoom for Android</h1>
        <p className="lead">
          Free app. Share your phone screen and its sound with friends, and keep listening with your screen off.
        </p>
        <a className="primary big" href={APK_URL} download="reelroom.apk">
          Download Android app
        </a>
        <p className="hint">Android 10 or newer · about 20 MB · no Play Store needed</p>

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
            If <strong>Google Play Protect</strong> says &quot;App scan recommended&quot; (it does this for every new app
            that isn&apos;t on the Play Store), tap <strong>More details</strong> →{" "}
            <strong>Install without scanning</strong>. Then tap <strong>Open</strong>.
          </li>
        </ol>

        <h2>First time you open it</h2>
        <ul className="steps">
          <li>Allow <strong>notifications</strong> (shows that you&apos;re in a room, with Stop and Leave buttons).</li>
          <li>Join a room, then allow the <strong>camera</strong> and <strong>microphone</strong>.</li>
          <li>
            To share: tap the <strong>share</strong> button. Android asks what to share: pick{" "}
            <strong>Share entire screen</strong> (everything you open), or <strong>Share one app</strong> and choose
            Instagram, YouTube… Then tap <strong>Share screen</strong>. Your friends see it and hear its sound. Stop it
            from the app or from the notification.
          </li>
        </ul>

        <h2>Updates</h2>
        <p className="hint">
          When a new version is out, the app shows <strong>Update</strong>. Tap it, then <strong>Update</strong> again
          in Android&apos;s window. The first time, Android asks you to allow ReelRoom to install updates: turn on{" "}
          <strong>Allow from this source</strong> and come back; the update continues by itself. Your settings stay.
        </p>

        <p className="hint">
          Some apps block their sound from being shared (friends then see the screen without sound). Use headphones while
          sharing so your mic doesn&apos;t pick up the sound twice.
        </p>
        <a className="ghost" href="/">
          ← Back to ReelRoom
        </a>
      </div>
    </main>
  );
}
