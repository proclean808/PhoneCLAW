// PlatFormula.ONE — Accessibility bridge (native side, optional in V1).
// SOURCE ONLY.
//
// Enables device actions (open app, tap, scroll, back) via the AccessibilityService
// API. Every action is policy-gated at the JS layer FIRST — this class only
// executes what the control-plane has already approved.

package one.platformula.native.accessibility

import android.accessibilityservice.AccessibilityService
import android.view.accessibility.AccessibilityEvent

class AccessibilityBridge : AccessibilityService() {
  override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
  override fun onInterrupt() {}

  fun performApprovedAction(kind: String, args: Map<String, Any?>): ActionResult {
    // The JS control-plane MUST have created an approved Approval record
    // whose id is in `args["approval_id"]` before this method runs.
    val approvalId = args["approval_id"] as? String
      ?: return ActionResult(false, "missing approval_id")
    if (!ControlPlaneBridge.isApproved(approvalId)) {
      return ActionResult(false, "approval $approvalId is not resolved-approved")
    }
    // …dispatch the specific action…
    return ActionResult(true, "ok")
  }
}

data class ActionResult(val ok: Boolean, val detail: String)

object ControlPlaneBridge { fun isApproved(id: String): Boolean = TODO() }
