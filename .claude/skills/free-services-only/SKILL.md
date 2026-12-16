---
name: free-services-only
description: Cost rule for this repo — ReelRoom must run only on free services with no credit card. Use this skill before adding or changing any external service, API, SDK, hosting setting, environment variable, or dependency that talks to a third party, and whenever suggesting where to host, store data, relay media, send messages, or scale.
---

# Free services only

The owner has no budget. Every service ReelRoom depends on must be a **free plan that needs no credit
card** and **cannot bill** when a limit is reached (it should stop or pause instead).

## Current stack (all free)

| Need | Service | Notes |
| --- | --- | --- |
| Hosting + API route | Vercel Hobby | Pauses at limits, never bills |
| Signaling | Supabase Free (Realtime Broadcast + Presence) | Heartbeat table keeps it from pausing |
| Media | WebRTC peer-to-peer, public STUN (Google, Cloudflare) | No server in the media path |
| Backup relay | Metered Open Relay free plan (optional) | 20 GB/month; relayed peers use data-saver bitrates |

## Rules

- Do not add any service, SDK or API that needs a paid plan, a credit card, or a trial that turns paid.
  This rules out, for example, LiveKit Cloud paid tiers, Twilio, Agora, Daily, and Cloudflare TURN
  (it may require a card and bills past its free quota).
- Do not suggest upgrading Vercel, Supabase or Metered, or starting a "Pro trial".
- Prefer designs that keep usage tiny: peer-to-peer media, low bitrates, no media servers, no
  recording or storage of video.
- Anything optional (like the TURN relay) must fail gracefully: the app keeps working without it.
- If a feature truly can't be built for free, stop and tell the user instead of adding a paid service.
