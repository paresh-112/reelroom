# ReelRoom Android app

Free app for Android 10 or newer. It does everything the website does, plus two things a website
can't do on Android:

- **Share your phone screen with sound** (Instagram reels, YouTube, music…)
- **Keep listening with the screen off** (Listen mode keeps playing when the phone is locked)

No Play Store needed. You download it from the ReelRoom website.

---

## 1. Install (one time)

1. On your phone, open the ReelRoom website and tap **📱 Get the Android app**, then **Download Android app**.
2. Chrome may say *"File might be harmful"*. That's normal for apps outside the Play Store: tap **Download anyway**.
3. Open **reelroom.apk** (from the Downloads app or the download notification).
4. The first time, Android says installing from Chrome isn't allowed. Tap **Settings**, turn on
   **Allow from this source**, then go back.
5. Tap **Install**.
6. **Google Play Protect** may say *"App scan recommended"*. It says this for every app that isn't on the
   Play Store. Tap **More details** → **Install without scanning**.
7. Tap **Open**.

![Download page](android/01-download-page.png) ![Play Protect](android/04-play-protect.png)

## 2. First time you open it

- **Notifications: Allow.** While you're in a room, a notification shows **Stop sharing** and **Leave**, and
  you're told when a new version of the app is ready.
- Join a room and allow the **camera** and **microphone**.

## 3. Join a room

1. Open the **link** your friend (the host) sent you. It opens in the app (app 1.1.0 or newer; 1.0.0 opens it
   in Chrome).
2. Type your name and tap **Ask to join**. You wait on a screen until the host lets you in: your camera and
   microphone start only after that.
3. When the host taps **Admit**, you're in. If the host used **Remember this person**, you'll be let in
   automatically next time.

The host is the person who started the room (marked 👑). Only the host can let people in or remove them.

![Waiting for the host](android/21-waiting-for-host.png) ![Removed by the host](android/26-removed-by-host.png)

## 4. Share your phone screen

1. In a room, tap the **share** button (screen with an arrow).
2. Android asks what to share:
   - **Share entire screen**: everything you open is shared.
   - **Share one app**: pick Instagram, YouTube…; only that app is shared.
3. Tap **Share screen**. A red timer appears at the top of your phone.
4. Open Instagram / YouTube and play. Your friends see it full screen with your faces floating on top,
   and hear its sound.
5. Stop: tap the share button again, or **Stop sharing** in the notification.

Tips:

- Use **headphones** so your mic doesn't pick up the sound twice.
- Your voice still goes to your friends while you share.
- Only one person shares at a time: if a friend starts sharing, yours stops and you're told.

![Sharing](android/12-sharing.png) ![What friends see](android/13-viewer-sees-phone.png)

## 5. Listen together with the screen off

When a friend shares **audio only** (podcast, music), the app switches to **Listen mode** by itself:
video is off to save battery and data, and the sound keeps playing when you lock your phone.
Use **Pause** in the app to mute it for yourself.

![Listen mode](android/15-listen-mode.png)

## 6. Also works in the app (1.1.0+)

- **Save** memory photos and doodle boards: they go to your gallery, in **Pictures/ReelRoom**.
- **Share an invite** to WhatsApp or any app with Android's share sheet.
- **Full screen** in movie mode (press Back to leave it).
- The screen **stays on** during a call, and heart / strike effects **vibrate**.

## 7. Updates

When a new version is out, you hear about it two ways:

- **In the app:** **Update available** shows when you open it, and again every few hours if you keep it open.
  The website can also start this check (Settings → **Check for updates** does the same).
- **Even when the app is closed:** about twice a day the app checks in the background and posts a notification
  *"ReelRoom 1.2.0 is ready. Tap to update."* once per new version (only if notifications are allowed).
  Tapping it opens the app on **Update available**.

Tap **Update**, then **Update** again in Android's window (and **More details → Install without scanning** if
Play Protect asks). The first time, Android asks you to allow ReelRoom to install updates: turn on
**Allow from this source** and come back. The update continues by itself. Your rooms and settings stay.

![Update](android/16-update-available.png)

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Friends see my screen but hear no sound | Some apps block their sound from being shared. Try another app, or share from a laptop instead. |
| "ReelRoom isn't ready yet" | The website hasn't been published yet, or you're offline. Tap **Try again** in a moment. |
| "Couldn't open …" when the app starts | The website address changed or is down. Open the app again once you're online; it picks up the new address by itself. |
| Sound stops when the screen is locked | Turn off **Battery saver**, and in Settings → Apps → ReelRoom → Battery choose **Unrestricted**. |
| The update won't install | Make sure **Allow from this source** is on for ReelRoom (Settings → Apps → Special app access → Install unknown apps). |

## For the developer

- Code: `android/` (Kotlin). The website runs inside the app; phone screen sharing is native WebRTC
  (`SharePeer.kt`) that joins the room as an extra participant "<name>'s phone".
- The page talks to the app through `window.ReelRoomAndroid` (`MainActivity.Bridge`, web side
  `src/lib/androidBridge.ts`). Since 1.1.0: `saveImage(dataUrl, fileName)`, `shareText(text, url)`,
  `checkForUpdate()`, `appVersionCode()`. Keep the old methods unchanged: the website must still work with 1.0.0.
- Updates: `Updater.kt` (dialog: on start, then at most every 6 hours on resume) and `UpdateWorker.kt`
  (WorkManager, every 12 hours with a network: one notification per new `versionCode`). Both read
  `version.json` from `reelroom-releases`.
- Invite links (`https://reelroom1.vercel.app/room/…`) open the app through a verified App Link. It needs the
  site's `/.well-known/assetlinks.json` with package `app.reelroom` and the release key's SHA-256 fingerprint.
- Build a release: `scripts/build-apk.sh <versionName> <versionCode> ""` → `dist/reelroom.apk`,
  `dist/reelroom.apk.sha256`, `dist/version.json`. Raise `versionCode` every release. The website address is
  not built in: the app reads it from `site.json` in `reelroom-releases` (see docs/RELEASE.md). For local testing
  pass a fallback address as the third argument and/or `SITE_CONFIG_URL=http://localhost:8788/site.json`.
- **Signing key:** `~/.reelroom/reelroom-release.jks` and `~/.reelroom/keystore.properties`. **Back them up**
  (e.g. a password manager or a private drive). Without them you can never ship an update: Android only
  installs updates signed with the same key. Never commit them.
- Local testing without Supabase: `npm run dev:realtime` (a small stand-in for Supabase Realtime), then run
  the site with `SUPABASE_URL=http://localhost:8787 SUPABASE_ANON_KEY=dev`.
