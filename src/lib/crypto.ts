"use client";

/**
 * WebCrypto helpers for room security (no dependencies). Identity keys are ECDSA P-256, session keys AES-256-GCM,
 * key wrapping is ECDH P-256 + HKDF-SHA256. Everything is base64url text so it fits in presence/broadcast JSON.
 */

export const te = new TextEncoder();
export const td = new TextDecoder();
type Bytes = Uint8Array<ArrayBuffer>;

export const hasCrypto = () => typeof crypto !== "undefined" && !!crypto.subtle && typeof crypto.getRandomValues === "function";
export const rand = (n: number): Bytes => crypto.getRandomValues(new Uint8Array(n));

export function b64u(u: Uint8Array): string {
  let s = "";
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function unb64u(s: string): Bytes {
  const t = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(t);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
const B32 = "abcdefghijklmnopqrstuvwxyz234567";
export function base32(u: Uint8Array): string {
  let bits = 0;
  let val = 0;
  let out = "";
  for (const b of u) {
    val = (val << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(val >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
export function ctEq(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// ---------------------------------------------------------------- room ids

const ROOM_RE = /^([a-z0-9-]{1,30})-([a-z2-7]{16})$/;
export const parseRoomId = (id: string) => {
  const m = ROOM_RE.exec(id);
  return m && id.length <= 48 ? { slug: m[1], fp: m[2] } : null;
};
export async function fpOf(raw: Uint8Array): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", raw as Bytes));
  return base32(h).slice(0, 16);
}
export const makeRoomId = (slug: string, fp: string) => `${slug}-${fp}`;

// ---------------------------------------------------------------- identities

/** `?as=<name>` lets several tabs of ONE browser act as different devices (testing). Only changes storage key names. */
export function ns(): string {
  try {
    const a = new URLSearchParams(location.search).get("as");
    return a && /^[a-z0-9_-]{1,16}$/i.test(a) ? a.toLowerCase() : "";
  } catch {
    return "";
  }
}
export const lsk = (k: string) => `reelroom:${k}${ns() ? `:${ns()}` : ""}`;
export const lsGet = (k: string) => {
  try {
    return localStorage.getItem(lsk(k));
  } catch {
    return null;
  }
};
export const lsSet = (k: string, v: string) => {
  try {
    localStorage.setItem(lsk(k), v);
  } catch {}
};
export const lsDel = (k: string) => {
  try {
    localStorage.removeItem(lsk(k));
  } catch {}
};

export type Identity = { priv: CryptoKey; pub: string; fp: string };
const ECDSA = { name: "ECDSA", namedCurve: "P-256" } as const;

async function fromJwk(j: JsonWebKey): Promise<Identity> {
  const priv = await crypto.subtle.importKey("jwk", { ...j, key_ops: ["sign"], ext: true }, ECDSA, false, ["sign"]);
  const raw = new Uint8Array(65);
  raw[0] = 4;
  raw.set(unb64u(j.x!), 1);
  raw.set(unb64u(j.y!), 33);
  return { priv, pub: b64u(raw), fp: await fpOf(raw) };
}

/** The persistent device identity. `hostkey` makes you the host of rooms whose id carries its fingerprint. */
export async function loadIdentity(kind: "hostkey" | "guestkey", create: boolean): Promise<Identity | null> {
  try {
    const j = JSON.parse(lsGet(kind) || "null") as JsonWebKey | null;
    if (j?.d && j.x && j.y) return await fromJwk(j);
  } catch {}
  if (!create) return null;
  const pair = await crypto.subtle.generateKey(ECDSA, true, ["sign", "verify"]);
  const j = await crypto.subtle.exportKey("jwk", pair.privateKey);
  lsSet(kind, JSON.stringify(j));
  return fromJwk(j);
}

export async function sign(priv: CryptoKey, text: string): Promise<string> {
  return b64u(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, priv, te.encode(text))));
}

const pubCache = new Map<string, CryptoKey>();
export async function verify(pub: string, sig: string, text: string): Promise<boolean> {
  try {
    let k = pubCache.get(pub);
    if (!k) {
      const raw = unb64u(pub);
      if (raw.length !== 65 || raw[0] !== 4) return false;
      k = await crypto.subtle.importKey("raw", raw, ECDSA, false, ["verify"]);
      if (pubCache.size > 200) pubCache.clear();
      pubCache.set(pub, k);
    }
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, k, unb64u(sig), te.encode(text));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- symmetric

export const aesKey = (raw: Uint8Array) => crypto.subtle.importKey("raw", raw as Bytes, "AES-GCM", false, ["encrypt", "decrypt"]);

export async function seal(key: CryptoKey, plain: Uint8Array, aad: string) {
  const iv = rand(12);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: te.encode(aad) }, key, plain as Bytes);
  return { iv: b64u(iv), ct: b64u(new Uint8Array(ct)) };
}
export async function open(key: CryptoKey, iv: string, ct: string, aad: string): Promise<Bytes | null> {
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(iv), additionalData: te.encode(aad) }, key, unb64u(ct));
    return new Uint8Array(pt);
  } catch {
    return null;
  }
}

/** First 22 chars of HMAC-SHA256(roomKey, text): proves "I hold the room key" without revealing it. */
export async function tag(raw: Uint8Array, text: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", raw as Bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(new Uint8Array(await crypto.subtle.sign("HMAC", k, te.encode(text)))).slice(0, 22);
}

// ---------------------------------------------------------------- key wrapping (ECDH + HKDF)

export async function ecdhPair() {
  const p = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  return { priv: p.privateKey, pub: b64u(new Uint8Array(await crypto.subtle.exportKey("raw", p.publicKey))) };
}

export async function wrapKey(priv: CryptoKey, peerPub: string, info: string): Promise<CryptoKey> {
  const pk = await crypto.subtle.importKey("raw", unb64u(peerPub), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: pk }, priv, 256);
  const hk = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: te.encode(info) },
    hk,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
