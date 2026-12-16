package app.reelroom

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import java.nio.ByteBuffer

/**
 * Captures the sound other apps are playing (Instagram, YouTube, ...) while the screen is shared.
 * Apps can opt out of this; for them friends hear silence. Calls (voice chat) are never captured.
 */
class PlaybackAudio(projection: MediaProjection) {
    private val record: AudioRecord
    private var scratch = ByteArray(0)

    init {
        val config = AudioPlaybackCaptureConfiguration.Builder(projection)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
            .build()
        val format = AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(SAMPLE_RATE)
            .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
            .build()
        val min = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_STEREO, AudioFormat.ENCODING_PCM_16BIT)
        @SuppressLint("MissingPermission") // RECORD_AUDIO is checked before sharing starts
        val r = AudioRecord.Builder()
            .setAudioFormat(format)
            .setBufferSizeInBytes(maxOf(min, SAMPLE_RATE * 4 / 5)) // ~200 ms
            .setAudioPlaybackCaptureConfig(config)
            .build()
        record = r
        record.startRecording()
    }

    /**
     * Called by WebRTC every 10 ms with the microphone buffer; we replace it with the captured app sound
     * (the user's own voice already goes out through the web page's mic).
     */
    fun fill(buf: ByteBuffer, channels: Int) {
        val size = buf.capacity()
        val stereoBytes = if (channels == 1) size * 2 else size
        if (scratch.size < stereoBytes) scratch = ByteArray(stereoBytes)
        val n = maxOf(0, record.read(scratch, 0, stereoBytes, AudioRecord.READ_NON_BLOCKING))
        java.util.Arrays.fill(scratch, n, stereoBytes, 0)
        val out = buf.duplicate()
        out.clear()
        if (channels == 1) {
            // Downmix stereo -> mono (16-bit little endian).
            var i = 0
            while (i + 3 < stereoBytes && out.remaining() >= 2) {
                val l = (scratch[i].toInt() and 0xff) or (scratch[i + 1].toInt() shl 8)
                val r = (scratch[i + 2].toInt() and 0xff) or (scratch[i + 3].toInt() shl 8)
                val m = (l.toShort() + r.toShort()) / 2
                out.put(m.toByte())
                out.put((m shr 8).toByte())
                i += 4
            }
        } else {
            out.put(scratch, 0, minOf(size, stereoBytes))
        }
    }

    fun stop() {
        try { record.stop() } catch (_: Exception) {}
        record.release()
    }

    companion object { const val SAMPLE_RATE = 48_000 }
}
