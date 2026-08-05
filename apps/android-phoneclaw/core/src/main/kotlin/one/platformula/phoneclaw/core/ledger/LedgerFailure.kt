package one.platformula.phoneclaw.core.ledger

/**
 * Why a projection refused to advance.
 *
 * Every case is terminal for the affected read: the shell shows an explicit
 * failed state rather than a partially-applied projection. There is no
 * "skip the bad event and carry on" path, because a skipped event means the
 * displayed state silently disagrees with the ledger.
 */
sealed interface LedgerFailure {
    val detail: String

    data class UnknownEventType(val raw: String, override val detail: String) : LedgerFailure

    data class IncompatibleSchema(
        val expectedMajor: Int,
        val receivedMajor: Int,
        override val detail: String,
    ) : LedgerFailure

    data class BrokenChain(val eventId: Long, override val detail: String) : LedgerFailure

    data class OutOfOrder(val expected: Long, val received: Long, override val detail: String) :
        LedgerFailure

    data class MalformedPayload(val eventId: Long, override val detail: String) : LedgerFailure
}

/** A projection either advanced, or it did not. No partial third case. */
sealed interface ProjectionResult<out T> {
    data class Projected<T>(val value: T, val digest: String) : ProjectionResult<T>
    data class Failed(val failure: LedgerFailure) : ProjectionResult<Nothing>
}
