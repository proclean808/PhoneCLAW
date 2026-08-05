package one.platformula.phoneclaw.core.ledger

/**
 * Read-only access to the canonical ledger.
 *
 * There is intentionally no write method on this interface. The DeX Shell D0
 * is a projection: nothing reachable from the UI may append an event. A future
 * writer is a separate interface with a separate implementation, so "the shell
 * cannot write" is enforced by the type system rather than by review.
 */
interface EventLedger {
    /** Latest checkpoint at or before [throughEventId], if one exists. */
    fun latestCheckpoint(throughEventId: Long? = null): LedgerCheckpoint?

    /** Ordered events with `eventId > afterEventId`, ascending, capped by [limit]. */
    fun eventsAfter(afterEventId: Long, limit: Int = DEFAULT_PAGE): List<LedgerEvent>

    /** Highest event id currently durable, or null when the ledger is empty. */
    fun highestEventId(): Long?

    companion object {
        const val DEFAULT_PAGE: Int = 512
    }
}

/** Content hashing shared by the writer, the projection and verification. */
object LedgerHash {

    /** Field separator: ASCII unit separator, which cannot occur in JSON text. */
    private const val SEP = '\u001F'

    fun digest(input: String): String {
        val md = java.security.MessageDigest.getInstance("SHA-256")
        return "sha256:" + md.digest(input.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
    }

    /**
     * Canonical material for one event. Field order is fixed and explicit —
     * relying on a map's iteration order would make the chain unverifiable
     * across implementations.
     */
    fun eventMaterial(
        eventId: Long,
        eventType: String,
        workspaceId: String?,
        aggregateId: String?,
        payloadJson: String,
        schemaMajor: Int,
        schemaMinor: Int,
        createdAtEpochMillis: Long,
        previousHash: String?,
    ): String = buildString {
        append(eventId).append(SEP)
        append(eventType).append(SEP)
        append(workspaceId ?: "").append(SEP)
        append(aggregateId ?: "").append(SEP)
        append(payloadJson).append(SEP)
        append(schemaMajor).append('.').append(schemaMinor).append(SEP)
        append(createdAtEpochMillis).append(SEP)
        append(previousHash ?: "")
    }

    fun eventHash(
        eventId: Long,
        eventType: String,
        workspaceId: String?,
        aggregateId: String?,
        payloadJson: String,
        schemaMajor: Int,
        schemaMinor: Int,
        createdAtEpochMillis: Long,
        previousHash: String?,
    ): String = digest(
        eventMaterial(
            eventId, eventType, workspaceId, aggregateId, payloadJson,
            schemaMajor, schemaMinor, createdAtEpochMillis, previousHash,
        ),
    )
}
