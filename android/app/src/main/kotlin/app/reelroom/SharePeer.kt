package app.reelroom

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.Looper
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.DataChannel
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStreamTrack
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpSender
import org.webrtc.RtpTransceiver
import org.webrtc.ScreenCapturerAndroid
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoTrack
import org.webrtc.audio.JavaAudioDeviceModule
import java.nio.ByteBuffer
import java.util.UUID
import java.util.concurrent.Executors

/** What the web page asked for when the user tapped "Share phone screen". */
data class ShareConfig(
    val roomId: String,
    val name: String,
    val ownerId: String,
    val withVideo: Boolean,
    val supabaseUrl: String,
    val anonKey: String,
    val iceServers: JSONArray,
    /** Room key (base64url, 32 bytes) and its epoch: every signal is encrypted with it. */
    val roomKey: String,
    val epoch: Int,
) {
    /** Never print the key (a data class would put it in logs). */
    override fun toString() = "ShareConfig(roomId=$roomId, epoch=$epoch)"

    companion object {
        /** Throws IllegalArgumentException (readable message) when the page didn't send a usable room key. */
        fun fromJson(o: JSONObject): ShareConfig {
            val key = o.optString("roomKey")
            require(key.isNotEmpty()) { "The page didn't send the room key" }
            require(B64.decode(key)?.size == RoomKey.KEY_BYTES) { "The room key is not valid" }
            require(o.optInt("epoch", 0) >= 1) { "The room key epoch is missing" }
            return parse(o)
        }

        private fun parse(o: JSONObject) = ShareConfig(
            roomId = o.getString("roomId"),
            name = o.optString("name", "Friend"),
            ownerId = o.optString("ownerId"),
            withVideo = o.optBoolean("withVideo", true),
            supabaseUrl = o.getString("supabaseUrl"),
            anonKey = o.getString("anonKey"),
            iceServers = o.optJSONArray("iceServers") ?: JSONArray(),
            roomKey = o.optString("roomKey"),
            epoch = o.optInt("epoch", 0),
        )
    }
}

/**
 * Joins the room as an extra, send-only participant ("<name>'s phone") that carries the phone's screen
 * and app sound. It speaks exactly the same protocol as src/lib/call.ts (perfect negotiation, data channel
 * id 0 for meta, envelope {from,to,data}) inside a secured room: every signal is AES-GCM encrypted with the room
 * key ([SecureChannel]) and only participants that prove they hold the key are connected to.
 * Everything runs on one thread ([exec]).
 */
class SharePeer(
    private val ctx: Context,
    private val cfg: ShareConfig,
    private val projectionData: Intent,
    private val onEvent: (type: String, detail: JSONObject) -> Unit,
) {
    private val exec = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val selfId = UUID.randomUUID().toString()
    private val streamId = UUID.randomUUID().toString()
    private val camId = UUID.randomUUID().toString()
    private val shareAt = System.currentTimeMillis()
    private var metaV = 0
    private var stopped = false

    private var egl: EglBase? = null
    private var factory: PeerConnectionFactory? = null
    private var adm: JavaAudioDeviceModule? = null
    private var capturer: ScreenCapturerAndroid? = null
    private var textureHelper: SurfaceTextureHelper? = null
    private var projection: MediaProjection? = null
    private var playback: PlaybackAudio? = null
    private var videoTrack: VideoTrack? = null
    private var audioTrack: org.webrtc.AudioTrack? = null
    private var realtime: RealtimeClient? = null
    private val peers = HashMap<String, Peer>()
    private val chan = SecureChannel(cfg.roomId, selfId, cfg.epoch, B64.decode(cfg.roomKey) ?: ByteArray(0))
    private val health = KeyHealth()
    private var lastPresence: Map<String, List<JSONObject>> = emptyMap()
    private var lastMembers: Set<String> = emptySet()
    private val future = ArrayDeque<Triple<String, JSONObject, Long>>() // sealed for an epoch we don't have yet
    private val watch = object : Runnable {
        override fun run() {
            exec.execute { checkHealth() }
            if (!stopped) main.postDelayed(this, HEALTH_CHECK_MS)
        }
    }

    private inner class Peer(val id: String) {
        val polite = selfId < id
        lateinit var pc: PeerConnection
        lateinit var dc: DataChannel
        var makingOffer = false
        var ignoreOffer = false
        var gotFirstRemote = false
        var audioSender: RtpSender? = null
        var videoSender: RtpSender? = null
        var meta: JSONObject? = null
        val queue = ArrayDeque<JSONObject>()
        var busy = false
        val pendingIce = mutableListOf<IceCandidate>()
        var restartTimer: Runnable? = null
    }

    // ------------------------------------------------------------------ start / stop

    fun start() = exec.execute {
        try {
            setupMedia()
            realtime = RealtimeClient(
                cfg.supabaseUrl, cfg.anonKey, "reelroom:${cfg.roomId}", selfId,
                chan.presence("${SecureChannel.clean(cfg.name, "Friend").take(16)}'s phone", cfg.ownerId),
                exec,
                object : RealtimeClient.Listener {
                    override fun onPeers(peers: Map<String, List<JSONObject>>) = updatePeers(peers)
                    override fun onSignal(from: String, data: JSONObject) = enqueue(from, data)
                    override fun onStatus(online: Boolean) {
                        onEvent("status", JSONObject().put("online", online))
                    }
                },
            ).also { it.connect() }
            main.postDelayed(watch, HEALTH_CHECK_MS)
            onEvent("started", JSONObject().put("withVideo", cfg.withVideo))
        } catch (e: Exception) {
            Log.e(TAG, "share failed", e)
            onEvent("error", JSONObject().put("message", e.message ?: "Could not start sharing"))
            stopNow()
        }
    }

    fun stop() = exec.execute { stopNow() }

    private fun stopNow() {
        if (stopped) return
        stopped = true
        main.removeCallbacks(watch)
        realtime?.close()
        for (p in peers.values) closePc(p)
        peers.clear()
        try { capturer?.stopCapture() } catch (_: Exception) {}
        capturer?.dispose()
        textureHelper?.dispose()
        playback?.stop()
        projection?.stop()
        videoTrack?.dispose()
        audioTrack?.dispose()
        factory?.dispose()
        adm?.release()
        egl?.release()
        chan.wipe()
        future.clear()
        capturer = null; textureHelper = null; playback = null; projection = null
        videoTrack = null; audioTrack = null; factory = null; adm = null; egl = null
        onEvent("stopped", JSONObject())
        exec.shutdown()
    }

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            // The user stopped sharing from the system UI, or Android revoked it.
            stop()
        }
    }

    private fun setupMedia() {
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(ctx.applicationContext).createInitializationOptions()
        )
        val eglBase = EglBase.create().also { egl = it }

        // WebRTC's audio input is the mic; we swap every 10 ms buffer for the captured app sound.
        val audioModule = JavaAudioDeviceModule.builder(ctx)
            .setUseStereoInput(true)
            .setInputSampleRate(PlaybackAudio.SAMPLE_RATE)
            .setAudioSource(MediaRecorder.AudioSource.MIC)
            .setUseHardwareAcousticEchoCanceler(false)
            .setUseHardwareNoiseSuppressor(false)
            .setAudioRecordDataCallback { _, channels, _, buf: ByteBuffer ->
                val pb = playback
                if (pb != null) pb.fill(buf, channels) else {
                    val z = buf.duplicate(); z.clear(); while (z.hasRemaining()) z.put(0)
                }
            }
            .createAudioDeviceModule()
        audioModule.setSpeakerMute(true) // this participant never plays sound: the web page does
        adm = audioModule

        val f = PeerConnectionFactory.builder()
            .setAudioDeviceModule(audioModule)
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(eglBase.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(eglBase.eglBaseContext))
            .createPeerConnectionFactory()
        factory = f

        if (cfg.withVideo) {
            val cap = ScreenCapturerAndroid(projectionData, projectionCallback)
            val helper = SurfaceTextureHelper.create("ScreenCapture", eglBase.eglBaseContext)
            val source = f.createVideoSource(true)
            cap.initialize(helper, ctx, source.capturerObserver)
            val (w, h) = captureSize()
            cap.startCapture(w, h, FPS)
            capturer = cap
            textureHelper = helper
            projection = cap.mediaProjection
            videoTrack = f.createVideoTrack("screen-video", source)
        } else {
            val mpm = ctx.getSystemService(MediaProjectionManager::class.java)
            projection = mpm.getMediaProjection(Activity.RESULT_OK, projectionData)?.also {
                it.registerCallback(projectionCallback, main)
            } ?: error("Screen sharing permission expired")
        }

        playback = projection?.let { PlaybackAudio(it) }

        // Music, not speech: no echo cancelling / noise suppression on the app sound.
        val constraints = MediaConstraints().apply {
            for (k in listOf("googEchoCancellation", "googAutoGainControl", "googNoiseSuppression", "googHighpassFilter")) {
                mandatory.add(MediaConstraints.KeyValuePair(k, "false"))
            }
        }
        audioTrack = f.createAudioTrack("screen-audio", f.createAudioSource(constraints))
    }

    private fun captureSize(): Pair<Int, Int> {
        val m = ctx.resources.displayMetrics
        val w = m.widthPixels
        val h = m.heightPixels
        val scale = minOf(1.0, MAX_LONG / maxOf(w, h).toDouble(), MAX_SHORT / minOf(w, h).toDouble())
        // Encoders like even sizes.
        return Pair(((w * scale).toInt() / 2) * 2, ((h * scale).toInt() / 2) * 2)
    }

    // ------------------------------------------------------------------ peers

    private fun updatePeers(list: Map<String, List<JSONObject>>) {
        if (stopped) return
        lastPresence = list
        // Only people who prove they hold the room key are participants; everyone else is a stranger.
        val members = HashMap<String, SecureChannel.Member>()
        for ((id, metas) in list) chan.classify(id, metas)?.let { members[id] = it }
        lastMembers = members.keys.toSet()
        health.observe(lastMembers, list.keys.filter { !chan.isRemoved(it) }.toSet())
        // Talk to real participants only: skip other phones' share peers, and our own owner (it already sees this phone).
        val wanted = members.filter { (id, m) -> !m.screenOnly && id != cfg.ownerId }
        for (id in wanted.keys) if (!peers.containsKey(id)) addPeer(id)
        for (id in peers.keys.toList()) if (id !in wanted) peers.remove(id)?.let { closePc(it) }
    }

    private fun addPeer(id: String): Peer {
        val p = Peer(id)
        peers[id] = p
        setupPc(p)
        return p
    }

    private fun iceServers(): List<PeerConnection.IceServer> {
        val out = mutableListOf<PeerConnection.IceServer>()
        for (i in 0 until cfg.iceServers.length()) {
            val s = cfg.iceServers.optJSONObject(i) ?: continue
            val urls = s.opt("urls")
            val list = when (urls) {
                is JSONArray -> (0 until urls.length()).map { urls.getString(it) }
                is String -> listOf(urls)
                else -> emptyList()
            }
            if (list.isEmpty()) continue
            val b = PeerConnection.IceServer.builder(list)
            if (s.has("username")) b.setUsername(s.optString("username"))
            if (s.has("credential")) b.setPassword(s.optString("credential"))
            out += b.createIceServer()
        }
        if (out.isEmpty()) out += PeerConnection.IceServer.builder("stun:stun.l.google.com:19302").createIceServer()
        return out
    }

    private fun setupPc(p: Peer) {
        val f = factory ?: return
        val config = PeerConnection.RTCConfiguration(iceServers()).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
            rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
        }
        val pc = f.createPeerConnection(config, object : PeerConnection.Observer {
            override fun onSignalingChange(s: PeerConnection.SignalingState) {}
            override fun onIceConnectionChange(s: PeerConnection.IceConnectionState) {}
            override fun onIceConnectionReceivingChange(b: Boolean) {}
            override fun onIceGatheringChange(s: PeerConnection.IceGatheringState) {}
            override fun onIceCandidatesRemoved(c: Array<out IceCandidate>) {}
            override fun onAddStream(s: org.webrtc.MediaStream) {}
            override fun onRemoveStream(s: org.webrtc.MediaStream) {}
            override fun onDataChannel(d: DataChannel) {}
            override fun onIceCandidate(c: IceCandidate) = exec.execute {
                send(p, JSONObject().put("t", "ice").put("ice", JSONObject()
                    .put("candidate", c.sdp).put("sdpMid", c.sdpMid).put("sdpMLineIndex", c.sdpMLineIndex)))
            }
            override fun onRenegotiationNeeded() = exec.execute { negotiate(p) }
            override fun onConnectionChange(s: PeerConnection.PeerConnectionState) = exec.execute { onConnection(p, s) }
        }) ?: return
        p.pc = pc

        p.dc = pc.createDataChannel("meta", DataChannel.Init().apply { negotiated = true; id = 0 })
        p.dc.registerObserver(object : DataChannel.Observer {
            override fun onBufferedAmountChange(l: Long) {}
            override fun onStateChange() = exec.execute {
                if (!stopped && p.dc.state() == DataChannel.State.OPEN) sendMeta(p)
            }
            override fun onMessage(buffer: DataChannel.Buffer) {
                val bytes = ByteArray(buffer.data.remaining()).also { buffer.data.get(it) }
                val text = String(bytes, Charsets.UTF_8)
                exec.execute { JSONObject(text).optJSONObject("meta")?.let { handleMeta(p, it) } }
            }
        })

        audioTrack?.let { p.audioSender = pc.addTrack(it, listOf(streamId)) }
        videoTrack?.let { p.videoSender = pc.addTrack(it, listOf(streamId)) }
    }

    private fun onConnection(p: Peer, s: PeerConnection.PeerConnectionState) {
        if (stopped || peers[p.id] !== p) return
        when (s) {
            PeerConnection.PeerConnectionState.CONNECTED -> {
                p.restartTimer?.let { main.removeCallbacks(it) }
                applyEncodings(p)
                sendMeta(p)
            }
            PeerConnection.PeerConnectionState.DISCONNECTED -> {
                val r = Runnable { exec.execute { if (p.pc.connectionState() != PeerConnection.PeerConnectionState.CONNECTED) p.pc.restartIce() } }
                p.restartTimer = r
                main.postDelayed(r, 5000)
            }
            PeerConnection.PeerConnectionState.FAILED -> p.pc.restartIce()
            else -> {}
        }
    }

    private fun closePc(p: Peer) {
        p.restartTimer?.let { main.removeCallbacks(it) }
        try { p.dc.unregisterObserver(); p.dc.close() } catch (_: Exception) {}
        try { p.pc.close() } catch (_: Exception) {}
    }

    private fun resetPeer(p: Peer, tellThem: Boolean) {
        closePc(p)
        if (tellThem) send(p, JSONObject().put("t", "reset"))
        val fresh = Peer(p.id)
        peers[p.id] = fresh
        setupPc(fresh)
    }

    // ------------------------------------------------------------------ signaling

    private fun send(p: Peer, data: JSONObject) {
        if (stopped || !chan.ready) return
        realtime?.send(p.id, chan.seal(p.id, data))
    }

    // ------------------------------------------------------------------ room key

    /** The page rotated the room key (host removed someone). `{epoch, key, rm?: [presence keys]}`. Old/bad ones are ignored. */
    fun updateKey(o: JSONObject) = exec.execute {
        if (stopped) return@execute
        val epoch = SecureChannel.intOf(o.opt("epoch")) ?: return@execute
        val raw = (o.opt("key") as? String)?.let { B64.decode(it) } ?: return@execute
        val rm = o.optJSONArray("rm")?.let { a -> (0 until a.length()).mapNotNull { a.optString(it).ifEmpty { null } } } ?: emptyList()
        if (!chan.update(epoch, raw, rm, lastMembers)) return@execute
        Log.i(TAG, "room key rotated to epoch ${chan.epoch}")
        // Show the new proof, re-check who is still in, then replay anything that was sealed for the new epoch early.
        realtime?.track(chan.presence("${SecureChannel.clean(cfg.name, "Friend").take(16)}'s phone", cfg.ownerId))
        updatePeers(lastPresence)
        val early = future.toList()
        future.clear()
        for ((from, d, _) in early) enqueue(from, d)
    }

    /** Gives up (with a clear message) if the room moved on to a key we never received. */
    private fun checkHealth() {
        if (stopped || !health.failed()) return
        Log.w(TAG, "room key out of date, stopping the share")
        onEvent("error", JSONObject().put("message",
            "Phone sharing stopped: the room's security key changed and this phone didn't get the new one. Tap share to start again."))
        stopNow()
    }

    private fun sdpJson(d: SessionDescription) =
        JSONObject().put("t", "sdp").put("sdp", JSONObject().put("type", d.type.canonicalForm()).put("sdp", d.description))

    private fun negotiate(p: Peer) {
        if (stopped || peers[p.id] !== p) return
        // Same rule as the web app: the polite side waits for the first offer (avoids start-up glare).
        if (p.polite && !p.gotFirstRemote) return
        if (p.pc.signalingState() != PeerConnection.SignalingState.STABLE) return
        p.makingOffer = true
        p.pc.setLocalDescription(object : SimpleSdp() {
            override fun onSetSuccess() = exec.execute {
                p.makingOffer = false
                p.pc.localDescription?.let { send(p, sdpJson(it)) }
            }
            override fun onSetFailure(error: String?) = exec.execute {
                p.makingOffer = false
                Log.w(TAG, "offer failed: $error")
            }
        })
    }

    private fun enqueue(from: String, data: JSONObject) {
        if (stopped) return
        if (chan.isAhead(data)) {
            // Sealed for a newer epoch: the new key may still be on its way. Keep it a few seconds.
            val now = System.currentTimeMillis()
            while (future.isNotEmpty() && now - future.first().third > FUTURE_MS) future.removeFirst()
            if (future.size < 40) future.addLast(Triple(from, data, now))
            return
        }
        val p = peers[from] ?: return // only talk to verified participants from presence
        val msg = chan.open(from, data) ?: return // wrong key or tampered: dropped silently
        p.queue.addLast(msg)
        pump(p)
    }

    private fun pump(p: Peer) {
        if (p.busy) return
        val msg = p.queue.removeFirstOrNull() ?: return
        p.busy = true
        handle(p, msg) {
            exec.execute {
                p.busy = false
                val current = peers[p.id]
                if (current != null) pump(current)
            }
        }
    }

    private fun handle(p: Peer, msg: JSONObject, done: () -> Unit) {
        when (msg.optString("t")) {
            "sdp" -> handleSdp(p, msg.getJSONObject("sdp"), done)
            "ice" -> {
                val o = msg.getJSONObject("ice")
                val c = IceCandidate(o.optString("sdpMid"), o.optInt("sdpMLineIndex"), o.optString("candidate"))
                if (p.pc.remoteDescription == null) p.pendingIce += c
                else if (o.optString("candidate").isNotEmpty()) p.pc.addIceCandidate(c)
                done()
            }
            "meta" -> { msg.optJSONObject("meta")?.let { handleMeta(p, it) }; done() }
            "reset" -> { resetPeer(p, false); done() }
            else -> done()
        }
    }

    private fun handleSdp(p: Peer, o: JSONObject, done: () -> Unit) {
        val type = SessionDescription.Type.fromCanonicalForm(o.getString("type"))
        val desc = SessionDescription(type, o.getString("sdp"))
        val collision = type == SessionDescription.Type.OFFER &&
            (p.makingOffer || p.pc.signalingState() != PeerConnection.SignalingState.STABLE)
        p.ignoreOffer = !p.polite && collision
        if (p.ignoreOffer) return done()

        p.pc.setRemoteDescription(object : SimpleSdp() {
            override fun onSetSuccess() = exec.execute {
                p.gotFirstRemote = true
                for (c in p.pendingIce) p.pc.addIceCandidate(c)
                p.pendingIce.clear()
                if (type != SessionDescription.Type.OFFER) {
                    applyEncodings(p)
                    return@execute done()
                }
                sendOnly(p)
                p.pc.setLocalDescription(object : SimpleSdp() {
                    override fun onSetSuccess() = exec.execute {
                        p.pc.localDescription?.let { send(p, sdpJson(it)) }
                        applyEncodings(p)
                        // Our tracks may not have fitted into their offer: offer them ourselves now.
                        if (p.pc.transceivers.any { it.sender.track() != null && it.mid == null }) {
                            exec.execute { negotiate(p) }
                        }
                        done()
                    }
                    override fun onSetFailure(error: String?) = exec.execute { Log.w(TAG, "answer failed: $error"); done() }
                })
            }
            override fun onSetFailure(error: String?) = exec.execute {
                Log.w(TAG, "remote description failed: $error")
                resetPeer(p, true)
                done()
            }
        }, desc)
    }

    /** We only send. Decline their camera/mic so no data is wasted on this participant. */
    private fun sendOnly(p: Peer) {
        for (t in p.pc.transceivers) {
            if (t.isStopped) continue
            val mine = t.sender.track() != null
            val dir = if (mine) RtpTransceiver.RtpTransceiverDirection.SEND_ONLY else RtpTransceiver.RtpTransceiverDirection.INACTIVE
            if (t.direction != dir) t.setDirection(dir)
        }
    }

    // ------------------------------------------------------------------ meta

    private fun myMeta() = JSONObject()
        .put("v", ++metaV)
        .put("name", cfg.name)
        .put("camOn", false)
        .put("micOn", false)
        .put("sharing", true)
        .put("shareAt", shareAt)
        .put("interrupted", false)
        .put("sharingAudioOnly", !cfg.withVideo)
        .put("noVideo", true)
        .put("hidden", false)
        .put("camId", camId)
        .put("screenId", streamId)
        .put("screenOnly", true)
        .put("owner", cfg.ownerId)

    private fun sendMeta(p: Peer) {
        val meta = myMeta()
        if (p.dc.state() == DataChannel.State.OPEN) {
            val bytes = JSONObject().put("meta", meta).toString().toByteArray(Charsets.UTF_8)
            p.dc.send(DataChannel.Buffer(ByteBuffer.wrap(bytes), false))
        } else {
            send(p, JSONObject().put("t", "meta").put("meta", meta))
        }
    }

    private fun handleMeta(p: Peer, meta: JSONObject) {
        val old = p.meta
        if (old != null && meta.optInt("v") <= old.optInt("v") && meta.optString("camId") == old.optString("camId")) return
        p.meta = meta
        // Newest share wins, same as the web app.
        if (meta.optBoolean("sharing") && meta.optLong("shareAt") > shareAt) {
            onEvent("replaced", JSONObject().put("by", meta.optString("name")))
            stopNow()
            return
        }
        // They can't see video right now (app in background, or listen mode): stop sending them video.
        val noVideo = meta.optBoolean("hidden") || meta.optBoolean("noVideo")
        p.videoSender?.let { s ->
            val want: MediaStreamTrack? = if (noVideo) null else videoTrack
            if (s.track() !== want) s.setTrack(want, false)
        }
    }

    private fun applyEncodings(p: Peer) {
        p.videoSender?.let { s ->
            val params = s.parameters
            if (params.encodings.isNotEmpty()) {
                params.encodings[0].maxBitrateBps = VIDEO_BITRATE
                params.encodings[0].maxFramerate = FPS
                params.degradationPreference = org.webrtc.RtpParameters.DegradationPreference.MAINTAIN_FRAMERATE
                s.parameters = params
            }
        }
        p.audioSender?.let { s ->
            val params = s.parameters
            if (params.encodings.isNotEmpty()) {
                params.encodings[0].maxBitrateBps = AUDIO_BITRATE
                s.parameters = params
            }
        }
    }

    private open class SimpleSdp : SdpObserver {
        override fun onCreateSuccess(d: SessionDescription?) {}
        override fun onSetSuccess() {}
        override fun onCreateFailure(error: String?) {}
        override fun onSetFailure(error: String?) {}
    }

    companion object {
        private const val TAG = "ReelRoomShare"
        private const val FPS = 24
        private const val MAX_LONG = 1280
        private const val MAX_SHORT = 720
        private const val VIDEO_BITRATE = 1_500_000
        private const val AUDIO_BITRATE = 96_000
        private const val HEALTH_CHECK_MS = 5_000L
        private const val FUTURE_MS = 8_000L
    }
}
