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
- Installable as a phone app (Add to Home Screen / Install app)
- Automatic reconnect when the network changes (Wi-Fi ↔ mobile data)

## Important limit: who can share the screen

Phone browsers (Chrome on Android, Safari on iPhone) **cannot share their screen from a website**.
So the person sharing reels uses a **laptop or desktop in Chrome or Edge**:

1. Open instagram.com/reels (or YouTube Shorts) in a Chrome tab.
2. In ReelRoom, tap **Share screen** → choose the **Chrome tab** → turn on **Share tab audio**.

Friends on phones can join, keep cameras on, talk, and set all volumes. Sharing straight from a phone
needs a native Android app (planned next step).

Use headphones while watching so your mic doesn't pick up the reels.

## How it works

| Part | Service | Why |
| --- | --- | --- |
| Website + API | Vercel | Hosts the app and the `/api/ice` route |
| Signaling (who's in the room, connection setup) | Supabase Realtime (free) | Tiny messages only; no video goes through it |
| Video and audio | WebRTC peer-to-peer | Free, lowest delay, no minute limits |
| Backup relay | Cloudflare Realtime TURN (free 1,000 GB/month) | Used only when a network blocks direct connections |

Without Supabase keys the app runs in **test mode**: it only connects tabs inside the same browser.

## Setup

### 1. Supabase (required)

1. Create a free project at <https://supabase.com>.
2. Project Settings → API: copy the **Project URL** and the **anon public** key.
3. Realtime needs no extra setup for this app (it uses public Broadcast and Presence channels).

Free Supabase projects pause after a week without use; daily use keeps it awake.

### 2. Cloudflare TURN (recommended, so calls don't fail on strict mobile networks)

1. In the Cloudflare dashboard go to **Realtime → TURN Server** and create a TURN key.
2. Copy the **Turn Token ID** and the **API Token**.

### 3. Run locally

```bash
cp .env.example .env.local   # then fill in the values
npm install
npm run dev
```

Open <http://localhost:3000>.

### 4. Deploy on Vercel

1. Import this GitHub repo at <https://vercel.com/new>.
2. Add the environment variables from `.env.example`:
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `CF_TURN_KEY_ID`
   - `CF_TURN_API_TOKEN`
3. Deploy. Share the room link (for example `https://your-app.vercel.app/room/our-gang`) with your friends.

On phones, open the link and use **Add to Home Screen** (iPhone) or **Install app** (Android).

## Privacy note

Anyone who knows the room code can join. Use a code that's hard to guess.

## Project layout

```
src/app/page.tsx            Home: start or join a room
src/app/room/[id]/page.tsx  Room page
src/app/api/ice/route.ts    STUN + short-lived Cloudflare TURN credentials
src/components/Room.tsx     Lobby, call screen, sound panel
src/lib/call.ts             WebRTC mesh, tracks, audio mixer, reconnects
src/lib/signaling.ts        Supabase Realtime signaling (+ same-browser test mode)
src/lib/media.ts            Capture settings and bitrates
```
