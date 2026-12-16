package app.reelroom

import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.net.URI
import java.util.concurrent.TimeUnit

/**
 * Where the ReelRoom website lives. The address is not built into the app: it is read at launch from a tiny
 * `site.json` ({"siteUrl": "https://..."}) in the public releases repo, so the website can move or be
 * deployed after the app is released. The last good address is remembered for offline starts.
 */
object SiteConfig {
    private val http = OkHttpClient.Builder().callTimeout(6, TimeUnit.SECONDS).build()

    /** Addresses we accept: https anywhere, plain http only for local testing. Origin only, no credentials. */
    fun validate(raw: String): String? {
        val u = raw.trim().trimEnd('/')
        if (u.isEmpty() || u.length > 200) return null
        val uri = try { URI(u) } catch (_: Exception) { return null }
        val host = uri.host?.lowercase() ?: return null
        if (uri.userInfo != null || uri.query != null || uri.fragment != null) return null
        if (!(uri.path.isNullOrEmpty() || uri.path == "/")) return null
        val local = host == "localhost" || host == "127.0.0.1" || host == "10.0.2.2"
        return when (uri.scheme?.lowercase()) {
            "https" -> if (host.contains('.') || local) u else null
            "http" -> if (local) u else null
            else -> null
        }
    }

    /** Reads `siteUrl` from the JSON body of site.json. */
    fun parse(body: String): String? = try {
        validate(JSONObject(body).optString("siteUrl"))
    } catch (_: Exception) {
        null
    }

    /** Fetches the current address, or null when offline, missing or invalid. Call off the main thread. */
    fun fetch(url: String = BuildConfig.SITE_CONFIG_URL): String? = try {
        http.newCall(Request.Builder().url(url).header("Cache-Control", "no-cache").build()).execute().use { r ->
            if (r.isSuccessful) parse(r.body.string()) else null
        }
    } catch (_: Exception) {
        null
    }
}
