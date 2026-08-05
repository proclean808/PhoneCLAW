package one.platformula.phoneclaw.core

import one.platformula.phoneclaw.core.ledger.LedgerEvent
import one.platformula.phoneclaw.core.ledger.LedgerEventType
import one.platformula.phoneclaw.core.ledger.LedgerHash
import one.platformula.phoneclaw.core.ledger.LedgerProjection

/**
 * Deterministic fixtures for JVM tests ONLY.
 *
 * This lives in `src/test` and is therefore absent from every production
 * artifact by construction — it cannot be referenced from `src/main` and cannot
 * satisfy production acceptance. See DEX_D0_ACCEPTANCE.md.
 */
object LedgerProjectionFixtures {

    fun chain(): List<LedgerEvent> {
        val out = mutableListOf<LedgerEvent>()
        var prev: String? = null
        fun add(id: Long, type: LedgerEventType, aggregateId: String? = null, payload: String = "{}") {
            val at = 1_000L + id
            val e = LedgerEvent(
                eventId = id,
                eventType = type,
                workspaceId = "ws1",
                aggregateId = aggregateId,
                payloadJson = payload,
                schemaMajor = LedgerProjection.SCHEMA_MAJOR,
                schemaMinor = 0,
                createdAtEpochMillis = at,
                previousHash = prev,
                eventHash = LedgerHash.eventHash(
                    id, type.name, "ws1", aggregateId, payload,
                    LedgerProjection.SCHEMA_MAJOR, 0, at, prev,
                ),
            )
            out += e
            prev = e.eventHash
        }
        add(1, LedgerEventType.WORKSPACE_CREATED, payload = """{"name":"Ops"}""")
        add(2, LedgerEventType.NODE_REGISTERED, aggregateId = "n1", payload = """{"label":"S26"}""")
        add(3, LedgerEventType.NODE_HEALTH_REPORTED, aggregateId = "n1", payload = """{"health":"HEALTHY"}""")
        add(4, LedgerEventType.JOB_SUBMITTED, aggregateId = "j1", payload = """{"title":"Index repo"}""")
        return out
    }
}
