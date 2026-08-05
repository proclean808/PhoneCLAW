package one.platformula.phoneclaw.core.shell

/**
 * Everything the D0 shell is allowed to ask for.
 *
 * The list is exhaustive by design: [ShellIntent] is a sealed interface in this
 * module, so no other module — including the Android app — can add a case. An
 * `ExecuteCapability` intent cannot be introduced from the UI layer even by
 * accident; it would not compile.
 *
 * Every member alters presentation state or requests a projection reconnect.
 * None of them can reach the ledger, a node, a provider or a capability.
 *
 * Explicitly absent, and unrepresentable in D0:
 * ExecuteCapability, ApproveCapability, CancelJob, AssignJob, ReassignJob,
 * GrantLease, RunModel, OpenTerminal, ControlRemoteScreen,
 * AttachArtifactToAgent.
 */
sealed interface ShellIntent {

    data class SelectWorkspace(val workspaceId: String) : ShellIntent

    data class SelectNode(val nodeId: String) : ShellIntent

    data class SelectJob(val jobId: String) : ShellIntent

    data class UpdateCanvasViewport(
        val workspaceId: String,
        val transform: CanvasTransform,
    ) : ShellIntent

    data object ReconnectProjection : ShellIntent
}

/**
 * How an intent is permitted to affect the world.
 *
 * Used by tests to assert, exhaustively, that no D0 intent can write. Because
 * the `when` below has no else branch, adding a future intent forces a
 * deliberate classification here rather than silently defaulting to harmless.
 */
enum class IntentEffect {
    /** Changes only what is displayed or selected. Never leaves the process. */
    PRESENTATION_ONLY,

    /** Asks the service to re-subscribe. Reads the ledger; never writes it. */
    PROJECTION_RECONNECT,
}

fun ShellIntent.effect(): IntentEffect = when (this) {
    is ShellIntent.SelectWorkspace -> IntentEffect.PRESENTATION_ONLY
    is ShellIntent.SelectNode -> IntentEffect.PRESENTATION_ONLY
    is ShellIntent.SelectJob -> IntentEffect.PRESENTATION_ONLY
    is ShellIntent.UpdateCanvasViewport -> IntentEffect.PRESENTATION_ONLY
    ShellIntent.ReconnectProjection -> IntentEffect.PROJECTION_RECONNECT
}

/**
 * Applies an intent to presentation state.
 *
 * Takes and returns only the selection slice — it is given no ledger, no
 * service and no state fields that originate from the ledger, so it has
 * nothing to corrupt even if it were wrong.
 */
data class ShellSelection(
    val selectedWorkspaceId: String? = null,
    val selectedNodeId: String? = null,
    val selectedJobId: String? = null,
    val viewports: Map<String, CanvasTransform> = emptyMap(),
)

fun ShellSelection.reduce(intent: ShellIntent): ShellSelection = when (intent) {
    is ShellIntent.SelectWorkspace -> copy(selectedWorkspaceId = intent.workspaceId)
    is ShellIntent.SelectNode -> copy(selectedNodeId = intent.nodeId)
    is ShellIntent.SelectJob -> copy(selectedJobId = intent.jobId)
    is ShellIntent.UpdateCanvasViewport ->
        copy(viewports = viewports + (intent.workspaceId to intent.transform))
    ShellIntent.ReconnectProjection -> this
}
