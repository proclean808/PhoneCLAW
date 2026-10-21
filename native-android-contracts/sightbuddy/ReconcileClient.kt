// SOURCE CONTRACT — not compiled in this repo. Drop into a Sight Buddy fork at
// app/src/main/java/com/example/sightbuddy/features/reconcile/ReconcileClient.kt
//
// Puts PlatFormula's /api/reconcile between Sight Buddy's perception and its
// narration: the detector and the vision model report what they saw, the
// reconciler decides what may be said, and TTS speaks `spokenResponse`.
package com.example.sightbuddy.features.reconcile

import android.graphics.RectF
import com.example.sightbuddy.features.vision.COCO_OBJECTS
import com.example.sightbuddy.features.vision.TFLiteObjectAnalyzer
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

/** One labelled thing a model reported on one capture. Mirrors reconciliation.Detection. */
data class Finding(
    val label: String,
    val confidence: Float,
    val sourceModel: String,
    val description: String = "",
    val region: RectF? = null,                // normalized 0..1
    val presentation: String = "unknown",     // physical | depicted | reflection | unknown
)

/** One camera frame plus everything any model said about it. */
data class Capture(
    val id: String,
    val uri: String,                          // app-private file reference; the image never leaves the phone
    val capturedAt: Instant,
    val findings: List<Finding>,
    val vocabularies: Map<String, List<String>> = emptyMap(),
)

data class ContextClaim(val claim: String, val source: String = "user", val expiresAt: Instant? = null)

data class Correction(
    val id: String,
    val action: String,                       // reject | confirm | relabel
    val targetLabel: String? = null,
    val observationId: String? = null,
    val newLabel: String? = null,
    val note: String = "",
    val madeAt: Instant = Instant.now(),
)

data class ReconcileResult(
    val status: String,                       // identified | candidate | needs_evidence | contradicted
    val spokenResponse: String,
    val nextCapture: String?,
    val supportingEvidenceIds: List<String>,
    val undetectableBy: List<String>,
    val raw: JSONObject,                      // keep for Memories / audit display
)

object DetectorFindings {
    const val MODEL = "efficientdet-lite0"

    /** Sight Buddy's on-device detections, with its COCO vocabulary attached. */
    fun from(detections: List<TFLiteObjectAnalyzer.Detection>): Pair<List<Finding>, Map<String, List<String>>> =
        detections.map { Finding(it.label, it.confidence, MODEL, region = it.boundingBox) } to
            mapOf(MODEL to COCO_OBJECTS)
}

/**
 * Objective-driven finding with the vision model (local Gemma or the user's
 * OpenAI key, via the same OpenAI-shaped body Sight Buddy already uses).
 * The model is asked for structured findings, not prose, so it cannot narrate
 * past the reconciler.
 */
object VisionFindings {
    fun requestBody(model: String, imageBase64: String, objective: String): JSONObject {
        val instruction = """
            Objective: "$objective".
            List every object in the image that could be relevant to the objective, including look-alikes.
            Reply with JSON only: {"findings":[{"label":str,"description":str,"confidence":0..1,
            "presentation":"physical"|"depicted"|"reflection"|"unknown","region":[x,y,w,h] or null}]}.
            "depicted" = on a poster, screen, sign or photo. "reflection" = seen in a mirror, glass or shiny surface.
            Use "unknown" when you cannot tell. Do not guess objects you cannot see. An empty list is allowed.
        """.trimIndent()
        val content = JSONArray()
            .put(JSONObject().put("type", "text").put("text", instruction))
            .put(JSONObject().put("type", "image_url").put("image_url",
                JSONObject().put("url", "data:image/jpeg;base64,$imageBase64").put("detail", "low")))
        return JSONObject()
            .put("model", model)
            .put("messages", JSONArray().put(JSONObject().put("role", "user").put("content", content)))
            .put("temperature", 0.0)
            .put("max_tokens", 600)
    }

    /** Parses the model reply; anything unparseable yields no findings rather than invented ones. */
    fun parse(reply: String?, sourceModel: String): List<Finding> {
        val json = reply?.let { Regex("""\{[\s\S]*\}""").find(it)?.value } ?: return emptyList()
        val arr = runCatching { JSONObject(json).getJSONArray("findings") }.getOrNull() ?: return emptyList()
        return (0 until arr.length()).mapNotNull { i ->
            val f = arr.optJSONObject(i) ?: return@mapNotNull null
            val label = f.optString("label").takeIf { it.isNotBlank() } ?: return@mapNotNull null
            val region = f.optJSONArray("region")?.takeIf { it.length() == 4 }?.let {
                RectF(it.getDouble(0).toFloat(), it.getDouble(1).toFloat(),
                      (it.getDouble(0) + it.getDouble(2)).toFloat(), (it.getDouble(1) + it.getDouble(3)).toFloat())
            }
            Finding(label, f.optDouble("confidence", 0.0).toFloat().coerceIn(0f, 1f), sourceModel,
                f.optString("description"), region,
                f.optString("presentation", "unknown").takeIf {
                    it in setOf("physical", "depicted", "reflection", "unknown") } ?: "unknown")
        }
    }
}

class ReconcileClient(
    private val http: OkHttpClient,
    private val baseUrl: String,              // e.g. http://127.0.0.1:8001 on-device, or the control-plane URL
) {
    /** Blocking; call from Dispatchers.IO. Returns null when the backend is unreachable. */
    fun reconcile(
        objective: String,
        captures: List<Capture>,
        context: List<ContextClaim> = emptyList(),
        priorObservations: JSONArray = JSONArray(),
        corrections: List<Correction> = emptyList(),
    ): ReconcileResult? {
        val body = JSONObject()
            .put("objective", objective)
            .put("evidence", JSONArray(captures.map(::captureJson)))
            .put("context", JSONArray(context.map {
                JSONObject().put("claim", it.claim).put("source", it.source)
                    .put("expires_at", it.expiresAt?.toString() ?: JSONObject.NULL)
            }))
            .put("prior_observations", priorObservations)
            .put("user_corrections", JSONArray(corrections.map {
                JSONObject().put("id", it.id).put("action", it.action)
                    .put("target_label", it.targetLabel ?: JSONObject.NULL)
                    .put("observation_id", it.observationId ?: JSONObject.NULL)
                    .put("new_label", it.newLabel ?: JSONObject.NULL)
                    .put("note", it.note).put("source", "user").put("made_at", it.madeAt.toString())
            }))
        val req = Request.Builder()
            .url(baseUrl.trimEnd('/') + "/api/reconcile")
            .post(body.toString().toRequestBody("application/json".toMediaType()))
            .build()
        return runCatching {
            http.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return null
                val out = JSONObject(resp.body!!.string())
                ReconcileResult(
                    status = out.getString("status"),
                    spokenResponse = out.getString("spoken_response"),
                    nextCapture = out.optString("next_capture").takeIf { !out.isNull("next_capture") },
                    supportingEvidenceIds = out.getJSONArray("supporting_evidence_ids").strings(),
                    undetectableBy = out.optJSONArray("undetectable_by")?.strings().orEmpty(),
                    raw = out,
                )
            }
        }.getOrNull()
    }

    private fun captureJson(c: Capture) = JSONObject()
        .put("id", c.id).put("type", "image").put("captured_at", c.capturedAt.toString()).put("uri", c.uri)
        .put("detections", JSONArray(c.findings.map { f ->
            JSONObject().put("label", f.label).put("confidence", f.confidence.toDouble())
                .put("source_model", f.sourceModel).put("description", f.description)
                .put("presentation", f.presentation)
                .put("region", f.region?.let {
                    JSONArray(listOf(it.left, it.top, it.width(), it.height()).map(Float::toDouble))
                } ?: JSONObject.NULL)
        }))
        .put("vocabularies", JSONObject(c.vocabularies.mapValues { JSONArray(it.value) }))

    private fun JSONArray.strings() = (0 until length()).map { getString(it) }
}
