package app.reelroom

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

class ImageSaverTest {
    private val png = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3)
    private val jpeg = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 9)
    private fun url(type: String, bytes: ByteArray) = "data:$type;base64," + Base64.getEncoder().encodeToString(bytes)

    @Test fun savesRealPngAndJpeg() {
        val p = ImageSaver.parse(url("image/png", png), "memory.png")!!
        assertEquals("image/png", p.mimeType)
        assertEquals("memory.png", p.fileName)
        assertArrayEquals(png, p.bytes)
        val j = ImageSaver.parse(url("image/jpeg", jpeg), "doodle")!!
        assertEquals("image/jpeg", j.mimeType)
        assertEquals("doodle.jpg", j.fileName)
        // The bytes decide the type and the extension, not the header or the name.
        assertEquals("x.png", ImageSaver.parse(url("application/octet-stream", png), "x.jpg")!!.fileName)
    }

    @Test fun rejectsAnythingElse() {
        assertNull(ImageSaver.parse(url("image/png", "<svg onload=alert(1)>".toByteArray()), "a.png"))
        assertNull(ImageSaver.parse(url("image/gif", "GIF89a".toByteArray()), "a.gif"))
        assertNull(ImageSaver.parse("data:image/png;base64,%%%not-base64", "a.png"))
        assertNull(ImageSaver.parse("data:image/png," + String(png, Charsets.ISO_8859_1), "a.png"))
        assertNull(ImageSaver.parse("https://example.com/a.png", "a.png"))
        assertNull(ImageSaver.parse("", "a.png"))
    }

    @Test fun rejectsTooBig() {
        val big = ByteArray(ImageSaver.MAX_BYTES + 1).also { png.copyInto(it) }
        assertNull(ImageSaver.parse(url("image/png", big), "big.png"))
        val fits = ByteArray(ImageSaver.MAX_BYTES - 2).also { png.copyInto(it) }
        assertEquals(fits.size, ImageSaver.parse(url("image/png", fits), "ok.png")!!.bytes.size)
    }

    @Test fun cleansFileNames() {
        assertEquals("evil", ImageSaver.cleanName("../../etc/evil.png"))
        assertEquals("our night 2", ImageSaver.cleanName("our night <2>.png"))
        assertEquals("यादें", ImageSaver.cleanName("यादें.png"))
        assertTrue(ImageSaver.cleanName("").startsWith("reelroom-"))
        assertTrue(ImageSaver.cleanName("..").startsWith("reelroom-"))
        assertEquals(60, ImageSaver.cleanName("a".repeat(200)).length)
    }
}
