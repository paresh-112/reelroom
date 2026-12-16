package app.reelroom

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.security.SecureRandom

/** Kotlin-only behaviour, plus direction 2: Kotlin seals, scripts/verify-kotlin-vectors.mjs re-opens with the web code. */
class SecureChannelTest {
    private val room = "reel-ab12-abcdefghijklmnop"
    private val k1 = ByteArray(32) { (it + 1).toByte() }
    private val k2 = ByteArray(32) { (it + 101).toByte() }
    private val msg = JSONObject().put("t", "sdp").put("sdp", JSONObject().put("type", "offer").put("sdp", "v=0\r\n"))

    @Test fun twoChannelsTalk() {
        val phone = SecureChannel(room, "phone", 1, k1)
        val friend = SecureChannel(room, "friend", 1, k1)
        val env = phone.seal("friend", msg)
        assertEquals(1, env.getInt("ep"))
        assertEquals(setOf("ep", "iv", "ct"), env.keys().asSequence().toSet())
        assertTrue(sameJson(msg, friend.open("phone", env)))
        assertNull("not addressed to this peer", SecureChannel(room, "other", 1, k1).open("phone", env))
        assertNull("wrong key", SecureChannel(room, "friend", 1, k2).open("phone", env))
        assertNull("other room", SecureChannel("reel-ab12-zzzzzzzzzzzzzzzz", "friend", 1, k1).open("phone", env))
    }

    @Test fun ivsNeverRepeat() {
        val c = SecureChannel(room, "phone", 1, k1)
        assertEquals(200, (1..200).map { c.seal("a", msg).getString("iv") }.toSet().size)
    }

    @Test fun ownPresenceIsAMemberToOthersAndCarriesNoName() {
        val phone = SecureChannel(room, "phone", 1, k1)
        val p = phone.presence("Ana's phone", "owner-1")
        assertFalse("no plaintext name", p.has("name"))
        assertEquals(true, p.getBoolean("screenOnly"))
        assertEquals("owner-1", p.getString("owner"))
        assertEquals(1, p.getInt("ep"))
        assertEquals(22, p.getString("ap").length)
        val seen = SecureChannel(room, "friend", 1, k1).classify("phone", listOf(p))
        assertNotNull(seen)
        assertEquals("Ana's phone", seen!!.name)
        assertTrue(seen.screenOnly)
        assertEquals("owner-1", seen.owner)
        // Same entry under another presence key (copy/paste) or with another key: a stranger.
        assertNull(SecureChannel(room, "friend", 1, k1).classify("phone2", listOf(p)))
        assertNull(SecureChannel(room, "friend", 1, k2).classify("phone", listOf(p)))
    }

    @Test fun longNamesAreShortenedLikeTheWeb() {
        val p = SecureChannel(room, "phone", 1, k1).presence("x".repeat(60), "o")
        assertEquals(24, SecureChannel(room, "f", 1, k1).classify("phone", listOf(p))!!.name.length)
    }

    @Test fun updateRules() {
        val c = SecureChannel(room, "phone", 3, k1)
        assertFalse("same epoch", c.update(3, k2, emptyList(), emptyList()))
        assertFalse("older epoch", c.update(2, k2, emptyList(), emptyList()))
        assertFalse("short key", c.update(4, ByteArray(16), emptyList(), emptyList()))
        assertFalse("epoch 0", c.update(0, k2, emptyList(), emptyList()))
        assertEquals(3, c.epoch)
        assertTrue(c.update(4, k2, emptyList(), emptyList()))
        assertEquals(4, c.epoch)
        assertNotEquals(SecureChannel(room, "phone", 3, k1).presence("a", "o").getString("ap"), c.presence("a", "o").getString("ap"))
        assertEquals(4, c.presence("a", "o").getInt("ep"))
    }

    @Test fun rotationKeepsOldEpochForExistingMembersForThirtySeconds() {
        var now = 0L
        val phone = SecureChannel(room, "phone", 1, k1) { now }
        val friend = SecureChannel(room, "friend", 1, k1)
        val old = friend.seal("phone", msg)
        phone.update(2, k2, listOf("kicked"), listOf("friend", "kicked"))
        assertNotNull(phone.open("friend", old))
        val ev = SecureChannel(room, "kicked", 1, k1).seal("phone", msg)
        assertNull("removed", phone.open("kicked", ev))
        assertNull("not a member at rotation", phone.open("newcomer", SecureChannel(room, "newcomer", 1, k1).seal("phone", msg)))
        now = 30_000
        assertNull("grace over", phone.open("friend", old))
        // new epoch works
        val fresh = SecureChannel(room, "friend", 2, k2)
        assertNotNull(phone.open("friend", fresh.seal("phone", msg)))
        assertTrue(phone.isAhead(SecureChannel(room, "friend", 5, k2).seal("phone", msg)))
        assertFalse(phone.isAhead(fresh.seal("phone", msg)))
    }

    @Test fun onlyKnownMessageTypesPass() {
        val a = SecureChannel(room, "a", 1, k1)
        val b = SecureChannel(room, "b", 1, k1)
        for (t in listOf("ended", "key", "deny", "chat", "")) assertNull(t, b.open("a", a.seal("b", JSONObject().put("t", t))))
        for (t in SecureChannel.PLAIN) assertNotNull(t, b.open("a", a.seal("b", JSONObject().put("t", t))))
    }

    @Test fun garbageNeverThrows() {
        val c = SecureChannel(room, "phone", 1, k1)
        for (d in listOf("{}", """{"ep":"1","iv":"a","ct":"b"}""", """{"ep":1.5,"iv":"a","ct":"b"}""", """{"ep":1,"iv":"!!","ct":"@@"}""",
            """{"ep":1,"iv":"AAAAAAAAAAAAAAAA","ct":"AAAA"}""", """{"ep":-1,"iv":"AAAAAAAAAAAAAAAA","ct":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}""")) {
            assertNull(d, c.open("x", JSONObject(d)))
        }
        for (m in listOf("{}", """{"ep":1,"ap":"a","n":"."}""", """{"ep":"1","ap":"a","n":"a.b"}""", """{"ep":1,"ap":"a","n":"a.b"}""")) {
            assertNull(m, c.classify("x", listOf(JSONObject(m))))
        }
    }

    @Test fun healthGivesUpOnlyWhenKnownPeopleStopVerifying() {
        var now = 0L
        val h = KeyHealth({ now }, 20_000)
        h.observe(emptySet(), setOf("stranger"))
        now += 60_000
        assertFalse("strangers alone never trigger it", h.failed())
        h.observe(setOf("host"), setOf("host", "stranger"))
        // host rotated the key, we didn't get it: host is present but no longer verifies
        h.observe(emptySet(), setOf("host", "stranger"))
        now += 19_999
        assertFalse(h.failed())
        h.observe(emptySet(), setOf("host", "stranger")) // still the same trouble, timer keeps running
        now += 2
        assertTrue(h.failed())
        h.observe(setOf("host"), setOf("host")) // caught up
        assertFalse(h.failed())
        h.observe(emptySet(), emptySet()) // host left: nothing to be out of sync with
        assertFalse(h.failed())
    }

    /** Direction 2: write what Kotlin produced; scripts/verify-kotlin-vectors.mjs opens it with the real web code. */
    @Test fun writeVectorsForTheWebVerifier() {
        val rnd = SecureRandom()
        val keys = (1..2).associateWith { ByteArray(32).also(rnd::nextBytes) }
        val room = "reel-cd34-" + (1..16).map { "abcdefghijklmnopqrstuvwxyz234567"[rnd.nextInt(32)] }.joinToString("")
        val phone = "phone-" + B64.encode(ByteArray(9).also(rnd::nextBytes))
        val friend = "friend-" + B64.encode(ByteArray(9).also(rnd::nextBytes))
        val out = JSONObject().put("roomId", room).put("phone", phone).put("friend", friend)
        out.put("keys", JSONObject().apply { keys.forEach { (ep, k) -> put(ep.toString(), B64.encode(k)) } })

        val sent = org.json.JSONArray()
        val texts = listOf(
            msg,
            JSONObject().put("t", "ice").put("ice", JSONObject().put("candidate", "candidate:1 1 udp 1 10.0.0.2 5000 typ host").put("sdpMid", "0").put("sdpMLineIndex", 0)),
            JSONObject().put("t", "meta").put("meta", JSONObject().put("v", 2).put("name", "Ana's phone ✓").put("screenOnly", true).put("owner", friend)),
            JSONObject().put("t", "reset"),
        )
        for (ep in 1..2) {
            val c = SecureChannel(room, phone, 1, keys[1]!!).also { if (ep == 2) it.update(2, keys[2]!!, emptyList(), emptyList()) }
            for (t in texts) sent.put(JSONObject().put("ep", ep).put("from", phone).put("to", friend).put("msg", t).put("data", c.seal(friend, t)))
        }
        out.put("messages", sent)

        val presence = org.json.JSONArray()
        for (ep in 1..2) {
            val c = SecureChannel(room, phone, 1, keys[1]!!).also { if (ep == 2) it.update(2, keys[2]!!, emptyList(), emptyList()) }
            presence.put(JSONObject().put("key", phone).put("ep", ep).put("name", "Ana's phone").put("owner", friend).put("meta", c.presence("Ana's phone", friend)))
        }
        out.put("presence", presence)

        val tags = org.json.JSONArray()
        for (ep in 1..2) for (t in listOf("", "present|$phone|", "ünï|cödé|✓")) tags.put(JSONObject().put("ep", ep).put("text", t).put("tag", RoomKey(ep, keys[ep]!!).tag(t)))
        out.put("tags", tags)

        val b64 = org.json.JSONArray()
        for (n in listOf(0, 1, 2, 3, 4, 31, 32, 33)) {
            val bytes = ByteArray(n).also(rnd::nextBytes)
            b64.put(JSONObject().put("hex", bytes.joinToString("") { "%02x".format(it) }).put("b64", B64.encode(bytes)))
        }
        b64.put(JSONObject().put("hex", "fbff").put("b64", B64.encode(byteArrayOf(0xfb.toByte(), 0xff.toByte()))))
        out.put("b64", b64)

        val f = File("build/kotlin-vectors.json") // working directory of unit tests = android/app
        f.absoluteFile.parentFile!!.mkdirs()
        f.writeText(out.toString(2) + "\n")
        assertTrue(f.length() > 500)
    }
}
