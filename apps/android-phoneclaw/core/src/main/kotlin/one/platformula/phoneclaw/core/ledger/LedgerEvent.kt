package one.platformula.phoneclaw.core.ledger

/**
 * One immutable, ordered fact in the canonical ledger.
 *
 * Events are append-only and content-chained: [eventHash] covers this event's
 * identifying fields plus [previousHash], so altering any earlier event breaks
 * every hash after it. That is what makes a replayed projection verifiable
 * rather than merely repeatable.
 */
data class LedgerEvent(
    val eventId: Long,
    val eventType: LedgerEventType,
    val workspaceId: String?,
    val aggregateId: String?,
    val payloadJson: String,
    val schemaMajor: Int,
    val schemaMinor: Int,
    val createdAtEpochMillis: Long,
    val previousHash: String?,
    val eventHash: String,
)

/**
 * Known event types.
 *
 * Deliberately a closed enum. An unrecognized wire value does NOT map to a
 * fallback member — [LedgerEventType.parse] returns null and the projection
 * fails closed. A silent "UNKNOWN" bucket would let an event the shell cannot
 * interpret pass as understood.
 */
enum class LedgerEventType {
    WORKSPACE_CREATED,
    WORKSPACE_RENAMED,
    NODE_REGISTERED,
    NODE_HEALTH_REPORTED,
    NODE_TRUST_CHANGED,
    JOB_SUBMITTED,
    JOB_STATUS_CHANGED,
    APPROVAL_REQUESTED,
    APPROVAL_RESOLVED,
    TOPOLOGY_EDGE_ADDED,
    TOPOLOGY_EDGE_REMOVED,
    ;

    companion object {
        fun parse(raw: String): LedgerEventType? = entries.firstOrNull { it.name == raw }
    }
}

/** A transactionally written replay point. */
data class LedgerCheckpoint(
    val throughEventId: Long,
    val projectionVersion: Long,
    val stateDigest: String,
    val createdAtEpochMillis: Long,
)
