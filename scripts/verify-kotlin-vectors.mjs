#!/usr/bin/env node
/**
 * Direction 2 of the cross-language check: opens what the Kotlin code produced with the REAL web crypto
 * (src/lib/crypto.ts). The JSON is written by the Android unit test SecureChannelTest.writeVectorsForTheWebVerifier:
 *   cd android && ./gradlew testDebugUnitTest && cd .. && node scripts/verify-kotlin-vectors.mjs [path]
 * Default path: android/app/build/kotlin-vectors.json. Exit code 0 = everything verified.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as C from "../src/lib/crypto.ts";
import { assertSecureTs } from "./secure-ts-guard.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const file = process.argv[2] ? resolve(process.argv[2]) : resolve(root, "android/app/build/kotlin-vectors.json");
let failures = 0;
const check = (cond, what) => {
  if (!cond) {
    failures++;
    console.error("FAIL", what);
  }
};
const hex = (u) => Buffer.from(u).toString("hex");

async function main() {
  assertSecureTs();
  const v = JSON.parse(readFileSync(file, "utf8"));
  const raw = {}, keys = {};
  for (const ep of [1, 2]) {
    raw[ep] = C.unb64u(v.keys[ep]);
    keys[ep] = await C.aesKey(raw[ep]);
  }
  for (const b of v.b64) {
    check(C.b64u(Buffer.from(b.hex, "hex")) === b.b64, `b64u encode ${b.hex}`);
    check(hex(C.unb64u(b.b64)) === b.hex, `b64u decode ${b.b64}`);
  }
  for (const t of v.tags) check((await C.tag(raw[t.ep], t.text)) === t.tag, `tag ep${t.ep} ${JSON.stringify(t.text)}`);

  // Signals: exactly what SecureRoom.onEnc does (AAD = roomId|from|to|ep, JSON payload).
  for (const m of v.messages) {
    const d = m.data;
    check(Number.isInteger(d.ep) && typeof d.iv === "string" && typeof d.ct === "string", "signal shape");
    check(Object.keys(d).sort().join() === "ct,ep,iv", `signal has only ep/iv/ct: ${Object.keys(d)}`);
    check(C.unb64u(d.iv).length === 12, "iv is 12 bytes");
    const pt = await C.open(keys[d.ep], d.iv, d.ct, `${v.roomId}|${m.from}|${m.to}|${d.ep}`);
    check(pt !== null, `open signal ep${d.ep} t=${m.msg.t}`);
    if (pt) check(JSON.stringify(JSON.parse(C.td.decode(pt))) === JSON.stringify(m.msg), `signal payload ${m.msg.t}`);
    check((await C.open(keys[d.ep], d.iv, d.ct, `${v.roomId}|${m.to}|${m.from}|${d.ep}`)) === null, "wrong-direction AAD must fail");
    check((await C.open(keys[d.ep === 1 ? 2 : 1], d.iv, d.ct, `${v.roomId}|${m.from}|${m.to}|${d.ep}`)) === null, "wrong key must fail");
  }

  // Presence: exactly what SecureRoom.classify does for a member.
  for (const p of v.presence) {
    const m = p.meta;
    check(typeof m.ep === "number" && typeof m.ap === "string" && typeof m.n === "string", "presence shape");
    check(!("name" in m), "presence must not carry a plaintext name");
    check(m.screenOnly === true && m.owner === p.owner, "plaintext screenOnly/owner present");
    check(!("ek" in m) || m.ek === "", "share peer has no ek");
    const ek = typeof m.ek === "string" ? m.ek : "";
    check(m.ap.length === 22, "ap is 22 chars");
    check(C.ctEq(await C.tag(raw[m.ep], `present|${p.key}|${ek}`), m.ap), `presence proof ep${m.ep}`);
    const [iv, ct] = m.n.split(".");
    const pt = await C.open(keys[m.ep], iv, ct, `${v.roomId}|n|${p.key}|${m.ep}`);
    check(pt !== null, `presence name opens ep${m.ep}`);
    if (pt) {
      const b = JSON.parse(C.td.decode(pt));
      check(b.name === p.name && b.screenOnly === true && b.owner === p.owner, `presence blob ${JSON.stringify(b)}`);
    }
    // A stranger holding the other epoch's key must not be able to make this verify.
    check(!C.ctEq(await C.tag(raw[m.ep === 1 ? 2 : 1], `present|${p.key}|${ek}`), m.ap), "proof is bound to the key");
  }

  const n = v.messages.length + v.presence.length + v.tags.length + v.b64.length;
  if (failures) {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
  }
  console.log(`OK: web code verified ${v.messages.length} Kotlin-sealed signals, ${v.presence.length} presence entries, ${v.tags.length} proofs, ${v.b64.length} base64url vectors (${n} items) from ${file}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
