package app.reelroom

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * Looks at version.json about twice a day, even when ReelRoom isn't open, and posts "ReelRoom 1.2.0 is ready"
 * once per new version. Tapping it opens the app, which shows its "Update available" dialog.
 */
class UpdateWorker(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
    override fun doWork(): Result {
        val ctx = applicationContext
        val latest = try { Updater.fetch() } catch (_: Exception) { return Result.success() } // try again next time
        if (latest.versionCode <= Updater.installedVersionCode(ctx)) return Result.success()
        if (MainActivity.visible) return Result.success() // the app is on screen and shows its own dialog
        val prefs = ctx.getSharedPreferences("reelroom", Context.MODE_PRIVATE)
        if (prefs.getInt(KEY_NOTIFIED, 0) >= latest.versionCode) return Result.success() // told them already
        if (notify(ctx, latest.versionName)) prefs.edit().putInt(KEY_NOTIFIED, latest.versionCode).apply()
        return Result.success()
    }

    companion object {
        /** Extra on the notification's intent: MainActivity checks for the update right away. */
        const val EXTRA_SHOW_UPDATE = "app.reelroom.SHOW_UPDATE"
        private const val WORK_NAME = "update-check"
        private const val CHANNEL = "updates"
        private const val NOTIFICATION_ID = 8
        private const val KEY_NOTIFIED = "notifiedVersionCode"

        /** Call when the app starts: keeps one 12-hour check scheduled. It survives restarts and app updates. */
        fun schedule(ctx: Context) {
            val request = PeriodicWorkRequestBuilder<UpdateWorker>(12, TimeUnit.HOURS)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.UPDATE, request)
        }

        fun cancelNotification(ctx: Context) = ctx.getSystemService(NotificationManager::class.java).cancel(NOTIFICATION_ID)

        /** Posts the notification. False when notifications are off (permission not granted, or turned off). */
        private fun notify(ctx: Context, versionName: String): Boolean {
            if (Build.VERSION.SDK_INT >= 33 &&
                ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            ) return false
            val nm = ctx.getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL, "App updates", NotificationManager.IMPORTANCE_DEFAULT).apply {
                    description = "Tells you when a new version of ReelRoom is ready"
                }
            )
            if (!nm.areNotificationsEnabled() || nm.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE) {
                return false
            }
            val open = PendingIntent.getActivity(
                ctx, 3,
                Intent(ctx, MainActivity::class.java)
                    .putExtra(EXTRA_SHOW_UPDATE, true)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            val name = if (versionName.isBlank()) "A new ReelRoom" else "ReelRoom $versionName"
            nm.notify(
                NOTIFICATION_ID,
                Notification.Builder(ctx, CHANNEL)
                    .setSmallIcon(R.drawable.ic_stat_reelroom)
                    .setContentTitle("Update available")
                    .setContentText("$name is ready. Tap to update.")
                    .setContentIntent(open)
                    .setAutoCancel(true)
                    .build(),
            )
            return true
        }
    }
}
