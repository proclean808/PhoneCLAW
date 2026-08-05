package one.platformula.phoneclaw.core.shell

/**
 * Immutable read models. Every field is presentation-ready; nothing here is a
 * handle the UI can act through. There are no callbacks, no tokens, and no ids
 * that resolve to an executable capability.
 */
data class WorkspaceProjection(
    val workspaceId: String,
    val name: String,
    val nodeCount: Int,
    val activeJobCount: Int,
)

data class NodeProjection(
    val nodeId: String,
    val workspaceId: String,
    val label: String,
    val health: NodeHealth,
    val trust: NodeTrust,
    val lastSeenEpochMillis: Long?,
)

/**
 * Health is reported by the ledger, never inferred from UI liveness.
 * [UNKNOWN] is a real state, not a default used to paper over missing
 * telemetry — the shell must be able to say it does not know.
 */
enum class NodeHealth { HEALTHY, DEGRADED, UNREACHABLE, UNKNOWN }

enum class NodeTrust { TRUSTED, PROVISIONAL, REVOKED, UNKNOWN }

data class JobProjection(
    val jobId: String,
    val workspaceId: String,
    val title: String,
    val status: JobStatus,
    val assignedNodeId: String?,
    val submittedAtEpochMillis: Long,
)

enum class JobStatus { SUBMITTED, RUNNING, SUCCEEDED, FAILED, CANCELLED, BLOCKED, UNKNOWN }

data class ApprovalProjection(
    val approvalId: String,
    val workspaceId: String,
    val summary: String,
    val resolved: Boolean,
)

data class TopologyNodePosition(val nodeId: String, val x: Float, val y: Float)

data class TopologyEdge(val fromNodeId: String, val toNodeId: String)

data class WorkspaceTopologyProjection(
    val workspaceId: String,
    val positions: List<TopologyNodePosition>,
    val edges: List<TopologyEdge>,
)

/** Pan/zoom. Presentation only — never written to the ledger. */
data class CanvasTransform(
    val translateX: Float = 0f,
    val translateY: Float = 0f,
    val scale: Float = 1f,
)
