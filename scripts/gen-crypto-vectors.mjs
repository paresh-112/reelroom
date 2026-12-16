#!/usr/bin/env node
/**
 * Writes android/app/src/test/resources/vectors.json: test vectors produced by the REAL web crypto code
 * (src/lib/crypto.ts, imported through Node's native TypeScript support), which the Android unit tests
 * decrypt / verify. Re-run it whenever the wire format changes:  node scripts/gen-crypto-vectors.mjs
 *
 * src/lib/secure.ts can't be imported in Node (extensionless imports, supabase, DOM), so the few small
 * expressions that build AAD strings and presence proofs are repeated below. assertSecureTs() (see
 * secure-ts-guard.mjs) fails if secure.ts stops containing them verbatim, so a protocol change can't go unnoticed.
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as C from "../src/lib/crypto.ts";
import { assertSecureTs } from "./secure-ts-guard.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(root, "android/app/src/test/resources/vectors.json");

const hex = (u) => Buffer.from(u).toString("hex");
const roomId = "reel-ab12-" + C.base32(C.rand(10)).slice(0, 16);

async function main() {
  assertSecureTs();
  const raw = { 1: C.rand(32), 2: C.rand(32) };
  const keys = { 1: await C.aesKey(raw[1]), 2: await C.aesKey(raw[2]) };
  const ID = (p) => `${p}-${C.b64u(C.rand(9))}`;
  const host = ID("host"), guest = ID("guest"), phone = ID("phone"), other = ID("other");

  // base64url edge cases (+ and / in the standard alphabet, all padding lengths)
  const b64 = [[], [0], [255], [251, 255], [255, 254, 253], [0, 1, 2, 3], [250, 251, 252, 253, 254], C.rand(32), C.rand(33), C.rand(34)].map((a) => {
    const u = Uint8Array.from(a);
    return { hex: hex(u), b64: C.b64u(u) };
  });
  b64.push({ hex: "fbff", b64: "-_8" });

  const tags = [];
  for (const text of ["", "present|a|", `present|${guest}|BPzk0hmXqsx`, "ünï|cödé|✓"]) {
    for (const ep of [1, 2]) tags.push({ ep, text, tag: await C.tag(raw[ep], text) });
  }

  const msgs = [
    { t: "sdp", sdp: { type: "offer", sdp: "v=0\r\no=- 46117 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=group:BUNDLE 0\r\n" } },
    { t: "ice", ice: { candidate: "candidate:1 1 udp 2113937151 192.168.0.5 54321 typ host", sdpMid: "0", sdpMLineIndex: 0 } },
    { t: "meta", meta: { v: 3, name: "Zoë 🎬", camOn: true, micOn: false, sharing: false } },
    { t: "reset" },
    { t: "chat", text: "not a signaling type" }, // sealed correctly but must be dropped by the native peer
  ];
  const messages = [];
  const seal = async (ep, from, to, msg, aadOverride) => {
    const aad = aadOverride ?? `${roomId}|${from}|${to}|${ep}`; // == secure.ts sendNow
    const s = await C.seal(keys[ep], C.te.encode(JSON.stringify(msg)), aad);
    return { ep, from, to, msg, data: { ep, iv: s.iv, ct: s.ct } };
  };
  for (const ep of [1, 2]) for (const m of msgs) messages.push(await seal(ep, guest, phone, m));
  messages.push(await seal(1, host, phone, msgs[0]));
  messages.push(await seal(2, host, phone, msgs[1]));
  // Must NOT open: sealed for someone else / another room / forged "ep" etc.
  const bad = [];
  const forTo = await seal(1, guest, other, msgs[0]);
  bad.push({ why: "sealed for a different recipient", from: guest, to: phone, data: forTo.data });
  const wrongRoom = await seal(1, guest, phone, msgs[0], `other-room-1234567890abcdef|${guest}|${phone}|1`);
  bad.push({ why: "other room id", from: guest, to: phone, data: wrongRoom.data });
  const e1 = await seal(1, guest, phone, msgs[0]);
  bad.push({ why: "claims epoch 2 but sealed with epoch 1 key", from: guest, to: phone, data: { ...e1.data, ep: 2 } });
  bad.push({ why: "claimed sender differs", from: other, to: phone, data: e1.data });
  const flip = (s) => (s[0] === "A" ? "B" : "A") + s.slice(1);
  bad.push({ why: "tampered ciphertext", from: guest, to: phone, data: { ...e1.data, ct: flip(e1.data.ct) } });
  bad.push({ why: "tampered iv", from: guest, to: phone, data: { ...e1.data, iv: flip(e1.data.iv) } });
  bad.push({ why: "epoch 3 (unknown)", from: guest, to: phone, data: { ...e1.data, ep: 3 } });
  bad.push({ why: "missing ct", from: guest, to: phone, data: { ep: 1, iv: e1.data.iv } });

  // Presence entries exactly as secure.ts memberFields() builds them.
  const member = async (ep, selfId, ek, blob) => {
    const n = await C.seal(keys[ep], C.te.encode(JSON.stringify(blob)), `${roomId}|n|${selfId}|${ep}`);
    return { ep, ap: await C.tag(raw[ep], `present|${selfId}|${ek}`), n: `${n.iv}.${n.ct}` };
  };
  const presence = [];
  presence.push({ key: host, ep: 1, name: "Host Ana", valid: true, meta: { host: true, name: "Host Ana", id: "PUBKEY", ks: "SIG", ...(await member(1, host, "", { name: "Host Ana" })) } });
  presence.push({ key: guest, ep: 1, name: "Ben", valid: true, meta: { ...(await member(1, guest, "EK-guest", { name: "Ben", id: "PUB", ks: "KS" })), ek: "EK-guest" } });
  presence.push({ key: guest, ep: 2, name: "Ben", valid: true, meta: { ...(await member(2, guest, "EK-guest", { name: "Ben", id: "PUB", ks: "KS" })), ek: "EK-guest" } });
  // A knocking stranger (signed presence, no key): never a participant.
  presence.push({ key: other, ep: 0, valid: false, why: "knock without proof", meta: { name: "Eve", id: "PUB", ek: "EK-eve", ks: "KS" } });
  const ok = await member(1, guest, "EK-guest", { name: "Ben" });
  presence.push({ key: guest, valid: false, why: "proof made for another ek", meta: { ...ok, ek: "EK-other" } });
  presence.push({ key: other, valid: false, why: "proof copied from another presence key", meta: { ...ok, ek: "EK-guest" } });
  presence.push({ key: guest, valid: false, why: "ep claims 2 but proof is epoch 1", meta: { ...ok, ek: "EK-guest", ep: 2 } });
  presence.push({ key: guest, valid: false, why: "ap from a different room key", meta: { ...ok, ek: "EK-guest", ap: await C.tag(C.rand(32), `present|${guest}|EK-guest`) } });
  presence.push({ key: guest, valid: false, why: "n missing", meta: { ep: 1, ap: ok.ap, ek: "EK-guest" } });
  presence.push({ key: guest, valid: false, why: "n sealed with the wrong AAD", meta: { ...ok, ek: "EK-guest", n: (await member(1, other, "EK-guest", { name: "x" })).n } });

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(
    out,
    JSON.stringify({ generatedBy: "scripts/gen-crypto-vectors.mjs", roomId, keys: { 1: C.b64u(raw[1]), 2: C.b64u(raw[2]) }, ids: { host, guest, phone, other }, b64, tags, messages, bad, presence }, null, 2) + "\n",
  );
  console.log(`wrote ${out}: ${messages.length} messages, ${bad.length} negative, ${presence.length} presence, ${tags.length} tags, ${b64.length} b64`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
