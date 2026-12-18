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
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject
import kotlin.concurrent.thread

/** The ReelRoom website in a WebView, plus the native extras the website can't do on Android. */
class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    /** Address of the website: your own override, else the one from site.json, else the build's fallback. */
    private var siteUrl: String = ""
    private var pendingLink: Uri? = null
    private var loadFailed = false
    private var pendingWebPermission: PermissionRequest? = null
    private var pendingShare: JSONObject? = null
    /** What the page shows full screen (movie mode's "Full screen"), laid over the WebView. */
    private var fullScreenView: View? = null
    private var fullScreenDone: WebChromeClient.CustomViewCallback? = null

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

                // element.requestFullscreen(): without these the WebView ignores it.
                override fun onShowCustomView(view: View, callback: WebChromeClient.CustomViewCallback) = enterFullScreen(view, callback)
                override fun onHideCustomView() = exitFullScreen()
            }
            addJavascriptInterface(Bridge(), "ReelRoomAndroid")
        }
        setContentView(web)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                when {
                    fullScreenView != null -> exitFullScreen()
                    web.canGoBack() -> web.goBack()
                    else -> moveTaskToBack(true) // keep the call alive
                }
            }
        })

        ShareBus.listener = { type, detail ->
            runOnUiThread {
                if (type == "leave") keepScreenOn(false) // "Leave" in the notification
                dispatch(type, detail)
            }
        }

        if (Build.VERSION.SDK_INT >= 33 && !granted(Manifest.permission.POST_NOTIFICATIONS)) {
            askPermissions.launch(arrayOf(Manifest.permission.POST_NOTIFICATIONS))
        }

        if (siteUrl.isNotEmpty()) openSite(siteUrl) // known address: open at once, refresh it in the background
        refreshSiteAddress()
        updater.check(manual = fromUpdateNotification(intent))
        UpdateWorker.schedule(this)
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

    override fun onStart() {
        super.onStart()
        visible = true
    }

    override fun onResume() {
        super.onResume()
        updater.resumePending()
        updater.checkIfDue()
    }

    override fun onStop() {
        visible = false
        super.onStop()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (fromUpdateNotification(intent)) updater.check(manual = true)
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

    private fun toast(message: String) = Toast.makeText(this, message, Toast.LENGTH_SHORT).show()

    /** Opened by tapping "Update available" (not reopened later from the recent apps list). */
    private fun fromUpdateNotification(i: Intent?) = i != null &&
        i.getBooleanExtra(UpdateWorker.EXTRA_SHOW_UPDATE, false) &&
        (i.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0

    /** In a call the screen stays on, like in Chrome (the WebView has no Screen Wake Lock API). */
    private fun keepScreenOn(on: Boolean) =
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

    // ------------------------------------------------------------------ full screen for the page

    private fun enterFullScreen(view: View, done: WebChromeClient.CustomViewCallback) {
        if (fullScreenView != null) return done.onCustomViewHidden()
        fullScreenView = view
        fullScreenDone = done
        (window.decorView as ViewGroup).addView(
            view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
        )
        WindowCompat.getInsetsController(window, window.decorView).apply {
            // Immersive and sticky: a swipe shows the bars for a moment, then they hide again.
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(WindowInsetsCompat.Type.systemBars())
        }
    }

    /** Back press, or the page left full screen. Tells the page too (its fullscreenchange fires). */
    private fun exitFullScreen() {
        val view = fullScreenView ?: return
        fullScreenView = null
        (window.decorView as ViewGroup).removeView(view)
        WindowCompat.getInsetsController(window, window.decorView).show(WindowInsetsCompat.Type.systemBars())
        fullScreenDone?.onCustomViewHidden()
        fullScreenDone = null
    }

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

        @JavascriptInterface fun appVersionCode(): Int = BuildConfig.VERSION_CODE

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
            keepScreenOn(inRoom)
            CallService.send(this@MainActivity, if (inRoom) CallService.ACTION_ROOM else CallService.ACTION_LEAVE)
        }

        @JavascriptInterface fun openSettings() = runOnUiThread { if (pageIsOurs()) showSettings() }

        /** Same as Settings → "Check for updates". */
        @JavascriptInterface fun checkForUpdate() = runOnUiThread { if (pageIsOurs()) updater.check(manual = true) }

        /** Saves a `data:image/png;base64,…` (or jpeg) picture to the gallery, in Pictures/ReelRoom. Up to 15 MB. */
        @JavascriptInterface fun saveImage(dataUrl: String, fileName: String) = runOnUiThread {
            if (!pageIsOurs()) return@runOnUiThread
            thread(name = "save-image") { // decoding a big picture takes a moment: not on the page's thread
                val ok = ImageSaver.parse(dataUrl, fileName)?.let { ImageSaver.save(applicationContext, it) } == true
                runOnUiThread { toast(if (ok) "Saved to Photos" else "Couldn't save") }
            }
        }

        /** Android's share sheet (WhatsApp, Messages…): the WebView has no navigator.share. */
        @JavascriptInterface fun shareText(text: String, url: String) = runOnUiThread {
            if (!pageIsOurs()) return@runOnUiThread
            val t = text.trim()
            val u = url.trim()
            val message = (if (u.isEmpty() || t.contains(u)) t else if (t.isEmpty()) u else "$t\n$u").take(4000)
            if (message.isEmpty()) return@runOnUiThread
            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, message)
            runCatching { startActivity(Intent.createChooser(send, null)) }
        }
    }

    companion object {
        /** True while the app is on screen: the background update check then leaves it to the dialog. */
        @Volatile var visible = false
            private set
    }
}
