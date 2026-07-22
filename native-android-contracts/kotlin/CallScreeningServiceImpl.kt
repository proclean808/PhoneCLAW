// PlatFormula.ONE — Call screening service (native side).
// SOURCE ONLY — not compiled in the preview app.
//
// Registered as the system CallScreeningService, this class is invoked by
// the platform on every incoming call before the phone rings. It looks up
// the caller's persona over a bound IPC to the JS control-plane, applies
// the persona's rule, and returns:
//   - allow (ring normally)
//   - allow + auto-answer (persona.auto_answer && can_execute)
//   - reject (silent decline; call still logged by the OS)
//   - silence (ring is silenced; the call is recorded in the timeline)
//
// The service NEVER answers a call unless the persona explicitly permits it.
// It NEVER records call audio without a foreground service that asked for
// mic permission — that is VoiceCaptureForegroundService's job, and that
// service demands persona.can_execute==true before starting.

package one.platformula.native.callscreen

import android.telecom.Call
import android.telecom.CallScreeningService

class CallScreeningServiceImpl : CallScreeningService() {

  override fun onScreenCall(details: Call.Details) {
    val number = details.handle?.schemeSpecificPart ?: "UNKNOWN"
    val decision = ControlPlaneBridge.classifyCall(number)

    val response = when (decision) {
      is CallDecision.Reject -> CallResponse.Builder()
        .setDisallowCall(true)
        .setRejectCall(true)
        .setSkipCallLog(false)
        .setSkipNotification(false)
        .build()

      is CallDecision.Silence -> CallResponse.Builder()
        .setSilenceCall(true)
        .setSkipCallLog(false)
        .setSkipNotification(false)
        .build()

      is CallDecision.AllowAndAutoAnswer -> {
        // Auto-answer requires a companion foreground service — this response
        // only tells the platform to *let the ring through*; the actual pickup
        // is dispatched by AutoAnswerAgent, which itself re-checks the policy
        // decision AFTER the call is presented to the user (double check).
        AutoAnswerAgent.schedulePickup(this, details, decision.persona)
        CallResponse.Builder().setDisallowCall(false).build()
      }

      is CallDecision.Allow -> CallResponse.Builder().setDisallowCall(false).build()
    }

    respondToCall(details, response)
    // Record the classification for the timeline (best-effort — never blocking).
    ControlPlaneBridge.recordCall(number, decision)
  }
}

sealed class CallDecision {
  object Allow : CallDecision()
  data class AllowAndAutoAnswer(val persona: String) : CallDecision()
  object Silence : CallDecision()
  object Reject : CallDecision()
}

// Bridge into the JS control-plane over a bound service or a loopback HTTP call.
object ControlPlaneBridge {
  fun classifyCall(number: String): CallDecision = TODO("Bind to JS control plane")
  fun recordCall(number: String, decision: CallDecision) = TODO()
}

object AutoAnswerAgent {
  fun schedulePickup(ctx: android.content.Context, details: Call.Details, personaId: String) = TODO()
}
