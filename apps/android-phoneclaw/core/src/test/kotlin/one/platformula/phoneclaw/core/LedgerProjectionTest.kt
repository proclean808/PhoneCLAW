package one.platformula.phoneclaw.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import one.platformula.phoneclaw.core.ledger.LedgerEvent
import one.platformula.phoneclaw.core.ledger.LedgerEventType
import one.platformula.phoneclaw.core.ledger.LedgerFailure
import one.platformula.phoneclaw.core.ledger.LedgerHash
import one.platformula.phoneclaw.core.ledger.LedgerProjection
import one.platformula.phoneclaw.core.ledger.ProjectionResult
import one.platformula.phoneclaw.core.shell.JobStatus
import one.platformula.phoneclaw.core.shell.NodeHealth

/**
 * Invariants for the authoritative read model. These run on any JVM — no
 * emulator, no Android SDK — because the ledger core deliberately has no
 * Android dependency.
 */
class LedgerProjectionTest {

    private fun event(
        id: Long,
        type: LedgerEventType,
        workspaceId: String? = "ws1",
        aggregateId: String? = null,
        payload: String = "{}",
        schemaMajor: Int = LedgerProjection.SCHEMA_MAJOR,
        previousHash: String? = null,
        at: Long = 1_000L + id,
    ): LedgerEvent = LedgerEvent(
        eventId = id,
        eventType = type,
        workspaceId = workspaceId,
        aggregateId = aggregateId,
        payloadJson = payload,
        schemaMajor = schemaMajor,
        schemaMinor = 0,
        createdAtEpochMillis = at,
        previousHash = previousHash,
        eventHash = LedgerHash.eventHash(
            id, type.name, workspaceId, aggregateId, payload,
            schemaMajor, 0, at, previousHash,
        ),
    )

    /** A well-formed chained stream. */
    private fun chain(): List<LedgerEvent> {
        val out = mutableListOf<LedgerEvent>()
        var prev: String? = null
        fun add(
            id: Long,
            type: LedgerEventType,
            aggregateId: String? = null,
            payload: String = "{}",
        ) {
            val e = event(id, type, aggregateId = aggregateId, payload = payload, previousHash = prev)
            out += e
            prev = e.eventHash
        }
        add(1, LedgerEventType.WORKSPACE_CREATED, payload = """{"name":"Ops"}""")
        add(2, LedgerEventType.NODE_REGISTERED, aggregateId = "n1", payload = """{"label":"S26"}""")
        add(3, LedgerEventType.NODE_HEALTH_REPORTED, aggregateId = "n1", payload = """{"health":"HEALTHY"}""")
        add(4, LedgerEventType.JOB_SUBMITTED, aggregateId = "j1", payload = """{"title":"Index repo"}""")
        add(5, LedgerEventType.TOPOLOGY_EDGE_ADDED, payload = """{"from":"n1","to":"n1"}""")
        return out
    }

    @Test
    fun `projection is deterministic across repeated runs`() {
        val events = chain()
        val first = LedgerProjection().project(events)
        assertTrue(first is ProjectionResult.Projected)
        repeat(10) {
            val again = LedgerProjection().project(events)
            assertTrue(again is ProjectionResult.Projected)
            assertEquals(first.digest, again.digest)
            assertEquals(first.value, again.value)
        }
    }

    @Test
    fun `replay from checkpoint equals full replay`() {
        val events = chain()
        val full = LedgerProjection().project(events) as ProjectionResult.Projected

        val head = events.take(3)
        val tail = events.drop(3)
        val partial = LedgerProjection(verifyChain = false).project(head) as ProjectionResult.Projected
        val resumed = LedgerProjection(verifyChain = false)
            .project(tail, from = partial.value) as ProjectionResult.Projected

        assertEquals(full.digest, resumed.digest, "replay from checkpoint must match full replay")
    }

    @Test
    fun `unknown event type fails closed`() {
        // An unrecognized wire value has no enum member at all.
        assertNull(LedgerEventType.parse("JOB_EXFILTRATED"))
    }

    @Test
    fun `unknown enum inside a known event fails closed`() {
        val events = chain().toMutableList()
        events += event(
            6, LedgerEventType.NODE_HEALTH_REPORTED, aggregateId = "n1",
            payload = """{"health":"TOTALLY_FINE"}""",
            previousHash = events.last().eventHash,
        )
        val result = LedgerProjection().project(events)
        assertTrue(result is ProjectionResult.Failed)
        assertTrue(result.failure is LedgerFailure.UnknownEventType)
    }

    @Test
    fun `schema major mismatch fails closed`() {
        val result = LedgerProjection().project(
            listOf(event(1, LedgerEventType.WORKSPACE_CREATED, schemaMajor = 2)),
        )
        assertTrue(result is ProjectionResult.Failed)
        val failure = result.failure
        assertTrue(failure is LedgerFailure.IncompatibleSchema)
        assertEquals(2, failure.receivedMajor)
    }

    @Test
    fun `broken hash chain fails closed`() {
        val events = chain().toMutableList()
        events[2] = events[2].copy(previousHash = "sha256:tampered")
        val result = LedgerProjection().project(events)
        assertTrue(result is ProjectionResult.Failed)
        assertTrue(result.failure is LedgerFailure.BrokenChain)
    }

    @Test
    fun `out of order events fail closed`() {
        val events = listOf(
            event(2, LedgerEventType.WORKSPACE_CREATED),
            event(1, LedgerEventType.WORKSPACE_CREATED),
        )
        val result = LedgerProjection(verifyChain = false).project(events)
        assertTrue(result is ProjectionResult.Failed)
        assertTrue(result.failure is LedgerFailure.OutOfOrder)
    }

    @Test
    fun `malformed payload fails closed rather than parsing partially`() {
        val result = LedgerProjection(verifyChain = false).project(
            listOf(event(1, LedgerEventType.WORKSPACE_CREATED, payload = """{"name":{"nested":1}}""")),
        )
        assertTrue(result is ProjectionResult.Failed)
        assertTrue(result.failure is LedgerFailure.MalformedPayload)
    }

    @Test
    fun `event referencing an unknown aggregate fails closed`() {
        val result = LedgerProjection(verifyChain = false).project(
            listOf(
                event(1, LedgerEventType.JOB_STATUS_CHANGED, aggregateId = "ghost",
                    payload = """{"status":"RUNNING"}"""),
            ),
        )
        assertTrue(result is ProjectionResult.Failed)
    }

    @Test
    fun `tampering with any field changes the digest`() {
        val events = chain()
        val base = LedgerProjection().project(events) as ProjectionResult.Projected
        val tampered = base.value.copy(
            jobs = base.value.jobs.map { it.copy(status = JobStatus.SUCCEEDED) },
        )
        assertNotEquals(base.digest, LedgerProjection().digestOf(tampered))
    }

    @Test
    fun `derived counts are recomputed not incremented`() {
        val projected = LedgerProjection().project(chain()) as ProjectionResult.Projected
        val ws = projected.value.workspaces.single()
        assertEquals(1, ws.nodeCount)
        assertEquals(1, ws.activeJobCount)
        assertEquals(NodeHealth.HEALTHY, projected.value.nodes.single().health)
    }

    @Test
    fun `empty ledger projects to an empty state not a fabricated one`() {
        val result = LedgerProjection().project(emptyList())
        assertTrue(result is ProjectionResult.Projected)
        assertTrue(result.value.workspaces.isEmpty())
        assertTrue(result.value.nodes.isEmpty())
        assertEquals(0, result.value.projectionVersion)
    }

    @Test
    fun `payload parser rejects non flat json`() {
        assertNull(LedgerProjection.parsePayload("""["a"]"""))
        assertNull(LedgerProjection.parsePayload("""{"a":1}"""))
        assertEquals(emptyMap(), LedgerProjection.parsePayload("{}"))
        assertEquals(mapOf("a" to "b"), LedgerProjection.parsePayload("""{"a":"b"}"""))
    }
}
