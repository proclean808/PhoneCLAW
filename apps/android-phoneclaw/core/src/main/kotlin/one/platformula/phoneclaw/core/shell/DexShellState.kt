package one.platformula.phoneclaw.core.shell

/**
 * The complete, immutable projection the shell renders.
 *
 * This is a value, not a handle. It can be discarded and rebuilt from the
 * ledger at any moment — which is exactly what happens on DeX resize, Activity
 * recreation, display attach/detach and process death.
 */
data class DexShellState(
    val connection: ControlPlaneConnectionState,
    val lastAcknowledgedEventId: Long?,
    val selectedWorkspaceId: String?,
    val workspaces: List<WorkspaceProjection>,
    val nodes: List<NodeProjection>,
    val jobs: List<JobProjection>,
    val approvals: List<ApprovalProjection>,
    val topology: WorkspaceTopologyProjection?,
    val projectionVersion: Long,
) {
    /** True when the shell is showing data it can no longer confirm is current. */
    val isStale: Boolean
        get() = connection !is ControlPlaneConnectionState.Connected &&
            projectionVersion > 0

    companion object {
        /**
         * The only legitimate starting point. Note it is Connecting with empty
         * projections rather than a fabricated "healthy, zero problems" view —
         * the shell must never imply it has confirmed anything it has not.
         */
        fun initial(): DexShellState = DexShellState(
            connection = ControlPlaneConnectionState.Connecting,
            lastAcknowledgedEventId = null,
            selectedWorkspaceId = null,
            workspaces = emptyList(),
            nodes = emptyList(),
            jobs = emptyList(),
            approvals = emptyList(),
            topology = null,
            projectionVersion = 0,
        )
    }
}

sealed interface ControlPlaneConnectionState {
    data object Connecting : ControlPlaneConnectionState

    data object Connected : ControlPlaneConnectionState

    data class Disconnected(
        val reason: String,
        val lastAcknowledgedEventId: Long?,
    ) : ControlPlaneConnectionState

    /**
     * Fail-closed terminal state. The shell shows what it cannot interpret and
     * stops, rather than rendering a partial projection of a contract it does
     * not speak.
     */
    data class IncompatibleSchema(
        val expectedMajor: Int,
        val receivedMajor: Int,
    ) : ControlPlaneConnectionState

    /** The ledger itself is unreadable — broken chain, gap, malformed payload. */
    data class LedgerUnreadable(val detail: String) : ControlPlaneConnectionState
}
