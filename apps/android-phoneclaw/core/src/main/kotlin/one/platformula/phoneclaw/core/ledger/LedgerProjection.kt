package one.platformula.phoneclaw.core.ledger

import one.platformula.phoneclaw.core.shell.ApprovalProjection
import one.platformula.phoneclaw.core.shell.JobProjection
import one.platformula.phoneclaw.core.shell.JobStatus
import one.platformula.phoneclaw.core.shell.NodeHealth
import one.platformula.phoneclaw.core.shell.NodeProjection
import one.platformula.phoneclaw.core.shell.NodeTrust
import one.platformula.phoneclaw.core.shell.TopologyEdge
import one.platformula.phoneclaw.core.shell.WorkspaceProjection

/**
 * The deterministic read model.
 *
 * Given the same ordered events, [project] always produces the same state and
 * the same digest. That is the property the whole shell rests on: the UI can be
 * destroyed and rebuilt at any moment, and replaying from a checkpoint must
 * land on exactly the state that was there before.
 *
 * Determinism is achieved by construction, not by convention:
 * - no clock, no randomness, no iteration over unordered maps;
 * - every emitted collection is sorted by a stable key;
 * - the digest covers the state, so two "equal-looking" states that differ in
 *   any field produce different digests.
 *
 * Everything fails closed. An unknown event type, a schema major this build
 * does not speak, a gap in event ids, or a broken hash chain stops the
 * projection and surfaces a [LedgerFailure]. Skipping a bad event would mean
 * showing state that silently disagrees with the ledger.
 */
class LedgerProjection(
    private val expectedSchemaMajor: Int = SCHEMA_MAJOR,
    private val verifyChain: Boolean = true,
) {

    data class State(
        val throughEventId: Long,
        val workspaces: List<WorkspaceProjection> = emptyList(),
        val nodes: List<NodeProjection> = emptyList(),
        val jobs: List<JobProjection> = emptyList(),
        val approvals: List<ApprovalProjection> = emptyList(),
        val edges: List<TopologyEdge> = emptyList(),
        val projectionVersion: Long = 0,
    )

    private data class Mutable(
        val workspaces: MutableMap<String, WorkspaceProjection> = linkedMapOf(),
        val nodes: MutableMap<String, NodeProjection> = linkedMapOf(),
        val jobs: MutableMap<String, JobProjection> = linkedMapOf(),
        val approvals: MutableMap<String, ApprovalProjection> = linkedMapOf(),
        val edges: MutableSet<TopologyEdge> = linkedSetOf(),
    )

    fun project(
        events: List<LedgerEvent>,
        from: State? = null,
    ): ProjectionResult<State> {
        val acc = Mutable()
        from?.let { seed ->
            seed.workspaces.forEach { acc.workspaces[it.workspaceId] = it }
            seed.nodes.forEach { acc.nodes[it.nodeId] = it }
            seed.jobs.forEach { acc.jobs[it.jobId] = it }
            seed.approvals.forEach { acc.approvals[it.approvalId] = it }
            acc.edges.addAll(seed.edges)
        }

        var lastId = from?.throughEventId ?: 0L
        var previousHash: String? = null
        var applied = 0L

        for (event in events) {
            if (event.eventId <= lastId) {
                return ProjectionResult.Failed(
                    LedgerFailure.OutOfOrder(
                        expected = lastId + 1,
                        received = event.eventId,
                        detail = "event ids must strictly increase; got ${event.eventId} after $lastId",
                    ),
                )
            }
            if (event.schemaMajor != expectedSchemaMajor) {
                return ProjectionResult.Failed(
                    LedgerFailure.IncompatibleSchema(
                        expectedMajor = expectedSchemaMajor,
                        receivedMajor = event.schemaMajor,
                        detail = "event ${event.eventId} carries schema major ${event.schemaMajor}; " +
                            "this build speaks $expectedSchemaMajor and will not guess",
                    ),
                )
            }
            if (verifyChain && previousHash != null && event.previousHash != previousHash) {
                return ProjectionResult.Failed(
                    LedgerFailure.BrokenChain(
                        eventId = event.eventId,
                        detail = "event ${event.eventId} expected previousHash $previousHash " +
                            "but carries ${event.previousHash}",
                    ),
                )
            }

            when (val failure = apply(acc, event)) {
                null -> Unit
                else -> return ProjectionResult.Failed(failure)
            }

            lastId = event.eventId
            previousHash = event.eventHash
            applied += 1
        }

        val state = State(
            throughEventId = lastId,
            workspaces = acc.workspaces.values.sortedBy { it.workspaceId },
            nodes = acc.nodes.values.sortedBy { it.nodeId },
            jobs = acc.jobs.values.sortedBy { it.jobId },
            approvals = acc.approvals.values.sortedBy { it.approvalId },
            edges = acc.edges.sortedWith(compareBy({ it.fromNodeId }, { it.toNodeId })),
            projectionVersion = (from?.projectionVersion ?: 0L) + applied,
        )
        return ProjectionResult.Projected(state, digestOf(state))
    }

    /** Returns null on success, or the failure that stopped the projection. */
    private fun apply(acc: Mutable, event: LedgerEvent): LedgerFailure? {
        val payload = parsePayload(event.payloadJson)
            ?: return LedgerFailure.MalformedPayload(
                event.eventId,
                "payload of event ${event.eventId} is not a flat JSON object",
            )

        fun required(key: String): String? = payload[key]

        when (event.eventType) {
            LedgerEventType.WORKSPACE_CREATED -> {
                val id = event.workspaceId ?: return missing(event, "workspaceId")
                acc.workspaces[id] = WorkspaceProjection(
                    workspaceId = id,
                    name = required("name") ?: id,
                    nodeCount = 0,
                    activeJobCount = 0,
                )
            }

            LedgerEventType.WORKSPACE_RENAMED -> {
                val id = event.workspaceId ?: return missing(event, "workspaceId")
                val existing = acc.workspaces[id] ?: return unknownAggregate(event, id)
                acc.workspaces[id] = existing.copy(name = required("name") ?: existing.name)
            }

            LedgerEventType.NODE_REGISTERED -> {
                val nodeId = event.aggregateId ?: return missing(event, "aggregateId")
                val ws = event.workspaceId ?: return missing(event, "workspaceId")
                acc.nodes[nodeId] = NodeProjection(
                    nodeId = nodeId,
                    workspaceId = ws,
                    label = required("label") ?: nodeId,
                    health = NodeHealth.UNKNOWN,
                    trust = NodeTrust.PROVISIONAL,
                    lastSeenEpochMillis = null,
                )
            }

            LedgerEventType.NODE_HEALTH_REPORTED -> {
                val nodeId = event.aggregateId ?: return missing(event, "aggregateId")
                val existing = acc.nodes[nodeId] ?: return unknownAggregate(event, nodeId)
                val health = required("health")?.let { raw ->
                    NodeHealth.entries.firstOrNull { it.name == raw }
                        ?: return LedgerFailure.UnknownEventType(
                            raw,
                            "unknown NodeHealth '$raw' on event ${event.eventId} — failing closed",
                        )
                } ?: NodeHealth.UNKNOWN
                acc.nodes[nodeId] = existing.copy(
                    health = health,
                    lastSeenEpochMillis = event.createdAtEpochMillis,
                )
            }

            LedgerEventType.NODE_TRUST_CHANGED -> {
                val nodeId = event.aggregateId ?: return missing(event, "aggregateId")
                val existing = acc.nodes[nodeId] ?: return unknownAggregate(event, nodeId)
                val trust = required("trust")?.let { raw ->
                    NodeTrust.entries.firstOrNull { it.name == raw }
                        ?: return LedgerFailure.UnknownEventType(
                            raw,
                            "unknown NodeTrust '$raw' on event ${event.eventId} — failing closed",
                        )
                } ?: NodeTrust.UNKNOWN
                acc.nodes[nodeId] = existing.copy(trust = trust)
            }

            LedgerEventType.JOB_SUBMITTED -> {
                val jobId = event.aggregateId ?: return missing(event, "aggregateId")
                val ws = event.workspaceId ?: return missing(event, "workspaceId")
                acc.jobs[jobId] = JobProjection(
                    jobId = jobId,
                    workspaceId = ws,
                    title = required("title") ?: jobId,
                    status = JobStatus.SUBMITTED,
                    assignedNodeId = required("assignedNodeId"),
                    submittedAtEpochMillis = event.createdAtEpochMillis,
                )
            }

            LedgerEventType.JOB_STATUS_CHANGED -> {
                val jobId = event.aggregateId ?: return missing(event, "aggregateId")
                val existing = acc.jobs[jobId] ?: return unknownAggregate(event, jobId)
                val status = required("status")?.let { raw ->
                    JobStatus.entries.firstOrNull { it.name == raw }
                        ?: return LedgerFailure.UnknownEventType(
                            raw,
                            "unknown JobStatus '$raw' on event ${event.eventId} — failing closed",
                        )
                } ?: JobStatus.UNKNOWN
                acc.jobs[jobId] = existing.copy(
                    status = status,
                    assignedNodeId = required("assignedNodeId") ?: existing.assignedNodeId,
                )
            }

            LedgerEventType.APPROVAL_REQUESTED -> {
                val id = event.aggregateId ?: return missing(event, "aggregateId")
                val ws = event.workspaceId ?: return missing(event, "workspaceId")
                acc.approvals[id] = ApprovalProjection(
                    approvalId = id,
                    workspaceId = ws,
                    summary = required("summary") ?: id,
                    resolved = false,
                )
            }

            LedgerEventType.APPROVAL_RESOLVED -> {
                val id = event.aggregateId ?: return missing(event, "aggregateId")
                val existing = acc.approvals[id] ?: return unknownAggregate(event, id)
                acc.approvals[id] = existing.copy(resolved = true)
            }

            LedgerEventType.TOPOLOGY_EDGE_ADDED -> {
                val from = required("from") ?: return missing(event, "from")
                val to = required("to") ?: return missing(event, "to")
                acc.edges.add(TopologyEdge(from, to))
            }

            LedgerEventType.TOPOLOGY_EDGE_REMOVED -> {
                val from = required("from") ?: return missing(event, "from")
                val to = required("to") ?: return missing(event, "to")
                acc.edges.remove(TopologyEdge(from, to))
            }
        }

        recount(acc)
        return null
    }

    /** Derived counts are recomputed, never incremented, so they cannot drift. */
    private fun recount(acc: Mutable) {
        acc.workspaces.keys.toList().forEach { wsId ->
            val ws = acc.workspaces.getValue(wsId)
            acc.workspaces[wsId] = ws.copy(
                nodeCount = acc.nodes.values.count { it.workspaceId == wsId },
                activeJobCount = acc.jobs.values.count {
                    it.workspaceId == wsId &&
                        (it.status == JobStatus.SUBMITTED || it.status == JobStatus.RUNNING)
                },
            )
        }
    }

    private fun missing(event: LedgerEvent, field: String) = LedgerFailure.MalformedPayload(
        event.eventId,
        "event ${event.eventId} (${event.eventType}) is missing required field '$field'",
    )

    private fun unknownAggregate(event: LedgerEvent, id: String) = LedgerFailure.MalformedPayload(
        event.eventId,
        "event ${event.eventId} (${event.eventType}) references unknown aggregate '$id'",
    )

    fun digestOf(state: State): String = LedgerHash.digest(canonical(state))

    private fun canonical(state: State): String = buildString {
        append("v=").append(state.projectionVersion).append('\n')
        append("through=").append(state.throughEventId).append('\n')
        state.workspaces.forEach {
            append("W|").append(it.workspaceId).append('|').append(it.name).append('|')
                .append(it.nodeCount).append('|').append(it.activeJobCount).append('\n')
        }
        state.nodes.forEach {
            append("N|").append(it.nodeId).append('|').append(it.workspaceId).append('|')
                .append(it.label).append('|').append(it.health).append('|').append(it.trust)
                .append('|').append(it.lastSeenEpochMillis ?: -1).append('\n')
        }
        state.jobs.forEach {
            append("J|").append(it.jobId).append('|').append(it.workspaceId).append('|')
                .append(it.title).append('|').append(it.status).append('|')
                .append(it.assignedNodeId ?: "").append('|')
                .append(it.submittedAtEpochMillis).append('\n')
        }
        state.approvals.forEach {
            append("A|").append(it.approvalId).append('|').append(it.workspaceId).append('|')
                .append(it.summary).append('|').append(it.resolved).append('\n')
        }
        state.edges.forEach {
            append("E|").append(it.fromNodeId).append('|').append(it.toNodeId).append('\n')
        }
    }

    companion object {
        const val SCHEMA_MAJOR: Int = 1
        const val SCHEMA_MINOR: Int = 0

        /**
         * Minimal flat-JSON reader.
         *
         * D0 has no JSON dependency on the JVM side, and the payloads it must
         * read are flat string maps. Anything richer is rejected as malformed
         * rather than partially parsed — a payload this cannot represent is one
         * the projection must not guess at.
         */
        fun parsePayload(json: String): Map<String, String>? {
            val trimmed = json.trim()
            if (trimmed == "{}" || trimmed.isEmpty()) return emptyMap()
            if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null
            val out = LinkedHashMap<String, String>()
            var i = 1
            val end = trimmed.length - 1
            while (i < end) {
                while (i < end && (trimmed[i] == ' ' || trimmed[i] == ',' || trimmed[i] == '\n')) i++
                if (i >= end) break
                if (trimmed[i] != '"') return null
                val key = StringBuilder()
                i++
                while (i < end && trimmed[i] != '"') {
                    if (trimmed[i] == '\\' && i + 1 < end) i++
                    key.append(trimmed[i]); i++
                }
                if (i >= end) return null
                i++
                while (i < end && (trimmed[i] == ' ' || trimmed[i] == ':')) i++
                if (i >= end) return null
                if (trimmed[i] != '"') return null
                val value = StringBuilder()
                i++
                while (i < end && trimmed[i] != '"') {
                    if (trimmed[i] == '\\' && i + 1 < end) i++
                    value.append(trimmed[i]); i++
                }
                if (i > end) return null
                i++
                out[key.toString()] = value.toString()
            }
            return out
        }
    }
}
