package app.reelroom

import org.json.JSONObject

/**
 * The share peer's view of a secured room (mirror of the member side of src/lib/secure.ts).
 *
 *  - Outgoing signals: `data = {ep, iv, ct}`, ct = AES-GCM(JSON message), AAD = `roomId|from|to|ep`.
 *  - Presence: `{screenOnly, owner, ep, ap, n}`. `ap` = HMAC proof over `present|<presenceKey>|<ek>` (ek is empty
 *    here, this peer has none), `n` = `iv.ct` of the JSON blob `{name, screenOnly, owner}` with AAD
 *    `roomId|n|<presenceKey>|<ep>`. There is no plaintext name.
 *  - Another participant counts only if one of its presence entries carries a proof that verifies with a key we
 *    hold AND whose `n` opens. Everyone else is a stranger and is never connected to.
 * Used from one thread only (the share peer's executor).
 */
class SecureChannel(
    private val roomId: String,
    val selfId: String,
    epoch: Int,
    rawKey: ByteArray,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    /** A participant whose presence proves it holds the room key. */
    data class Member(val key: String, val epoch: Int, val name: String, val screenOnly: Boolean, val owner: String)

    private val ring = KeyRing(clock).also { it.install(RoomKey(epoch, rawKey)) }
    private val removed = HashSet<String>()
    private var prevAllow: Set<String> = emptySet()

    val epoch: Int get() = ring.current?.epoch ?: 0
    val ready: Boolean get() = ring.current != null

    fun isRemoved(key: String) = key in removed

    // ---------------------------------------------------------------- keys

    /**
     * Rotation after the host removed someone. [rm] = presence keys that must be cut off at once; [members] = who
     * was verified under the old key, they may keep using it for 30 s (anyone else at the old epoch is refused).
     * False (and nothing changes) for a bad key or an epoch that is not newer.
     */
    fun update(epoch: Int, rawKey: ByteArray, rm: Collection<String>, members: Collection<String>): Boolean {
        val k = try { RoomKey(epoch, rawKey) } catch (_: IllegalArgumentException) { return false }
        if (!ring.install(k)) return false
        removed += rm
        prevAllow = members.filter { it !in removed }.toSet()
        return true
    }

    fun wipe() = ring.wipe()

    private fun keyFor(ep: Int, from: String): RoomKey? {
        ring.currentFor(ep)?.let { return it }
        if (from in prevAllow && from !in removed) return ring.previousFor(ep)
        return null
    }

    /** True if [data] is sealed for an epoch newer than ours (the key for it may still be on its way). */
    fun isAhead(data: JSONObject): Boolean {
        val ep = intOf(data.opt("ep")) ?: return false
        return ep > epoch
    }

    // ---------------------------------------------------------------- presence

    fun presence(label: String, owner: String): JSONObject {
        val k = ring.current ?: error("no room key")
        val name = clean(label, "Phone")
        val blob = JSONObject().put("name", name).put("screenOnly", true).put("owner", owner)
        val (iv, ct) = k.seal(blob.toString().toByteArray(Charsets.UTF_8), "$roomId|n|$selfId|${k.epoch}")
        return JSONObject()
            .put("screenOnly", true)
            .put("owner", owner)
            .put("ep", k.epoch)
            .put("ap", k.tag("present|$selfId|"))
            .put("n", "$iv.$ct")
    }

    /** The verified member behind presence key [key], or null for a stranger. */
    fun classify(key: String, metas: List<JSONObject>): Member? {
        if (key == selfId || key in removed) return null
        for (m in metas) {
            val ep = intOf(m.opt("ep")) ?: continue
            val ap = str(m, "ap")
            val n = str(m, "n")
            if (ap.isEmpty() || n.isEmpty()) continue
            val kr = keyFor(ep, key) ?: continue
            val ek = str(m, "ek")
            if (!ctEq(kr.tag("present|$key|$ek"), ap)) continue
            val parts = n.split(".")
            val pt = if (parts.size >= 2 && parts[0].isNotEmpty() && parts[1].isNotEmpty())
                kr.open(parts[0], parts[1], "$roomId|n|$key|$ep") else null
            val blob = pt?.let { try { JSONObject(String(it, Charsets.UTF_8)) } catch (_: Exception) { null } } ?: continue
            // screenOnly / owner are only believed when they come from the authenticated blob.
            return Member(
                key, ep, clean(blob.opt("name") as? String ?: "", "Friend"),
                blob.optBoolean("screenOnly", false), str(blob, "owner"),
            )
        }
        return null
    }

    // ---------------------------------------------------------------- signals

    /** Encrypts one signaling message for [to]; the result goes into the broadcast `data` field. */
    fun seal(to: String, msg: JSONObject): JSONObject {
        val k = ring.current ?: error("no room key")
        val (iv, ct) = k.seal(msg.toString().toByteArray(Charsets.UTF_8), "$roomId|$selfId|$to|${k.epoch}")
        return JSONObject().put("ep", k.epoch).put("iv", iv).put("ct", ct)
    }

    /** Decrypts a signal from [from]. Null (drop it) when it doesn't authenticate or isn't a known message type. */
    fun open(from: String, data: JSONObject): JSONObject? {
        if (from in removed) return null
        val ep = intOf(data.opt("ep")) ?: return null
        val iv = str(data, "iv")
        val ct = str(data, "ct")
        if (iv.isEmpty() || ct.isEmpty()) return null
        val kr = keyFor(ep, from) ?: return null
        val pt = kr.open(iv, ct, "$roomId|$from|$selfId|$ep") ?: return null
        val msg = try { JSONObject(String(pt, Charsets.UTF_8)) } catch (_: Exception) { return null }
        return if (msg.optString("t") in PLAIN) msg else null
    }

    companion object {
        /** Same list as PLAIN in src/lib/secure.ts. ("ended" is host-signed and handled by the web page.) */
        val PLAIN = setOf("sdp", "ice", "meta", "reset")

        private fun str(o: JSONObject, k: String): String = o.opt(k) as? String ?: ""

        /** JSON number that is a whole number (like Number.isInteger), else null. */
        fun intOf(v: Any?): Int? {
            if (v !is Number) return null
            val d = v.toDouble()
            if (d != Math.floor(d) || d < 0 || d > Int.MAX_VALUE) return null
            return d.toInt()
        }

        /** Like `clean()` in secure.ts: no control characters, trimmed, at most 24 characters. */
        fun clean(v: String, fallback: String): String =
            v.replace(Regex("[\\u0000-\\u001f]"), "").trim().take(24).ifEmpty { fallback }
    }
}

/**
 * Notices when the room moved on without us: people we already trusted are in the room but none of them verifies
 * any more (typically the host rotated the key and we never got the new one). After [limitMs] of that we give up.
 * Strangers never count, so someone who merely spams the channel can't shut the share down.
 */
class KeyHealth(private val clock: () -> Long = System::currentTimeMillis, private val limitMs: Long = LIMIT_MS) {
    private val known = HashSet<String>()
    private var since = 0L

    /** [verified]: members that verify now. [present]: every presence key currently in the room (removed ones excluded). */
    fun observe(verified: Set<String>, present: Set<String>) {
        known += verified
        since = when {
            verified.isNotEmpty() -> 0L
            present.none { it in known } -> 0L
            since == 0L -> clock()
            else -> since
        }
    }

    fun failed(): Boolean = since != 0L && clock() - since >= limitMs

    companion object { const val LIMIT_MS = 20_000L }
}
