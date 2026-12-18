# ReelRoom

Watch reels together with friends: everyone's camera stays on while one person shares their screen,
and each person controls the sound mix (reels volume, each friend's voice, their own mic boost).

## Features

- Screen share **with sound** and camera on at the same time
- Sound panel per person:
  - **Reels / shared sound** volume (0–200%)
  - **Each friend's voice** volume (0–300%), only for you
  - **My mic boost** (100–300%) with a limiter, so you're louder for everyone without crackling
  - **Lower reels while someone talks** (auto-ducking)
- **Data saver** mode (lower camera and screen quality)
- Battery and data friendly by design:
  - Peer-to-peer: video goes straight between the 3 of you, no media server in between
  - Low camera bitrate (300 kbps, 120 kbps in data saver), camera fully stops when turned off
  - When a friend switches away from the app, you stop sending them video (sound continues)
- **Private rooms**: only people with the link can knock, and the host decides who comes in (see Security)
- **Couple theme** and extras, all peer-to-peer and never stored: hearts and kisses, "thinking of you" nudge, question
  cards, goodnight timer, chat and reactions, two clocks, memory photo (saved only on your device), and drawing together
  (doodle on the movie, or a shared doodle board)
- Installable as a phone app (Add to Home Screen / Install app)
- Automatic reconnect when the network changes (Wi-Fi ↔ mobile data)

## Strikes and animations

Playful, private, peer-to-peer: send a 3D-style **Mukka (punch)**, heart, kiss, hug, rose, splat, slap, bonk, water balloon or blown kiss and it
flies to your partner's face and lands on it, wherever that face is (grid tile, floating bubble in movie mode, even after dragging, maximising or minimising it).
Tap the 💗 button for the tray, tap a face to throw at it, or drag an emoji onto a face. Press and hold 💗 together to **touch hearts**.
More → **Animations** has a rain of hearts, rose petals, confetti, fireworks, a shooting star to wish on, a "missing you" ripple, paper-plane love notes (60 letters) and face stickers.
Comfort first: **Playful hits** can be turned off (they arrive as a gentle heart), effects can be muted per person, and there are an effects-sound switch and a calm (reduced motion) mode.
How it works and how to add a new throwable: [docs/ANIMATIONS.md](docs/ANIMATIONS.md).

## Important limit: who can share the screen

Phone browsers (Chrome on Android, Safari on iPhone) **cannot share their screen from a website**.
So the person sharing reels uses a **laptop or desktop in Chrome or Edge**:

1. Open instagram.com/reels (or YouTube Shorts) in a Chrome tab.
2. In ReelRoom, tap **Share screen** → choose the **Chrome tab** → turn on **Share tab audio**.

Friends on phones can join, keep cameras on, talk, and set all volumes. Sharing straight from a phone
needs a native Android app (planned next step).

Use headphones while watching so your mic doesn't pick up the reels.

## How it works

| Part | Service | Cost |
| --- | --- | --- |
| Website + API | Vercel **Hobby** plan | Free, no card. Never bills; at its limits it pauses instead |
| Signaling (who's in the room, connection setup) | Supabase **Free** plan | Free, no card. Tiny messages only; no video goes through it |
| Video and audio | WebRTC peer-to-peer + free public STUN | Free, no limits: video goes straight between your phones |
| Backup relay (optional) | Metered Open Relay **free** plan (20 GB/month) | Free. Only used when a network blocks direct connections |
| Code | GitHub | Free |

## Free-only rules

This project must only use free services. **No paid plans, no credit card.**

- If any signup asks for a credit card, stop and skip that service.
- Don't upgrade Vercel, Supabase or Metered to a paid plan, and don't start "Pro trials".
- The backup relay is optional. Without it, calls still work on most Wi-Fi and mobile networks;
  only some strict networks fail to connect.
- When a call goes through the relay, the app automatically switches that connection to data-saver
  quality so the free 20 GB lasts longer. If the quota runs out, the relay just stops working until
  next month; nothing is billed.
- Usage for 3 friends is tiny for Vercel and Supabase: one small API call per join, and a few
  hundred signaling messages per call.

Without Supabase keys the app runs in **test mode**: it only connects tabs inside the same browser.
For testing, add `?as=<name>` to a room link to give a tab its own identity (host key and guest key are stored per name), and
`?fake=1` for fake camera, mic and screen.

## Setup

### 1. Supabase (required)

1. Create a free project at <https://supabase.com>.
2. Project Settings → API: copy the **Project URL** and the **anon public** key.
3. Realtime needs no extra setup for this app (it uses public Broadcast and Presence channels).

### 2. Keep Supabase awake (recommended)

Free Supabase projects pause after a week without database activity. The app writes one tiny row
each time someone joins, which keeps it awake. In Supabase → **SQL Editor**, run once:

```sql
create table if not exists public.reelroom_heartbeat (
  room text primary key,
  seen_at timestamptz not null default now()
);
alter table public.reelroom_heartbeat enable row level security;
-- Only one row ("ping") may ever exist: the table never holds a room link.
create policy "heartbeat read" on public.reelroom_heartbeat for select to anon using (room = 'ping');
create policy "heartbeat insert" on public.reelroom_heartbeat for insert to anon with check (room = 'ping');
create policy "heartbeat update" on public.reelroom_heartbeat for update to anon using (room = 'ping') with check (room = 'ping');
```

If the project ever pauses anyway, open the Supabase dashboard and click **Restore** (free).

### 3. Backup relay (optional, free)

1. Sign up for the free plan at <https://www.metered.ca/tools/openrelay/>. Skip this step if it asks
   for a credit card.
2. Copy your app domain (like `yourapp.metered.live`) and your **API key**.

### 4. Run locally

```bash
cp .env.example .env.local   # then fill in the values
npm install
npm run dev
```

Open <http://localhost:3000>.

### 5. Deploy on Vercel

1. Import this GitHub repo at <https://vercel.com/new> on the free **Hobby** plan.
   Set **Production Branch** to `prod` (Project Settings → Git).
2. In **Settings → Environment Variables**, add these names exactly as written (tick Production and Preview;
   Sensitive is fine):

   | Name | Value |
   | --- | --- |
   | `SUPABASE_URL` | Supabase Project URL, like `https://abcd1234.supabase.co` |
   | `SUPABASE_ANON_KEY` | Supabase anon / publishable key (`sb_publishable_...`), never the secret key |
   | `METERED_DOMAIN` | Optional, like `yourapp.metered.live` |
   | `METERED_API_KEY` | Optional |

   The browser gets the Supabase values from `/api/config` when a room opens, so they don't need a
   `NEXT_PUBLIC_` prefix. The old `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` names still work.
   After adding or changing them, redeploy so the site's security headers pick up the Supabase address.
3. Deploy. Share the room link (for example `https://your-app.vercel.app/room/our-gang`) with your friends.

On phones, open the link and use **Add to Home Screen** (iPhone) or **Install app** (Android).

## Releasing

How the private source, the free Vercel site and the public APK downloads fit together, and the step-by-step
release checklist: [docs/RELEASE.md](docs/RELEASE.md).

## Android app

Phones can't share their screen from a website, so there's a free Android app (APK, no Play Store) that can
share the phone screen with sound and keeps Listen mode playing with the screen off.
Friends download it from the site's **/download** page. Full guide: [docs/ANDROID.md](docs/ANDROID.md).

**On/off switch:** `ANDROID_APP_ON` in `src/lib/features.ts` (now `true`). On, the home page links to /download and on
Android phones the dimmed Share button points to the app. Set it to `false` to hide both again.

**How updates reach people**
- Website: open pages ask `/api/version` every 10 minutes and when you come back to the tab. After a new release they
  show "A new version is ready · Refresh" (during a call: "Refresh after this call"). The app shows the website, so this
  covers the app too.
- Android app (APK): bump the version, `scripts/build-apk.sh <name> <code> "" "" "notes"`, then
  `scripts/publish-downloads.sh`. That updates `version.json` in the releases repo; apps then notify ("ReelRoom x is
  ready"), and the website inside the app offers **Update**. Android always asks the user to tap **Install**.
- The app reads the website address from `site.json` in the releases repo (`{"siteUrl": "https://…"}`): keep it there.

## Security

There is no server we control (Supabase Realtime is open to anyone who knows a channel name), so the clients enforce
the rules with cryptography (WebCrypto, no extra dependencies).

- **The link is the first factor.** A room id looks like `reel-ab12-<16 chars>`. The 16 characters are the fingerprint of the
  host's public key (ECDSA P-256, kept in this browser's localStorage). Opening the link on the device that owns that key makes
  you the host automatically, so the host returns daily with the same link. Everyone else is a guest.
- **Nobody can pretend to be the host**: guests only accept a host whose key hashes to the fingerprint in the room id and who
  signed their presence.
- **The host admits people.** A guest "knocks" (signed presence). Until admitted they get no camera/mic start, no names, no
  tiles and no peer connection. On Admit, the host sends the room key (AES-256-GCM), wrapped for that guest with ECDH + HKDF and
  signed by the host. Everything after that (offers, ICE, meta) is encrypted and authenticated with the room key; anything that
  fails to decrypt is dropped. Admit, decline, remove and "room ended" messages are host-signed; everyone else's are ignored.
- **Remember this person** stores the guest's device key in the host's browser so they are let in without a prompt next time
  (the host can revoke it). **Remove** (host only) bans that device, rotates the room key (new epoch) and re-wraps it for the
  remaining people, so the removed person can't read anything sent afterwards. **Lock room**, **End room for everyone** and a
  maximum of 4 people (2 in couple rooms) are host-only too.
- Names of admitted people are encrypted inside presence. The theme (`?t=couple`) is the only thing in the link besides the room id; keys never are.

Honest limits:

- The host's browser is trusted: anyone with access to it (or its localStorage) can act as the host.
- Anyone admitted holds the room key and can share it; removing them rotates the key but can't take back what they already saw.
- The link is a secret: someone who gets it can knock (and appear in the host's list with the name they type), but can't get in unless the host lets them.
- Not hidden: the host's display name (shown to knocking guests), guests' names while they knock, who is online and when, and the
  room id itself. After admission, signaling content is encrypted. Media is end-to-end between browsers (WebRTC DTLS-SRTP); STUN/TURN
  servers see IP addresses as usual.
- The Android app joins secured rooms: its phone-share participant holds the room key, sends only encrypted signals and is re-keyed when the host removes someone. It needs an app build that has `updateKey` (older builds show "Update the ReelRoom app").
- Secure rooms need https (or localhost); on plain http the app shows a clear message instead of starting.

## Project layout

```
src/app/page.tsx            Home: start or join a room
src/app/room/[id]/page.tsx  Room page
src/app/api/ice/route.ts    Free STUN + optional free Metered TURN credentials
src/components/Room.tsx     Lobby, call screen, sound panel
src/lib/call.ts             WebRTC mesh, tracks, audio mixer, reconnects
src/lib/signaling.ts        Supabase Realtime signaling (+ same-browser test mode)
src/lib/crypto.ts           WebCrypto helpers: identities, signatures, AES-GCM, key wrapping
src/lib/secure.ts           Room security: knock, admit, rekey, remove, encrypted signaling
src/lib/draw.ts             Drawing store (movie doodles + doodle board)
src/lib/cards.ts            Question decks
src/components/Extras.tsx   Floating hearts, nudge, cards, goodnight, chat, memory photo, host panels
src/components/Strikes.tsx  Strikes tray, overlay layer, send/receive, touch together (see docs/ANIMATIONS.md)
src/lib/strikes*.ts         Strike kinds + limits (strikes), drawing toolbox (strikeKit), effect registry (strikeEffects)
src/components/Draw.tsx     Drawing canvas and tools
src/lib/media.ts            Capture settings and bitrates
```
