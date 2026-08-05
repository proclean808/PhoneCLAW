package one.platformula.phoneclaw.control

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import one.platformula.phoneclaw.core.ledger.EventLedger
import one.platformula.phoneclaw.core.ledger.LedgerCheckpoint
import one.platformula.phoneclaw.core.ledger.LedgerEvent
import one.platformula.phoneclaw.core.ledger.LedgerEventType

/**
 * Append-only SQLite ledger, opened read-only by the shell.
 *
 * The schema has no UPDATE or DELETE path and the shell never opens a writable
 * database. Rows are immutable facts: correcting one means appending another
 * event, never editing history. That is what makes the content chain
 * meaningful.
 *
 * An unknown `event_type` string is skipped at the row level and surfaced as a
 * projection failure rather than mapped to a placeholder member — see
 * [LedgerEventType.parse].
 */
class SqliteEventLedger(
    context: Context,
    databaseName: String = DATABASE_NAME,
) : EventLedger {

    private val helper = object : SQLiteOpenHelper(context, databaseName, null, VERSION) {
        override fun onCreate(db: SQLiteDatabase) {
            db.execSQL(CREATE_EVENTS)
            db.execSQL(CREATE_CHECKPOINTS)
            db.execSQL(CREATE_EVENT_INDEX)
        }

        override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
            // A destructive migration would rewrite history, which this ledger
            // exists to prevent. Migrations are additive and explicit.
            throw IllegalStateException(
                "ledger schema $oldVersion -> $newVersion requires an explicit additive migration",
            )
        }
    }

    private val db: SQLiteDatabase get() = helper.readableDatabase

    override fun latestCheckpoint(throughEventId: Long?): LedgerCheckpoint? {
        val (where, args) = if (throughEventId == null) {
            null to emptyArray<String>()
        } else {
            "through_event_id <= ?" to arrayOf(throughEventId.toString())
        }
        db.query(
            TABLE_CHECKPOINTS,
            arrayOf("through_event_id", "projection_version", "state_digest", "created_at"),
            where, args, null, null, "through_event_id DESC", "1",
        ).use { c ->
            if (!c.moveToFirst()) return null
            return LedgerCheckpoint(
                throughEventId = c.getLong(0),
                projectionVersion = c.getLong(1),
                stateDigest = c.getString(2),
                createdAtEpochMillis = c.getLong(3),
            )
        }
    }

    override fun eventsAfter(afterEventId: Long, limit: Int): List<LedgerEvent> {
        val out = ArrayList<LedgerEvent>()
        db.query(
            TABLE_EVENTS,
            arrayOf(
                "event_id", "event_type", "workspace_id", "aggregate_id", "payload_json",
                "schema_major", "schema_minor", "created_at", "previous_hash", "event_hash",
            ),
            "event_id > ?", arrayOf(afterEventId.toString()),
            null, null, "event_id ASC", limit.toString(),
        ).use { c ->
            while (c.moveToNext()) {
                val rawType = c.getString(1)
                val type = LedgerEventType.parse(rawType)
                    ?: throw UnknownLedgerEventType(c.getLong(0), rawType)
                out += LedgerEvent(
                    eventId = c.getLong(0),
                    eventType = type,
                    workspaceId = c.getStringOrNull(2),
                    aggregateId = c.getStringOrNull(3),
                    payloadJson = c.getString(4),
                    schemaMajor = c.getInt(5),
                    schemaMinor = c.getInt(6),
                    createdAtEpochMillis = c.getLong(7),
                    previousHash = c.getStringOrNull(8),
                    eventHash = c.getString(9),
                )
            }
        }
        return out
    }

    override fun highestEventId(): Long? {
        db.rawQuery("SELECT MAX(event_id) FROM $TABLE_EVENTS", null).use { c ->
            if (!c.moveToFirst() || c.isNull(0)) return null
            return c.getLong(0)
        }
    }

    private fun android.database.Cursor.getStringOrNull(index: Int): String? =
        if (isNull(index)) null else getString(index)

    /** Fails closed: an event type this build cannot interpret stops the read. */
    class UnknownLedgerEventType(eventId: Long, raw: String) : IllegalStateException(
        "ledger event $eventId has unknown type '$raw' — refusing to project a ledger " +
            "this build does not fully understand",
    )

    companion object {
        const val DATABASE_NAME = "phoneclaw-ledger.db"
        const val VERSION = 1
        const val TABLE_EVENTS = "ledger_events"
        const val TABLE_CHECKPOINTS = "ledger_checkpoints"

        private val CREATE_EVENTS = """
            CREATE TABLE IF NOT EXISTS $TABLE_EVENTS (
                event_id      INTEGER PRIMARY KEY,
                event_type    TEXT    NOT NULL,
                workspace_id  TEXT,
                aggregate_id  TEXT,
                payload_json  TEXT    NOT NULL,
                schema_major  INTEGER NOT NULL,
                schema_minor  INTEGER NOT NULL,
                created_at    INTEGER NOT NULL,
                previous_hash TEXT,
                event_hash    TEXT    NOT NULL
            )
        """.trimIndent()

        private val CREATE_CHECKPOINTS = """
            CREATE TABLE IF NOT EXISTS $TABLE_CHECKPOINTS (
                through_event_id   INTEGER PRIMARY KEY,
                projection_version INTEGER NOT NULL,
                state_digest       TEXT    NOT NULL,
                created_at         INTEGER NOT NULL
            )
        """.trimIndent()

        private val CREATE_EVENT_INDEX =
            "CREATE INDEX IF NOT EXISTS idx_events_workspace ON $TABLE_EVENTS(workspace_id, event_id)"
    }
}
