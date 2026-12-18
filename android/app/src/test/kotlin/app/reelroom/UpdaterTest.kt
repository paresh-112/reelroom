package app.reelroom

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdaterTest {
    private val base = "https://raw.githubusercontent.com/paresh-112/reelroom-releases/main/version.json"

    @Test fun readsVersionJson() {
        val r = Updater.parse("""{"versionCode":2,"versionName":"1.1.0","apk":"reelroom.apk","notes":"Save photos"}""", base)
        assertEquals(2, r.versionCode)
        assertEquals("1.1.0", r.versionName)
        assertEquals("Save photos", r.notes)
        assertEquals("https://raw.githubusercontent.com/paresh-112/reelroom-releases/main/reelroom.apk", r.apkUrl)
        assertEquals("https://example.com/x.apk", Updater.parse("""{"versionCode":3,"apk":"https://example.com/x.apk"}""", base).apkUrl)
        assertEquals("no versionCode: never newer", 0, Updater.parse("{}", base).versionCode)
    }

    @Test fun checksAgainAfterSixHours() {
        val h = 60 * 60 * 1000L
        val now = 100 * h
        assertTrue("never checked", Updater.isDue(now, 0))
        assertFalse(Updater.isDue(now, now))
        assertFalse(Updater.isDue(now, now - 5 * h))
        assertTrue(Updater.isDue(now, now - 6 * h))
        assertTrue("clock moved back", Updater.isDue(now, now + h))
    }
}
