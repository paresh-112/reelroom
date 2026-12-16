#!/usr/bin/env node
/**
 * Local stand-in for Supabase Realtime, for testing only (phones/emulators and browsers on this Mac).
 * Implements just what ReelRoom uses: channel join/leave, heartbeat, broadcast (self: false) and presence.
 * Speaks both protocol versions: vsn 1.0.0 (JSON objects, used by the Android app) and vsn 2.0.0
 * (JSON arrays + binary broadcast frames, used by supabase-js).
 *
 * Usage: node scripts/dev-realtime.mjs [port]   then set NEXT_PUBLIC_SUPABASE_URL=http://localhost:<port>
 */
import { WebSocketServer } from "ws";
import { randomUUID } from "node:crypto";

const PORT = Number(process.argv[2] || process.env.PORT || 8787);
const wss = new WebSocketServer({ port: PORT, path: "/realtime/v1/websocket" });

/** topic -> Map<conn, { key, joinRef, metas: [] }> */
const topics = new Map();

function encode(conn, msg) {
  if (conn.vsn === "2.0.0") return JSON.stringify([msg.join_ref ?? null, msg.ref ?? null, msg.topic, msg.event, msg.payload]);
  return JSON.stringify(msg);
}

function send(conn, msg) {
  if (conn.ws.readyState === conn.ws.OPEN) conn.ws.send(encode(conn, msg));
}

/** Binary "user broadcast push" frame from supabase-js (kind 3). */
function decodeBinaryPush(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const kind = view.getUint8(0);
  if (kind !== 3) return null;
  const lens = [1, 2, 3, 4, 5].map((i) => view.getUint8(i)); // joinRef, ref, topic, event, meta
  const encoding = view.getUint8(6);
  let off = 7;
  const take = (n) => {
    const s = buf.subarray(off, off + n);
    off += n;
    return s;
  };
  const dec = new TextDecoder();
  const join_ref = dec.decode(take(lens[0]));
  const ref = dec.decode(take(lens[1]));
  const topic = dec.decode(take(lens[2]));
  const userEvent = dec.decode(take(lens[3]));
  take(lens[4]); // metadata, unused
  const rest = buf.subarray(off);
  const payload = encoding === 1 ? JSON.parse(dec.decode(rest)) : null;
  return { join_ref, ref, topic, event: "broadcast", payload: { type: "broadcast", event: userEvent, payload } };
}

function decode(conn, data, isBinary) {
  if (isBinary) return decodeBinaryPush(Buffer.from(data));
  const parsed = JSON.parse(data.toString());
  if (Array.isArray(parsed)) {
    const [join_ref, ref, topic, event, payload] = parsed;
    return { join_ref, ref, topic, event, payload };
  }
  return parsed;
}

function reply(conn, msg, response = {}) {
  send(conn, { topic: msg.topic, event: "phx_reply", payload: { status: "ok", response }, ref: msg.ref, join_ref: msg.join_ref });
}

function presenceState(topic) {
  const state = {};
  for (const m of topics.get(topic)?.values() ?? []) {
    if (m.key && m.metas.length) state[m.key] = { metas: m.metas };
  }
  return state;
}

function fanout(topic, msg, except) {
  for (const [conn, member] of topics.get(topic) ?? []) {
    if (conn === except) continue;
    send(conn, { ...msg, topic, join_ref: member.joinRef });
  }
}

function leave(conn, topic) {
  const members = topics.get(topic);
  const member = members?.get(conn);
  if (!member) return;
  members.delete(conn);
  if (member.key && member.metas.length) {
    fanout(topic, { event: "presence_diff", payload: { joins: {}, leaves: { [member.key]: { metas: member.metas } } } });
  }
  if (members.size === 0) topics.delete(topic);
}

wss.on("connection", (ws, req) => {
  const url = new URL(req.url, "http://localhost");
  const conn = { ws, vsn: url.searchParams.get("vsn") || "1.0.0", topics: new Set() };

  ws.on("message", (data, isBinary) => {
    let msg;
    try {
      msg = decode(conn, data, isBinary);
    } catch (e) {
      console.warn("bad frame", e.message);
      return;
    }
    if (!msg) return;
    const { topic, event, payload } = msg;

    if (topic === "phoenix" && event === "heartbeat") return reply(conn, msg);

    switch (event) {
      case "phx_join": {
        if (!topics.has(topic)) topics.set(topic, new Map());
        const key = payload?.config?.presence?.key || randomUUID();
        topics.get(topic).set(conn, { key, joinRef: msg.join_ref ?? msg.ref, metas: [] });
        conn.topics.add(topic);
        reply(conn, msg, { postgres_changes: [] });
        send(conn, { topic, event: "presence_state", payload: presenceState(topic), join_ref: msg.join_ref ?? msg.ref });
        break;
      }
      case "phx_leave":
        leave(conn, topic);
        conn.topics.delete(topic);
        reply(conn, msg);
        break;
      case "access_token":
        reply(conn, msg);
        break;
      case "broadcast": {
        reply(conn, msg);
        const self = topics.get(topic)?.get(conn);
        if (!self) break;
        fanout(topic, { event: "broadcast", payload }, conn);
        break;
      }
      case "presence": {
        reply(conn, msg);
        const member = topics.get(topic)?.get(conn);
        if (!member) break;
        if (payload?.event === "track") {
          const leaves = member.metas.length ? { [member.key]: { metas: member.metas } } : {};
          member.metas = [{ ...(payload.payload ?? {}), phx_ref: randomUUID().slice(0, 12) }];
          fanout(topic, { event: "presence_diff", payload: { joins: { [member.key]: { metas: member.metas } }, leaves } });
        } else if (payload?.event === "untrack" && member.metas.length) {
          const leaves = { [member.key]: { metas: member.metas } };
          member.metas = [];
          fanout(topic, { event: "presence_diff", payload: { joins: {}, leaves } });
        }
        break;
      }
      default:
        reply(conn, msg);
    }
  });

  ws.on("close", () => {
    for (const t of conn.topics) leave(conn, t);
  });
});

console.log(`dev realtime listening on ws://localhost:${PORT}/realtime/v1/websocket`);
