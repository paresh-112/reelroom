import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The wire-format expressions from src/lib/secure.ts that the Android code and the test vectors mirror. */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const SECURE_TS_EXPRESSIONS = [
  'C.tag(cur.raw, `present|${this.selfId}|${ek}`)', // presence proof `ap`
  '`${this.roomId}|n|${this.selfId}|${cur.ep}`', // AAD of the encrypted name `n`
  '`${this.roomId}|${this.selfId}|${to}|${r.ep}`', // AAD of a signal
  "`${n.iv}.${n.ct}`", // wire format of `n`
  "this.sig.send(to, { ep: r.ep, iv, ct })", // signal payload inside the broadcast `data`
  'const PLAIN = new Set(["sdp", "ice", "meta", "reset"])',
];
export function assertSecureTs() {
  const src = readFileSync(resolve(root, "src/lib/secure.ts"), "utf8");
  const missing = SECURE_TS_EXPRESSIONS.filter((e) => !src.includes(e));
  if (missing.length) {
    console.error("src/lib/secure.ts changed: these wire-format expressions are gone, update the scripts and the Kotlin code:\n  " + missing.join("\n  "));
    process.exit(2);
  }
}
