package app.reelroom

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import org.json.JSONObject

/** The ReelRoom website in a WebView, plus the native extras the website can't do on Android. */
class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    /** Address of the website: your own override, else the one from site.json, else the build's fallback. */
    private var siteUrl: String = ""
    private var pendingLink: Uri? = null
    private var loadFailed = false
    private var pendingWebPermission: PermissionRequest? = null
    private var pendingShare: JSONObject? = null

    private val prefs by lazy { getSharedPreferences("reelroom", MODE_PRIVATE) }
    private val updater by lazy { Updater(this) }

    private val askPermissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        pendingWebPermission?.let { grantWebPermission(it) }
        pendingWebPermission = null
        pendingShare?.let { if (granted(Manifest.permission.RECORD_AUDIO)) askScreenCapture() else shareFailed("Microphone permission is needed to share sound") }
    }

    private val screenCapture = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val cfg = pendingShare
        pendingShare = null
        if (result.resultCode == RESULT_OK && result.data != null && cfg != null) {
            CallService.send(this, CallService.ACTION_SHARE) {
                putExtra(CallService.EXTRA_DATA, result.data)
                putExtra(CallService.EXTRA_CONFIG, cfg.toString())
            }
        } else {
            dispatch("cancelled", JSONObject())
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        siteUrl = prefs.getString("siteUrl", null) ?: prefs.getString("remoteSiteUrl", null) ?: BuildConfig.SITE_URL
        pendingLink = intent?.data

        web = WebView(this).apply {
            layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            setBackgroundColor(0xFF0E0F13.toInt())
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (sameSite(request.url)) return false
                    // Other sites (Instagram, YouTube links...) open in their own app or the browser.
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW, request.url)) }
                    return true
                }

                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                    if (request.isForMainFrame) {
                        loadFailed = true
                        refreshSiteAddress() // the website may have moved: try the newest address first
                        showSettings("Couldn't open $siteUrl (${error.description}).")
                    }
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) = runOnUiThread { onWebPermission(request) }
            }
            addJavascriptInterface(Bridge(), "ReelRoomAndroid")
        }
        setContentView(web)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else moveTaskToBack(true) // keep the call alive
            }
        })

        ShareBus.listener = { type, detail -> runOnUiThread { dispatch(type, detail) } }

        if (Build.VERSION.SDK_INT >= 33 && !granted(Manifest.permission.POST_NOTIFICATIONS)) {
            askPermissions.launch(arrayOf(Manifest.permission.POST_NOTIFICATIONS))
        }

        if (siteUrl.isNotEmpty()) openSite(siteUrl) // known address: open at once, refresh it in the background
        refreshSiteAddress()
        updater.check()
    }

    // ------------------------------------------------------------------ website address

    private fun hasManualAddress() = prefs.getString("siteUrl", null) != null

    private fun openSite(url: String) {
        siteUrl = url
        loadFailed = false
        val link = pendingLink?.takeIf { sameSite(it) }
        pendingLink = null
        web.loadUrl(link?.toString() ?: url)
    }

    /** Reads the current address from site.json. Used for the next start, or now if there's nothing to show yet. */
    private fun refreshSiteAddress() {
        if (hasManualAddress()) return // an address you typed yourself always wins
        Thread {
            val fresh = SiteConfig.fetch()
            runOnUiThread {
                if (isFinishing) return@runOnUiThread
                if (fresh != null) {
                    prefs.edit().putString("remoteSiteUrl", fresh).apply()
                    if (siteUrl.isEmpty() || (loadFailed && fresh != siteUrl)) openSite(fresh)
                } else if (siteUrl.isEmpty()) {
                    showNotReady()
                }
            }
        }.start()
    }

    private fun showNotReady() {
        if (isFinishing) return
        AlertDialog.Builder(this)
            .setTitle("ReelRoom isn't ready yet")
            .setMessage("The ReelRoom website address hasn't been published yet, or you're offline. Try again in a moment.")
            .setCancelable(false)
            .setPositiveButton("Try again") { _, _ -> refreshSiteAddress() }
            .setNeutralButton("Enter address") { _, _ -> showSettings() }
            .setNegativeButton("Close") { _, _ -> finish() }
            .show()
    }

    override fun onResume() {
        super.onResume()
        updater.resumePending()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.data?.takeIf { sameSite(it) }?.let { web.loadUrl(it.toString()) }
            ?: run { pendingLink = intent.data }
    }

    override fun onDestroy() {
        ShareBus.listener = null
        web.destroy()
        super.onDestroy()
    }

    // ------------------------------------------------------------------ helpers

    private fun granted(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED

    private fun origin(u: Uri) = "${u.scheme}://${u.authority}"
    private fun sameSite(u: Uri) = origin(u) == origin(Uri.parse(siteUrl))
    private fun pageIsOurs(): Boolean = web.url?.let { sameSite(Uri.parse(it)) } == true

    /** Sends an event to the web page: window 'reelroom-android' CustomEvent. */
    private fun dispatch(type: String, detail: JSONObject) {
        val payload = JSONObject(detail.toString()).put("type", type)
        web.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('reelroom-android',{detail:$payload}))", null
        )
    }

    private fun shareFailed(message: String) = dispatch("error", JSONObject().put("message", message))

    // ------------------------------------------------------------------ camera & mic for the page

    private fun onWebPermission(request: PermissionRequest) {
        if (!sameSite(request.origin)) return request.deny()
        val needed = mutableListOf<String>()
        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE in request.resources && !granted(Manifest.permission.CAMERA)) needed += Manifest.permission.CAMERA
        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE in request.resources && !granted(Manifest.permission.RECORD_AUDIO)) needed += Manifest.permission.RECORD_AUDIO
        if (needed.isEmpty()) return grantWebPermission(request)
        pendingWebPermission = request
        askPermissions.launch(needed.toTypedArray())
    }

    private fun grantWebPermission(request: PermissionRequest) {
        val ok = request.resources.filter {
            (it == PermissionRequest.RESOURCE_VIDEO_CAPTURE && granted(Manifest.permission.CAMERA)) ||
                (it == PermissionRequest.RESOURCE_AUDIO_CAPTURE && granted(Manifest.permission.RECORD_AUDIO))
        }
        if (ok.isEmpty()) request.deny() else request.grant(ok.toTypedArray())
    }

    // ------------------------------------------------------------------ screen sharing

    private fun startShare(cfg: JSONObject) {
        // Check the room key first: no point asking for permissions if the page didn't send a usable one.
        try { ShareConfig.fromJson(cfg) } catch (e: Exception) {
            return shareFailed(
                if (e is IllegalArgumentException) "Phone sharing needs the room key: ${e.message}. Reload the page." else "Couldn't start sharing"
            )
        }
        pendingShare = cfg
        if (!granted(Manifest.permission.RECORD_AUDIO)) {
            askPermissions.launch(arrayOf(Manifest.permission.RECORD_AUDIO))
        } else {
            askScreenCapture()
        }
    }

    private fun askScreenCapture() {
        val mpm = getSystemService(MediaProjectionManager::class.java)
        screenCapture.launch(mpm.createScreenCaptureIntent())
    }

    // ------------------------------------------------------------------ settings

    private fun showSettings(message: String? = null) {
        if (isFinishing) return
        val input = EditText(this).apply { setText(siteUrl); setSingleLine() }
        AlertDialog.Builder(this)
            .setTitle("ReelRoom website")
            .setMessage((message?.let { "$it\n\n" } ?: "") + "Address of your ReelRoom website (leave empty to use the automatic address):")
            .setView(input)
            .setPositiveButton("Open") { _, _ ->
                val typed = input.text.toString().trim()
                if (typed.isEmpty()) {
                    // Empty: go back to the automatic address.
                    prefs.edit().remove("siteUrl").apply()
                    siteUrl = prefs.getString("remoteSiteUrl", null) ?: BuildConfig.SITE_URL
                    if (siteUrl.isNotEmpty()) openSite(siteUrl)
                    refreshSiteAddress()
                } else {
                    val url = SiteConfig.validate(typed)
                    if (url != null) {
                        prefs.edit().putString("siteUrl", url).apply()
                        openSite(url)
                    }
                }
            }
            .setNeutralButton("Check for updates") { _, _ -> updater.check(manual = true) }
            .setNegativeButton("Cancel", null)
            .show()
    }

    // ------------------------------------------------------------------ bridge for the web page

    inner class Bridge {
        @JavascriptInterface fun available(): Boolean = true

        @JavascriptInterface fun appVersion(): String = BuildConfig.VERSION_NAME

        @JavascriptInterface fun isSharing(): Boolean = ShareBus.sharing

        @JavascriptInterface fun startShare(json: String) = runOnUiThread {
            if (!pageIsOurs()) return@runOnUiThread
            try { startShare(JSONObject(json)) } catch (e: Exception) { shareFailed("Couldn't start sharing") }
        }

        /** The host rotated the room key (someone was removed): `{epoch, key, rm?}`. Old or invalid ones are ignored. */
        @JavascriptInterface fun updateKey(json: String) = runOnUiThread {
            if (!pageIsOurs()) return@runOnUiThread
            try { ShareBus.keySink?.invoke(JSONObject(json)) } catch (_: Exception) {}
        }

        @JavascriptInterface fun stopShare() = runOnUiThread {
            if (pageIsOurs()) CallService.send(this@MainActivity, CallService.ACTION_STOP_SHARE)
        }

        /** The page joined or left a room: keep the app alive in the background while in one. */
        @JavascriptInterface fun setInRoom(inRoom: Boolean) = runOnUiThread {
            if (!pageIsOurs()) return@runOnUiThread
            CallService.send(this@MainActivity, if (inRoom) CallService.ACTION_ROOM else CallService.ACTION_LEAVE)
        }

        @JavascriptInterface fun openSettings() = runOnUiThread { if (pageIsOurs()) showSettings() }
    }
}
