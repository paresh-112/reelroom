package app.reelroom

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import org.json.JSONObject

/** Shares events between the service and the screen (same process). */
object ShareBus {
    @Volatile var sharing = false
    var listener: ((String, JSONObject) -> Unit)? = null

    /** Set by [CallService] while it runs: hands a rotated room key `{epoch, key, rm?}` to the share peer. */
    @Volatile var keySink: ((JSONObject) -> Unit)? = null
    fun emit(type: String, detail: JSONObject) {
        if (type == "started") sharing = true
        if (type == "stopped" || type == "error" || type == "replaced") sharing = false
        listener?.invoke(type, detail)
    }
}

/**
 * Keeps ReelRoom running while you're in a room: sound keeps playing with the screen off (Listen mode),
 * the camera and mic keep working in the background, and the phone's screen + sound can be shared.
 */
class CallService : Service() {
    private var share: SharePeer? = null
    private var inRoom = false
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ShareBus.keySink = { key -> share?.updateKey(key) }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_ROOM -> {
                inRoom = true
                goForeground(sharing = share != null)
                acquireWakeLock()
            }
            ACTION_SHARE -> {
                val data = IntentCompat.getParcelableExtra(intent, EXTRA_DATA, Intent::class.java)
                val cfg = intent.getStringExtra(EXTRA_CONFIG)?.let {
                    try { ShareConfig.fromJson(JSONObject(it)) } catch (e: Exception) {
                        ShareBus.emit("error", JSONObject().put("message", e.message ?: "Couldn't start sharing"))
                        null
                    }
                }
                if (data != null && cfg != null) {
                    inRoom = true
                    // Android 14+: the service must be a media-projection service before the projection is used.
                    goForeground(sharing = true)
                    share?.stop()
                    share = SharePeer(this, cfg, data) { type, detail ->
                        ShareBus.emit(type, detail)
                        if (type == "stopped" || type == "replaced") {
                            share = null
                            if (inRoom) goForeground(sharing = false) else stopSelf()
                        }
                    }.also { it.start() }
                }
            }
            ACTION_STOP_SHARE -> {
                share?.stop()
            }
            ACTION_LEAVE -> {
                share?.stop()
                share = null
                inRoom = false
                ShareBus.emit("leave", JSONObject())
                releaseWakeLock()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        ShareBus.keySink = null
        share?.stop()
        releaseWakeLock()
        super.onDestroy()
    }

    private fun granted(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED

    private fun goForeground(sharing: Boolean) {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL, "In a room", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Shown while you're in a ReelRoom room"
            }
        )
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val builder = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_reelroom)
            .setContentTitle(if (sharing) "Sharing your phone screen" else "In ReelRoom")
            .setContentText(if (sharing) "Friends can see and hear it" else "Sound keeps playing with the screen off")
            .setContentIntent(open)
            .setOngoing(true)
        if (sharing) builder.addAction(Notification.Action.Builder(null, "Stop sharing", pending(ACTION_STOP_SHARE, 1)).build())
        builder.addAction(Notification.Action.Builder(null, "Leave", pending(ACTION_LEAVE, 2)).build())

        var types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        if (granted(Manifest.permission.RECORD_AUDIO)) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        if (granted(Manifest.permission.CAMERA)) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
        if (sharing) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
        startForeground(NOTIFICATION_ID, builder.build(), types)
    }

    private fun pending(action: String, code: Int) = PendingIntent.getService(
        this, code, Intent(this, CallService::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE,
    )

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        // CPU only (screen may turn off): keeps sound flowing in Listen mode. Released when you leave.
        wakeLock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ReelRoom:room")
            .apply { acquire(4 * 60 * 60 * 1000L) }
    }

    private fun releaseWakeLock() {
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
    }

    companion object {
        const val ACTION_ROOM = "app.reelroom.ROOM"
        const val ACTION_SHARE = "app.reelroom.SHARE"
        const val ACTION_STOP_SHARE = "app.reelroom.STOP_SHARE"
        const val ACTION_LEAVE = "app.reelroom.LEAVE"
        const val EXTRA_DATA = "data"
        const val EXTRA_CONFIG = "config"
        private const val CHANNEL = "room"
        private const val NOTIFICATION_ID = 7

        fun send(ctx: Context, action: String, extras: Intent.() -> Unit = {}) {
            val i = Intent(ctx, CallService::class.java).setAction(action).apply(extras)
            if (action == ACTION_ROOM || action == ACTION_SHARE) ctx.startForegroundService(i) else ctx.startService(i)
        }
    }
}
