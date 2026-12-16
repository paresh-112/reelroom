# Strikes and animations

Everything here is drawn in the browser with CSS 3D transforms, the Web Animations API and `requestAnimationFrame`.
No images, fonts, 3D files or npm packages: the art is inline SVG plus system emoji. Effects ride on the existing
encrypted data channel, so nothing is stored or sent to a server.

![Punch, mid-flight](animations/punch-1-midflight.jpg) ![Punch, impact](animations/punch-2-impact.jpg)

## What there is

| Group | Kinds | Where |
| --- | --- | --- |
| Throwables | `punch` (Mukka), `heart`, `kiss`, `hug`, `rose`, `splat`, `slap`, `bonk`, `balloon`, `blow` | 💗 button tray, tap a face, drag onto a face |
| Reactions | `r_laugh` `r_love` `r_wow` `r_fire` `r_clap` | More menu, reaction row |
| Face stickers | `s_crown` `s_eyes` `s_blush` (about 3 s, CSS only) | More → Animations |
| Shared animations | `rain_hearts` `rain_petals` `rain_confetti` `rain_fireworks`, `wish` (+ `wished`), `ripple` (Missing you), `plane` (love note, 60 letters) | More → Animations |
| Touch together | `touch` / `untouch`: both press and hold 💗, hearts merge and beat together | hold the 💗 button |

A throw flies from the thrower's face (or the tray) to the target's face and lands on it wherever that face is right now: a grid tile,
a floating bubble (dragged, maximised or minimised to a dot). Faces are found through `data-face="<peerId>"` (`data-face-self` on your own);
the target rectangle is read on every animation frame, so a bubble dragged mid-flight is still hit.

Targeting: with two people the tray throws at the partner. With three or more, tap a face (movie mode: the 💥 button on a bubble) to open
a small tray over it, pick a name chip in the 💗 tray, or drag an emoji from the tray onto any face. "Try it on myself" previews on your own face (nothing is sent).

## Comfort and consent

- **Playful hits** (Effects settings): when off, incoming punch, slap, bonk, splat and balloon arrive as a gentle heart. Default: on in Couple rooms, off in Friends rooms.
- **Mute effects from X**, **Effects sound** and **Calm effects** (simple fades; follows the system reduce-motion setting until changed) are all in More → Effect settings. They are stored on this device only.
- Data saver halves the particles and drops the motion trails. Nothing runs while the page is hidden (a toast and a vibration are used instead), and in Listen mode effects arrive as a toast ("🤗 Ana sent you a hug").

## Messages

`call.sendApp("strike", { kind, id, to, text? })` over the existing data channel.

- `kind` must be in the allowlist (`KINDS` in `src/lib/strikes.ts`), `id` is 4-12 characters `[a-z0-9]` (it also seeds the random look, so every screen draws the same), `to` is a person id or `""`, `text` is only for `plane` (60 letters).
- Sending is limited to one per 500 ms and 6 per 5 s. Receiving is limited per friend (one per 250 ms, 8 per 5 s) and floods are dropped. A payload over 260 characters is dropped. Only people currently in the room are accepted (the data channel exists only after the host admitted them).
- At most 4 effects run at once and about 40 particles; extras are dropped.
- Old app versions send `{type: "fx", e: "💗"}`; that is still understood and shown as the matching strike.

## Files

```
src/lib/strikes.ts          kinds, message check, rate limits, settings, hearts-today counter, tiny WebAudio sounds
src/lib/strikeKit.ts        toolbox: fly (3D arc + motion trail), burst, ring, shake, orbit, follow, original SVG art
src/lib/strikeEffects.ts    the registry (EFFECTS) and the engine (play)
src/components/Strikes.tsx  hook (send, receive, touch together), overlay layer, tray, panels
src/app/globals.css         `.strike-layer`, `.sx-*` classes (end of file)
```

One fixed overlay (`.strike-layer`, `pointer-events: none`, above video, faces, controls and panels, below toasts and dialogs) holds every node.
Only `transform` and `opacity` are animated, the shared video never changes size, and every node is removed when its effect ends.

## Add a new throwable

1. `src/lib/strikes.ts`: add the name to `THROWS` (it appears in the tray in that order). If it can be unkind, add it to `ROUGH`; if it counts as love, to `LOVING`. For a sound, add a recipe to `SFX`.
2. `src/lib/strikeEffects.ts`: add a `Def` and put it in `EFFECTS` (TypeScript will not compile until every kind has an entry):

```ts
const pie: Def = {
  label: "Pie", icon: "🥧",          // tray button
  vibe: [60, 30, 90],                 // Android vibration when it hits me
  calm: "🥧",                         // what the reduced-motion version shows
  async run(c) {                      // c = Ctx (see strikeKit.ts)
    const U = unit(c.rect());         // size of the target face
    const f = await fly(c, "🥧", { ms: 450, size: U * 0.4, spin: [0, 0, 540] });  // resolves on landing: f.at is the point
    hit(c, f.at, "squish");           // emits the impact event and plays a sound
    shake(c, 8, 420);
    burst(c, "🍒", 8, f.at);
    rm(c, f.box);
    await wait(1500);                 // the engine removes every node when run() returns
  },
};
// EFFECTS = { ..., pie }
```

Helpers: `fly` (3D arc with `perspective`, `rotateX/Y`, `translateZ`, scale growth and trailing copies), `spot` + `follow` (a decal pinned to the face), `burst`, `ring`, `glow`, `orbit`, `pow`, `shake`, `squash`.
Use `c.rnd()` instead of `Math.random()` so every screen shows the same variant.

For testing, each effect dispatches `window` events named `strike` (`detail.phase` is `start`, `impact` or `end`, with the target rectangle and impact point).
