package app.reelroom

import org.json.JSONArray
import org.json.JSONObject

/** Key-order independent JSON text (android.jar's JSONObject, used to compile tests, has no similar()). */
fun canon(v: Any?): String = when (v) {
    is JSONObject -> v.keys().asSequence().sorted().joinToString(",", "{", "}") { "\"$it\":" + canon(v.get(it)) }
    is JSONArray -> (0 until v.length()).joinToString(",", "[", "]") { canon(v.get(it)) }
    is String -> JSONObject.quote(v)
    else -> v.toString()
}

fun sameJson(a: JSONObject?, b: JSONObject?) = a != null && b != null && canon(a) == canon(b)
