package app.reelroom

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Native side of the secured-room protocol (src/lib/crypto.ts + src/lib/secure.ts). javax.crypto only.
 * Wire formats, byte for byte what the web code does:
 *  - base64url without padding for everything;
 *  - AES-256-GCM, 12-byte random iv, 128-bit tag, ciphertext = encrypted bytes || tag, AAD = UTF-8 text;
 *  - proof = first 22 characters of base64url(HMAC-SHA256(roomKey, UTF-8 text)).
 * No Android classes here, so it runs in plain JVM unit tests. Never log keys.
 */
object B64 {
    private val enc = Base64.getUrlEncoder().withoutPadding()
    private val dec = Base64.getUrlDecoder()

    fun encode(b: ByteArray): String = enc.encodeToString(b)

    /** Null for anything that isn't valid base64url. */
    fun decode(s: String): ByteArray? = try { dec.decode(s) } catch (_: IllegalArgumentException) { null }
}

/** One room key (AES-256-GCM + HMAC-SHA256 use the same 32 bytes, as on the web) and its epoch. */
class RoomKey(val epoch: Int, raw: ByteArray) {
    private val aes: SecretKeySpec
    private val mac: SecretKeySpec

    init {
        require(raw.size == KEY_BYTES) { "room key must be $KEY_BYTES bytes" }
        require(epoch >= 1) { "epoch must be >= 1" }
        val copy = raw.copyOf()
        aes = SecretKeySpec(copy, "AES")
        mac = SecretKeySpec(copy, "HmacSHA256")
    }

    /** First 22 chars of HMAC-SHA256(key, text): "I hold the room key" without revealing it. */
    fun tag(text: String): String {
        val m = Mac.getInstance("HmacSHA256")
        m.init(mac)
        return B64.encode(m.doFinal(text.toByteArray(Charsets.UTF_8))).take(TAG_CHARS)
    }

    /** Returns (iv, ct) as base64url, ct = ciphertext || 16-byte tag. */
    fun seal(plain: ByteArray, aad: String): Pair<String, String> {
        val iv = ByteArray(IV_BYTES).also { RNG.nextBytes(it) }
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, aes, GCMParameterSpec(128, iv))
        c.updateAAD(aad.toByteArray(Charsets.UTF_8))
        return B64.encode(iv) to B64.encode(c.doFinal(plain))
    }

    /** Null when the key, the AAD or the bytes are wrong (never throws on bad input). */
    fun open(iv: String, ct: String, aad: String): ByteArray? {
        if (iv.length > MAX_CHARS || ct.length > MAX_CHARS) return null
        val ivb = B64.decode(iv) ?: return null
        val ctb = B64.decode(ct) ?: return null
        if (ivb.size != IV_BYTES || ctb.size < 16) return null
        return try {
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, aes, GCMParameterSpec(128, ivb))
            c.updateAAD(aad.toByteArray(Charsets.UTF_8))
            c.doFinal(ctb)
        } catch (_: Exception) {
            null
        }
    }

    companion object {
        const val KEY_BYTES = 32
        const val IV_BYTES = 12
        const val TAG_CHARS = 22
        private const val MAX_CHARS = 256 * 1024
        private val RNG = SecureRandom()
    }
}

/** Constant-time string comparison. */
fun ctEq(a: String, b: String): Boolean =
    MessageDigest.isEqual(a.toByteArray(Charsets.UTF_8), b.toByteArray(Charsets.UTF_8))

/**
 * The current room key plus the previous one, which is kept for [graceMs] after a rotation (the web keeps it
 * 30 s as well) so messages that are still in flight don't get lost. Used from one thread only.
 */
class KeyRing(private val clock: () -> Long = System::currentTimeMillis, private val graceMs: Long = GRACE_MS) {
    var current: RoomKey? = null
        private set
    private var previous: RoomKey? = null
    private var previousUntil = 0L

    /** Installs [key] if it is newer than the current one. Replays and older epochs are refused. */
    fun install(key: RoomKey): Boolean {
        val cur = current
        if (cur != null && key.epoch <= cur.epoch) return false
        previous = cur
        previousUntil = clock() + graceMs
        current = key
        return true
    }

    fun currentFor(epoch: Int): RoomKey? = current?.takeIf { it.epoch == epoch }

    /** The previous key, only while it is still inside the grace window. */
    fun previousFor(epoch: Int): RoomKey? {
        val p = previous ?: return null
        if (p.epoch != epoch) return null
        if (clock() >= previousUntil) {
            previous = null
            return null
        }
        return p
    }

    fun wipe() {
        current = null
        previous = null
    }

    companion object { const val GRACE_MS = 30_000L }
}
