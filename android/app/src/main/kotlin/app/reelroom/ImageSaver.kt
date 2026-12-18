package app.reelroom

import android.content.ContentValues
import android.content.Context
import android.os.Environment
import android.provider.MediaStore
import java.util.Base64

/**
 * Saves pictures from the page (memory photos, doodle boards) to the phone's gallery, in Pictures/ReelRoom.
 * The WebView ignores `<a download href=blob:…>`, so the page hands us the picture as a data: URL instead.
 */
object ImageSaver {
    const val MAX_BYTES = 15 * 1024 * 1024

    class Image(val bytes: ByteArray, val mimeType: String, val fileName: String)

    /**
     * Decodes a `data:image/png;base64,…` (or jpeg) URL. The bytes decide the type, not the header, so only a real
     * PNG or JPEG is saved. Null when it's anything else, broken, or over [MAX_BYTES].
     */
    fun parse(dataUrl: String, fileName: String): Image? {
        val comma = dataUrl.indexOf(',')
        if (comma !in 1..100 || dataUrl.length - comma - 1 > MAX_BYTES / 3 * 4 + 4) return null
        val head = dataUrl.substring(0, comma).lowercase()
        if (!head.startsWith("data:") || !head.endsWith(";base64")) return null
        val bytes = try { Base64.getDecoder().decode(dataUrl.substring(comma + 1)) } catch (_: IllegalArgumentException) { return null }
        val (mime, ext) = when {
            bytes.startsWith(PNG) -> "image/png" to "png"
            bytes.startsWith(JPEG) -> "image/jpeg" to "jpg"
            else -> return null
        }
        if (bytes.size > MAX_BYTES) return null
        return Image(bytes, mime, cleanName(fileName) + "." + ext)
    }

    /** The name without folders, extension or odd characters; a dated name when nothing is left. */
    fun cleanName(raw: String): String {
        val base = raw.substringAfterLast('/').substringAfterLast('\\').substringBeforeLast('.')
            .replace(Regex("[^\\p{L}\\p{M}\\p{N} ._-]"), "").trim(' ', '.').take(60)
        return base.ifEmpty { "reelroom-${System.currentTimeMillis()}" }
    }

    /** Writes it to the gallery with MediaStore (Android 10+: no storage permission needed). Call off the main thread. */
    fun save(ctx: Context, image: Image): Boolean {
        val resolver = ctx.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, image.fileName)
            put(MediaStore.Images.Media.MIME_TYPE, image.mimeType)
            put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/ReelRoom")
            put(MediaStore.Images.Media.IS_PENDING, 1) // hidden from other apps until it's fully written
        }
        val uri = try {
            resolver.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values)
        } catch (_: Exception) { null } ?: return false
        return try {
            resolver.openOutputStream(uri)?.use { it.write(image.bytes) } ?: error("no output stream")
            resolver.update(uri, ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }, null, null)
            true
        } catch (_: Exception) {
            runCatching { resolver.delete(uri, null, null) }
            false
        }
    }

    private val PNG = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
    private val JPEG = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte())

    private fun ByteArray.startsWith(prefix: ByteArray) =
        size >= prefix.size && prefix.indices.all { this[it] == prefix[it] }
}
