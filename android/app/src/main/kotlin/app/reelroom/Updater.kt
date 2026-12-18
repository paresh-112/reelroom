package app.reelroom

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.widget.Toast
import androidx.core.content.FileProvider
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import kotlin.concurrent.thread

/**
 * Checks version.json for a newer APK. Android never installs silently: we download it and open the
 * system installer, and the user taps Install. When the app isn't open, [UpdateWorker] posts a notification instead.
 */
class Updater(private val activity: Activity) {
    private val prefs = activity.getSharedPreferences("reelroom", Context.MODE_PRIVATE)
    /** Downloaded update waiting for the one-time "allow installs" permission. */
    private var pending: File? = null

    /** The newest release, as version.json describes it. */
    class Release(val versionCode: Int, val versionName: String, val notes: String, val apkUrl: String)

    /** Call from onResume: continues the update after the user allowed installs in Settings. */
    fun resumePending() {
        val f = pending ?: return
        if (activity.packageManager.canRequestPackageInstalls()) {
            pending = null
            install(f)
        }
    }

    /** Call from onResume: people leave the app open for days, so look again when the last check is 6+ hours old. */
    fun checkIfDue() {
        if (isDue(System.currentTimeMillis(), prefs.getLong(KEY_LAST_CHECK, 0))) check()
    }

    fun check(url: String = BuildConfig.UPDATE_URL, manual: Boolean = false) {
        prefs.edit().putLong(KEY_LAST_CHECK, System.currentTimeMillis()).apply()
        thread(name = "update-check") {
            try {
                val latest = fetch(url)
                UpdateWorker.cancelNotification(activity) // the dialog (or "latest version") replaces it
                if (latest.versionCode > installedVersionCode(activity)) {
                    activity.runOnUiThread { offer(latest.versionName, latest.notes, latest.apkUrl) }
                } else if (manual) {
                    activity.runOnUiThread { Toast.makeText(activity, "You have the latest version", Toast.LENGTH_SHORT).show() }
                }
            } catch (e: Exception) {
                if (manual) activity.runOnUiThread { Toast.makeText(activity, "Couldn't check for updates", Toast.LENGTH_SHORT).show() }
            }
        }
    }

    private fun offer(version: String, notes: String, apkUrl: String) {
        if (activity.isFinishing) return
        AlertDialog.Builder(activity)
            .setTitle("Update available")
            .setMessage("ReelRoom $version is ready.${if (notes.isNotBlank()) "\n\n$notes" else ""}")
            .setPositiveButton("Update") { _, _ -> download(apkUrl) }
            .setNegativeButton("Later", null)
            .show()
    }

    private fun download(apkUrl: String) {
        Toast.makeText(activity, "Downloading update…", Toast.LENGTH_SHORT).show()
        thread(name = "update-download") {
            try {
                val dir = File(activity.cacheDir, "updates").apply { mkdirs() }
                val file = File(dir, "reelroom.apk")
                http.newCall(Request.Builder().url(apkUrl).build()).execute().use { r ->
                    if (!r.isSuccessful) error("HTTP ${r.code}")
                    file.outputStream().use { out -> r.body.byteStream().copyTo(out) }
                }
                activity.runOnUiThread { install(file) }
            } catch (e: Exception) {
                activity.runOnUiThread { Toast.makeText(activity, "Download failed. Try again later.", Toast.LENGTH_LONG).show() }
            }
        }
    }

    private fun install(file: File) {
        val pm = activity.packageManager
        if (!pm.canRequestPackageInstalls()) {
            // One-time step: allow ReelRoom to install its own updates. The update continues when they come back.
            pending = file
            AlertDialog.Builder(activity)
                .setTitle("One more step")
                .setMessage("Turn on \"Allow from this source\" for ReelRoom, then come back. The update continues by itself.")
                .setPositiveButton("Open settings") { _, _ ->
                    activity.startActivity(
                        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))
                    )
                }
                .setNegativeButton("Cancel", null)
                .show()
            return
        }
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.files", file)
        activity.startActivity(
            Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        )
    }

    companion object {
        private const val KEY_LAST_CHECK = "lastUpdateCheck"
        private const val RECHECK_MS = 6 * 60 * 60 * 1000L
        private val http = OkHttpClient()

        /** True when the last check is 6+ hours old (or in the future: the clock was changed). */
        fun isDue(now: Long, last: Long) = now - last !in 0 until RECHECK_MS

        /** Reads version.json. Throws when offline or the file is bad. Call off the main thread. */
        fun fetch(url: String = BuildConfig.UPDATE_URL): Release {
            val body = http.newCall(Request.Builder().url(url).header("Cache-Control", "no-cache").build()).execute().use { r ->
                if (!r.isSuccessful) error("HTTP ${r.code}")
                r.body.string()
            }
            return parse(body, url)
        }

        fun parse(body: String, url: String): Release {
            val info = JSONObject(body)
            return Release(
                info.optInt("versionCode"), info.optString("versionName"), info.optString("notes"),
                resolve(url, info.optString("apk", "reelroom.apk")),
            )
        }

        private fun resolve(base: String, apk: String): String =
            if (apk.startsWith("http")) apk else base.substringBeforeLast('/') + "/" + apk

        fun installedVersionCode(ctx: Context): Long = ctx.packageManager.getPackageInfo(ctx.packageName, 0).longVersionCode
    }
}
