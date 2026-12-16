package app.reelroom

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Direction 1: everything in src/test/resources/vectors.json was produced by the web code
 * (scripts/gen-crypto-vectors.mjs, which imports the real src/lib/crypto.ts). Kotlin must open / verify it.
 */
class WebVectorsTest {
    private val v = JSONObject(
        javaClass.classLoader!!.getResourceAsStream("vectors.json")!!.readBytes().toString(Charsets.UTF_8)
    )
    private val roomId = v.getString("roomId")
    private val ids = v.getJSONObject("ids")
    private val phone = ids.getString("phone")
    private fun raw(ep: Int) = B64.decode(v.getJSONObject("keys").getString(ep.toString()))!!
    private fun key(ep: Int) = RoomKey(ep, raw(ep))
    private fun <T> JSONArray.each(f: (JSONObject) -> T) = (0 until length()).map { f(getJSONObject(it)) }

    private fun hex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    /** The phone peer at epoch [ep] (and the other epoch's key arriving later through update()). */
    private fun channel(ep: Int = 1) = SecureChannel(roomId, phone, ep, raw(ep))

    @Test fun base64urlMatchesWeb() {
        v.getJSONArray("b64").each {
            val bytes = hex(it.getString("hex"))
            assertEquals(it.getString("b64"), B64.encode(bytes))
            assertArrayEquals(bytes, B64.decode(it.getString("b64")))
        }
        assertNull(B64.decode("not base64!"))
    }

    @Test fun hmacProofsMatchWeb() {
        val tags = v.getJSONArray("tags")
        assertTrue(tags.length() > 0)
        tags.each { assertEquals(it.getString("tag"), key(it.getInt("ep")).tag(it.getString("text"))) }
    }

    @Test fun opensEnvelopesSealedByWeb() {
        val msgs = v.getJSONArray("messages")
        var opened = 0
        msgs.each {
            val ep = it.getInt("ep")
            // The phone holds epoch 1; it learns epoch 2 later (update), like after a host rekey.
            val ch = channel(1)
            if (ep == 2) assertTrue(ch.update(2, raw(2), emptyList(), listOf(it.getString("from"))))
            val got = ch.open(it.getString("from"), it.getJSONObject("data"))
            val want = it.getJSONObject("msg")
            if (want.getString("t") in SecureChannel.PLAIN) {
                assertNotNull("t=${want.getString("t")} ep=$ep", got)
                assertTrue("decrypted JSON differs", sameJson(want, got))
                opened++
            } else {
                assertNull("unknown message types are dropped", got)
            }
        }
        assertTrue(opened >= 8)
    }

    @Test fun payloadsSurviveExactly() {
        val m = v.getJSONArray("messages").each { it }.first { it.getJSONObject("msg").getString("t") == "meta" }
        val got = channel().open(m.getString("from"), m.getJSONObject("data"))!!
        assertEquals("Zoë 🎬", got.getJSONObject("meta").getString("name"))
        val sdp = v.getJSONArray("messages").each { it }.first { it.getJSONObject("msg").getString("t") == "sdp" }
        assertEquals(
            sdp.getJSONObject("msg").getJSONObject("sdp").getString("sdp"),
            channel().open(sdp.getString("from"), sdp.getJSONObject("data"))!!.getJSONObject("sdp").getString("sdp"),
        )
    }

    @Test fun dropsEverythingThatDoesNotAuthenticate() {
        val bad = v.getJSONArray("bad")
        assertTrue(bad.length() >= 8)
        bad.each {
            val ch = channel(1)
            ch.update(2, raw(2), emptyList(), listOf(it.getString("from")))
            assertNull(it.getString("why"), ch.open(it.getString("from"), it.getJSONObject("data")))
        }
    }

    @Test fun refusesSignalsFromRemovedPeers() {
        val m = v.getJSONArray("messages").each { it }.first { it.getInt("ep") == 1 && it.getString("from") == ids.getString("guest") }
        val ch = channel(1)
        assertNotNull(ch.open(m.getString("from"), m.getJSONObject("data")))
        assertTrue(ch.update(2, raw(2), listOf(ids.getString("guest")), listOf(ids.getString("guest"))))
        assertNull("removed peer, still inside the grace window", ch.open(m.getString("from"), m.getJSONObject("data")))
    }

    @Test fun verifiesPresenceProofsFromWeb() {
        var valid = 0
        var invalid = 0
        v.getJSONArray("presence").each { p ->
            val ep = p.optInt("ep", 1).coerceAtLeast(1)
            val ch = channel(1)
            if (ep == 2) ch.update(2, raw(2), emptyList(), emptyList())
            val m = ch.classify(p.getString("key"), listOf(p.getJSONObject("meta")))
            if (p.getBoolean("valid")) {
                assertNotNull("${p.optString("name")} ep=$ep", m)
                assertEquals(p.getString("name"), m!!.name)
                assertEquals(ep, m.epoch)
                assertEquals(false, m.screenOnly) // web members are never share peers
                valid++
            } else {
                assertNull(p.optString("why"), m)
                invalid++
            }
        }
        assertTrue(valid >= 3 && invalid >= 6)
    }

    @Test fun presenceEntryFromEarlierEpochOnlyInsideGraceForKnownMembers() {
        val guest = ids.getString("guest")
        val old = v.getJSONArray("presence").each { it }.first { it.getBoolean("valid") && it.getString("key") == guest && it.getInt("ep") == 1 }
        var now = 1_000L
        val ch = SecureChannel(roomId, phone, 1, raw(1)) { now }
        assertNotNull(ch.classify(guest, listOf(old.getJSONObject("meta"))))
        ch.update(2, raw(2), emptyList(), listOf(guest))
        assertNotNull("known member, inside 30 s", ch.classify(guest, listOf(old.getJSONObject("meta"))))
        assertNull("a newcomer can't join on the old key", ch.classify(guest + "x", listOf(old.getJSONObject("meta"))))
        now += 30_001
        assertNull("after the grace period", ch.classify(guest, listOf(old.getJSONObject("meta"))))
    }

    @Test fun anyValidEntryOfAKeyCounts() {
        // Someone can add junk entries under a member's presence key; the member's real entry must still win.
        val good = v.getJSONArray("presence").each { it }.first { it.getBoolean("valid") && it.getString("key") == ids.getString("guest") }
        val junk = JSONObject().put("ep", 1).put("ap", "x").put("n", "a.b")
        assertNotNull(channel().classify(good.getString("key"), listOf(junk, good.getJSONObject("meta"))))
    }
}
