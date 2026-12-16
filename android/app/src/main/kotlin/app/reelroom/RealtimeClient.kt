package app.reelroom

import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * Minimal Supabase Realtime client (Phoenix protocol, vsn 1.0.0): one channel with Broadcast + Presence.
 * Carries only the small "how do I reach you" messages. Video and sound go peer-to-peer.
 * All callbacks run on [exec].
 */
class RealtimeClient(
    supabaseUrl: String,
    private val anonKey: String,
    channelName: String,
    private val selfKey: String,
    presence: JSONObject,
    private val exec: java.util.concurrent.ExecutorService,
    private val listener: Listener,
) {
    interface Listener {
        /** Everyone else in the room: presence key -> all of their presence payloads (untrusted until verified). */
        fun onPeers(peers: Map<String, List<JSONObject>>)
        fun onSignal(from: String, data: JSONObject)
        fun onStatus(online: Boolean)
    }

    private val topic = "realtime:$channelName"
    private val url = supabaseUrl.trimEnd('/')
        .replaceFirst("https://", "wss://")
        .replaceFirst("http://", "ws://") + "/realtime/v1/websocket?apikey=$anonKey&vsn=1.0.0"
    private val http = OkHttpClient.Builder().readTimeout(0, TimeUnit.MILLISECONDS).build()
    private val timer = Executors.newSingleThreadScheduledExecutor()
    private var ws: WebSocket? = null
    private var ref = 0
    private var joinRef: String? = null
    private var heartbeat: ScheduledFuture<*>? = null
    private var closed = false
    private var retries = 0
    private var presence = presence // what we currently show; re-sent after every (re)join
    private val state = HashMap<String, MutableList<JSONObject>>() // presence: key -> metas

    fun connect() {
        if (closed) return
        ws = http.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = exec.execute {
                if (webSocket !== ws) return@execute
                retries = 0
                join()
                heartbeat?.cancel(false)
                heartbeat = timer.scheduleWithFixedDelay({
                    exec.execute { push("phoenix", "heartbeat", JSONObject()) }
                }, 25, 25, TimeUnit.SECONDS)
            }

            override fun onMessage(webSocket: WebSocket, text: String) = exec.execute { handle(text) }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = exec.execute {
                Log.w(TAG, "realtime failure: ${t.message}")
                if (webSocket === ws) reconnect()
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = exec.execute {
                if (webSocket === ws) reconnect()
            }
        })
    }

    private fun reconnect() {
        ws = null
        heartbeat?.cancel(false)
        listener.onStatus(false)
        if (closed) return
        val delay = minOf(30_000L, 1000L shl minOf(retries++, 5))
        timer.schedule({ exec.execute { connect() } }, delay, TimeUnit.MILLISECONDS)
    }

    private fun nextRef() = (++ref).toString()

    private fun push(topic: String, event: String, payload: JSONObject, msgRef: String = nextRef()) {
        val msg = JSONObject()
            .put("topic", topic)
            .put("event", event)
            .put("payload", payload)
            .put("ref", msgRef)
        if (topic == this.topic) msg.put("join_ref", joinRef)
        ws?.send(msg.toString())
    }

    private fun join() {
        val r = nextRef()
        joinRef = r
        val config = JSONObject()
            .put("broadcast", JSONObject().put("self", false).put("ack", false))
            .put("presence", JSONObject().put("key", selfKey).put("enabled", true))
            .put("postgres_changes", JSONArray())
            .put("private", false)
        push(topic, "phx_join", JSONObject().put("config", config).put("access_token", anonKey), r)
    }

    private fun handle(text: String) {
        val msg = try { JSONObject(text) } catch (e: Exception) { return }
        if (msg.optString("topic") != topic) return
        val payload = msg.optJSONObject("payload") ?: JSONObject()
        when (msg.optString("event")) {
            "phx_reply" -> if (msg.optString("ref") == joinRef && payload.optString("status") == "ok") {
                listener.onStatus(true)
                pushPresence()
            }
            "presence_state" -> {
                state.clear()
                for (key in payload.keys()) state[key] = metas(payload.getJSONObject(key))
                emitPeers()
            }
            "presence_diff" -> {
                payload.optJSONObject("leaves")?.let { leaves ->
                    for (key in leaves.keys()) {
                        val gone = metas(leaves.getJSONObject(key)).map { it.optString("phx_ref") }.toSet()
                        state[key]?.removeAll { it.optString("phx_ref") in gone }
                        if (state[key].isNullOrEmpty()) state.remove(key)
                    }
                }
                payload.optJSONObject("joins")?.let { joins ->
                    for (key in joins.keys()) {
                        val list = state.getOrPut(key) { mutableListOf() }
                        val have = list.map { it.optString("phx_ref") }.toSet()
                        list += metas(joins.getJSONObject(key)).filter { it.optString("phx_ref") !in have }
                    }
                }
                emitPeers()
            }
            "broadcast" -> if (payload.optString("event") == "signal") {
                val env = payload.optJSONObject("payload") ?: return
                if (env.optString("to") == selfKey) {
                    listener.onSignal(env.optString("from"), env.optJSONObject("data") ?: return)
                }
            }
            "phx_error", "phx_close" -> {
                ws?.cancel()
                reconnect()
            }
        }
    }

    private fun metas(o: JSONObject): MutableList<JSONObject> {
        val arr = o.optJSONArray("metas") ?: return mutableListOf()
        return (0 until arr.length()).map { arr.getJSONObject(it) }.toMutableList()
    }

    private fun emitPeers() {
        listener.onPeers(state.filterKeys { it != selfKey }.mapValues { it.value.toList() })
    }

    /** Replaces what everyone sees about us (the room key rotated, so the proof in it changes). */
    fun track(payload: JSONObject) {
        presence = payload
        if (ws != null && joinRef != null) pushPresence()
    }

    private fun pushPresence() = push(topic, "presence", JSONObject()
        .put("type", "presence").put("event", "track").put("payload", presence))

    fun send(to: String, data: JSONObject) {
        val env = JSONObject().put("from", selfKey).put("to", to).put("data", data)
        push(topic, "broadcast", JSONObject().put("type", "broadcast").put("event", "signal").put("payload", env))
    }

    fun close() {
        closed = true
        heartbeat?.cancel(false)
        try {
            push(topic, "phx_leave", JSONObject())
        } catch (_: Exception) {}
        ws?.close(1000, "bye")
        timer.shutdownNow()
    }

    companion object { private const val TAG = "ReelRoomRT" }
}
