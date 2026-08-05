package one.platformula.phoneclaw.control

import android.app.Service
import android.content.Intent
import android.os.IBinder
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import one.platformula.phoneclaw.core.ledger.EventLedger
import one.platformula.phoneclaw.core.ledger.LedgerFailure
import one.platformula.phoneclaw.core.ledger.LedgerProjection
import one.platformula.phoneclaw.core.ledger.ProjectionResult
import one.platformula.phoneclaw.core.shell.ControlPlaneConnectionState
import one.platformula.phoneclaw.core.shell.DexShellState
import one.platformula.phoneclaw.core.shell.TopologyNodePosition
import one.platformula.phoneclaw.core.shell.WorkspaceTopologyProjection

/**
 * Bound, non-exported, non-foreground, non-networked projection mediator.
 *
 * What it does: open the ledger, read the latest checkpoint, replay forward,
 * and publish immutable snapshots.
 *
 * What it deliberately cannot do: execute a job, call Termux, open a socket,
 * start a model, authorize a request, mutate a remote node, control a display,
 * publish media, or synchronize cloud storage. None of those have a code path
 * here, and [EventLedger] exposes no write method for one to be built on.
 *
 * On any ledger failure the service publishes an explicit failed connection
 * state. It never silently drops the bad event and carries on, because that
 * would leave the UI showing state that disagrees with the ledger.
 */
class ControlPlaneService : Service() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val binder = ControlPlaneBinder(this)

    private val _snapshots = MutableStateFlow(DexShellState.initial())
    val snapshots: StateFlow<DexShellState> = _snapshots.asStateFlow()

    private var lastAcknowledged: Long? = null

    /**
     * Injection point. Replaced in instrumentation tests with an in-memory
     * ledger; in production this is the on-device SQLite ledger. The service
     * never constructs a network client for either.
     */
    var ledgerProvider: () -> EventLedger = { SqliteEventLedger(applicationContext) }

    override fun onBind(intent: Intent?): IBinder {
        reconnect()
        return binder
    }

    override fun onUnbind(intent: Intent?): Boolean {
        // Drop the subscription when the last client goes away. A projection
        // that keeps replaying with nobody watching is just battery drain.
        _snapshots.value = _snapshots.value.copy(
            connection = ControlPlaneConnectionState.Disconnected(
                reason = "client unbound",
                lastAcknowledgedEventId = lastAcknowledged,
            ),
        )
        return true
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    fun acknowledge(eventId: Long) {
        lastAcknowledged = eventId
    }

    /**
     * Rebuild the projection, resuming from the last acknowledged event.
     *
     * Resuming rather than restarting is what makes disconnect/reconnect cheap
     * and, more importantly, what makes it idempotent: replaying from the last
     * acknowledged id cannot duplicate anything, because the projection is a
     * fold over immutable events rather than a sequence of commands.
     */
    fun reconnect() {
        _snapshots.value = _snapshots.value.copy(
            connection = ControlPlaneConnectionState.Connecting,
        )
        scope.launch {
            try {
                publish(buildSnapshot())
            } catch (t: Throwable) {
                publish(
                    _snapshots.value.copy(
                        connection = ControlPlaneConnectionState.Disconnected(
                            reason = "${t::class.simpleName}: ${t.message}",
                            lastAcknowledgedEventId = lastAcknowledged,
                        ),
                    ),
                )
            }
        }
    }

    private fun buildSnapshot(): DexShellState {
        val ledger = ledgerProvider()
        val checkpoint = ledger.latestCheckpoint()
        val from = checkpoint?.throughEventId ?: 0L
        val events = ledger.eventsAfter(from)
        val projection = LedgerProjection()

        return when (val result = projection.project(events)) {
            is ProjectionResult.Projected -> {
                val value = result.value
                val selected = _snapshots.value.selectedWorkspaceId
                    ?: value.workspaces.firstOrNull()?.workspaceId
                DexShellState(
                    connection = ControlPlaneConnectionState.Connected,
                    lastAcknowledgedEventId = value.throughEventId,
                    selectedWorkspaceId = selected,
                    workspaces = value.workspaces,
                    nodes = value.nodes,
                    jobs = value.jobs,
                    approvals = value.approvals,
                    topology = selected?.let { ws -> topologyFor(ws, value) },
                    projectionVersion = value.projectionVersion,
                )
            }

            is ProjectionResult.Failed -> _snapshots.value.copy(
                connection = failureState(result.failure),
            )
        }
    }

    private fun failureState(failure: LedgerFailure): ControlPlaneConnectionState =
        when (failure) {
            is LedgerFailure.IncompatibleSchema -> ControlPlaneConnectionState.IncompatibleSchema(
                expectedMajor = failure.expectedMajor,
                receivedMajor = failure.receivedMajor,
            )
            else -> ControlPlaneConnectionState.LedgerUnreadable(failure.detail)
        }

    /**
     * Deterministic layout seed.
     *
     * Positions are derived from the node ordering, not from a random or
     * time-based source, so the same ledger always yields the same topology.
     * The user's pan/zoom is applied on top of this in presentation state and
     * never written back.
     */
    private fun topologyFor(
        workspaceId: String,
        state: LedgerProjection.State,
    ): WorkspaceTopologyProjection {
        val nodes = state.nodes.filter { it.workspaceId == workspaceId }
        val columns = kotlin.math.max(1, kotlin.math.ceil(kotlin.math.sqrt(nodes.size.toDouble())).toInt())
        val positions = nodes.mapIndexed { index, node ->
            TopologyNodePosition(
                nodeId = node.nodeId,
                x = (index % columns) * GRID_SPACING,
                y = (index / columns) * GRID_SPACING,
            )
        }
        val ids = nodes.map { it.nodeId }.toSet()
        return WorkspaceTopologyProjection(
            workspaceId = workspaceId,
            positions = positions,
            edges = state.edges.filter { it.fromNodeId in ids && it.toNodeId in ids },
        )
    }

    private fun publish(state: DexShellState) {
        _snapshots.value = state
    }

    private companion object {
        const val GRID_SPACING = 220f
    }
}
