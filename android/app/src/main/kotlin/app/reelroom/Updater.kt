package app.reelroom

import android.app.Activity
import android.app.AlertDialog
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
 * system installer, and the user taps Install.
 */
class Updater(private val activity: Activity) {
    private val http = OkHttpClient()
    /** Downloaded update waiting for the one-time "allow installs" permission. */
    private var pending: File? = null

    /** Call from onResume: continues the update after the user allowed installs in Settings. */
    fun resumePending() {
        val f = pending ?: return
        if (activity.packageManager.canRequestPackageInstalls()) {
            pending = null
            install(f)
        }
    }

    fun check(url: String = BuildConfig.UPDATE_URL, manual: Boolean = false) {
        thread(name = "update-check") {
            try {
                val body = http.newCall(Request.Builder().url(url).build()).execute().use { r ->
                    if (!r.isSuccessful) error("HTTP ${r.code}")
                    r.body.string()
                }
                val info = JSONObject(body)
                val latest = info.optInt("versionCode")
                val current = activity.packageManager.getPackageInfo(activity.packageName, 0).longVersionCode
                if (latest > current) {
                    val apk = resolve(url, info.optString("apk", "reelroom.apk"))
                    activity.runOnUiThread { offer(info.optString("versionName"), info.optString("notes"), apk) }
                } else if (manual) {
                    activity.runOnUiThread { Toast.makeText(activity, "You have the latest version", Toast.LENGTH_SHORT).show() }
                }
            } catch (e: Exception) {
                if (manual) activity.runOnUiThread { Toast.makeText(activity, "Couldn't check for updates", Toast.LENGTH_SHORT).show() }
            }
        }
    }

    private fun resolve(base: String, apk: String): String =
        if (apk.startsWith("http")) apk else base.substringBeforeLast('/') + "/" + apk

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
}
