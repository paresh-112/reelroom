package app.reelroom

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SiteConfigTest {
    @Test fun acceptsHttpsSites() {
        assertEquals("https://reelroom.vercel.app", SiteConfig.validate("https://reelroom.vercel.app"))
        assertEquals("https://reelroom.vercel.app", SiteConfig.validate(" https://ReelRoom.vercel.app/ ".lowercase()))
        assertEquals("https://example.com", SiteConfig.parse("""{"siteUrl":"https://example.com/"}"""))
    }

    @Test fun acceptsPlainHttpOnlyForLocalTesting() {
        assertEquals("http://localhost:3123", SiteConfig.validate("http://localhost:3123"))
        assertEquals("http://10.0.2.2:3000", SiteConfig.validate("http://10.0.2.2:3000"))
        assertNull(SiteConfig.validate("http://reelroom.vercel.app"))
        assertNull(SiteConfig.validate("http://192.168.0.189:3123"))
    }

    @Test fun rejectsAnythingElse() {
        for (bad in listOf(
            "", "   ", "javascript:alert(1)", "file:///etc/passwd", "ftp://example.com", "https://",
            "https://user:pass@example.com", "https://example.com/path", "https://example.com?x=1",
            "https://example.com#frag", "https://localhostevil", "example.com", "https://" + "a".repeat(300) + ".com",
        )) assertNull("should reject: $bad", SiteConfig.validate(bad))
    }

    @Test fun badJsonGivesNothing() {
        assertNull(SiteConfig.parse("not json"))
        assertNull(SiteConfig.parse("{}"))
        assertNull(SiteConfig.parse("""{"siteUrl": 5}"""))
        assertNull(SiteConfig.parse("""{"siteUrl":"http://evil.example"}"""))
    }
}
