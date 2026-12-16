# Android share peer in secured rooms

The Android app's native share peer ("<name>'s phone") speaks the secured-room protocol of `src/lib/secure.ts`.
This page lists what the **web side** must do (snippets, not applied yet) and the wire format the app implements.

## Wire format (Kotlin: `RoomCrypto.kt`, `SecureChannel.kt`; web: `crypto.ts`, `secure.ts`)

- base64url without padding. AES-256-GCM, 12-byte random iv, ciphertext = bytes || 16-byte tag.
- Signal: broadcast payload `{from, to, data}` with `data = {ep, iv, ct}`; plaintext is the JSON message
  (`sdp`, `ice`, `meta`, `reset`); AAD = `${roomId}|${from}|${to}|${ep}`. Anything that fails to open is dropped.
- Presence of the phone: `{screenOnly: true, owner: <owner presence key>, ep, ap, n}`, no plaintext `name`.
  - `ap` = first 22 chars of base64url(HMAC-SHA256(K, `present|${presenceKey}|`)) (the phone has no `ek`, so it is empty).
  - `n` = `${iv}.${ct}` of `{"name":"Ana's phone","screenOnly":true,"owner":"<owner key>"}`, AAD = `${roomId}|n|${presenceKey}|${ep}`.
- The phone connects only to presence entries whose `ap` verifies and whose `n` opens with a key it holds
  (current epoch, or the previous one for 30 s and only for members it already saw). Others are strangers.
  It skips other `screenOnly` members and its own owner. `screenOnly`/`owner` are believed only from the decrypted blob.
- Signals sealed for an epoch it doesn't have yet are kept 8 s and replayed after `updateKey`.
- If members it already trusted are in the room but none verifies any more for 20 s (it missed a rekey), the share
  stops and the page gets `{type:"error", message:"Phone sharing stopped: the room's security key changed..."}`.

Cross-language tests: `node scripts/gen-crypto-vectors.mjs` (web code writes vectors),
`cd android && ./gradlew testDebugUnitTest` (Kotlin opens them and writes `android/app/build/kotlin-vectors.json`),
`node scripts/verify-kotlin-vectors.mjs` (web code opens what Kotlin sealed). Both scripts fail if
`src/lib/secure.ts` no longer contains the wire-format expressions they mirror (`scripts/secure-ts-guard.mjs`).

## What the page sends

`startShare(json)`:

```json
{
  "roomId": "reel-ab12-abcdefghijklmnop",
  "name": "Ana",
  "ownerId": "<this page's presence key (selfId)>",
  "withVideo": true,
  "supabaseUrl": "https://xyz.supabase.co",
  "anonKey": "<anon key>",
  "iceServers": [{ "urls": "stun:stun.l.google.com:19302" }],
  "roomKey": "<base64url, 32 bytes: current room key K>",
  "epoch": 1
}
```

`updateKey(json)` after every rekey (epoch goes up), only while sharing:

```json
{ "epoch": 2, "key": "<base64url, 32 bytes>", "rm": ["<presence key of everyone removed so far>"] }
```

`rm` is optional but should be sent: those keys are cut off immediately instead of after the 30 s grace.
Old or equal epochs and malformed keys are ignored. Without `roomKey`/`epoch` in `startShare` the app answers with an `error` event.

## Web changes (not applied)

### `src/lib/androidBridge.ts`

```ts
type Bridge = { /* ...existing... */ updateKey?(json: string): void };

export type NativeShareConfig = { /* ...existing... */ roomKey: string; epoch: number };

export const android = {
  // ...existing...
  /** Old app versions don't have it: they can't join secured rooms. */
  canSecureShare: () => typeof bridge()?.updateKey === "function",
  updateKey(k: { epoch: number; key: string; rm?: string[] }) {
    bridge()?.updateKey?.(JSON.stringify(k));
  },
};
```

### `src/lib/secure.ts` (SecureRoom)

```ts
/** For the Android share peer. null until we hold a key. */
roomKey(): { epoch: number; key: string; rm: string[] } | null {
  return this.cur ? { epoch: this.cur.ep, key: C.b64u(this.cur.raw), rm: [...this.dropped] } : null;
}
```

Share peers show up as members (their presence is valid). Today `classify()` and `process()` drop `screenOnly`/`owner`,
so the page would treat the phone as a person. Read them from the decrypted blob (authenticated), not from plaintext:

```ts
// Member: add  screenOnly: boolean; owner: string
out.member = { name: clean(b.name), ek, host: !!out.host, id: s(b.id) || undefined, ks: s(b.ks) || undefined,
               screenOnly: b.screenOnly === true, owner: s(b.owner) };
// peers:
[...members].map(([id, m]) => ({ id, name: m.name, host: m.host, screenOnly: m.screenOnly, owner: m.owner || undefined }))
```

A phone is not a person for the limit: count `[...this.members.values()].filter((m) => !m.screenOnly).length` instead of
`this.members.size` in `hostDecide()` and `admit()`. (`kick()` of a phone works as is: it is rekeyed out and stops within
20 s; the owner's page should also call `android.stopShare()` when it removes its own phone.)

### `src/lib/call.ts`

```ts
// delete: const NATIVE_SHARE_SECURED = true;
private nativeEpoch = 0;
private nativeOn = false; // from startShare until stopped/error/replaced/cancelled

startNativeShare(withVideo: boolean) {
  const k = this.room?.roomKey();
  if (!android.canSecureShare()) return this.emit({ error: "Update the ReelRoom app to share your phone in this room" });
  if (!k) return this.emit({ error: "Join the room first" });
  // ...supabase checks as before...
  this.nativeEpoch = k.epoch;
  this.nativeOn = true;
  android.startShare({ roomId: this.roomId, name: this.name, ownerId: this.selfId, withVideo, supabaseUrl, anonKey,
                       iceServers: this.iceServers, roomKey: k.key, epoch: k.epoch });
}

/** Call from onSecure() (every SecureView change) and from the "started" Android event. */
private syncNativeKey() {
  const k = this.room?.roomKey();
  if (!this.nativeOn || !k || k.epoch <= this.nativeEpoch) return;
  this.nativeEpoch = k.epoch;
  android.updateKey({ epoch: k.epoch, key: k.key, rm: k.rm });
}
```

- `onSecure(s)`: call `this.syncNativeKey()` first (the epoch is in `SecureView.epoch`).
- `onAndroidEvent`: on `"started"` call `syncNativeKey()` too (a rekey can happen while the Android permission
  dialogs are open, the config then carried the old epoch); on `"stopped" | "error" | "replaced" | "cancelled"` set `nativeOn = false`.
- Removal and room end: `leave()` already runs for `denied | kicked | ended` and stops the native share. Make it unconditional:
  `if (this.offAndroid) { android.stopShare(); android.setInRoom(false); ... }` (today it only stops when `view.nativeSharing`,
  which is still false while the permission dialogs are open).
- `onPeers`: keep `all.filter((p) => !(p.screenOnly && p.owner === this.selfId))`; with the change above `screenOnly` and `owner` are set again.

### README

Replace the bullet "The Android app can't join secured rooms yet" with: the Android app joins secured rooms (its share peer holds
the room key, sends only encrypted signals and is rekeyed on removal); needs an app build that has `updateKey` (the feature check is `android.canSecureShare()`).
