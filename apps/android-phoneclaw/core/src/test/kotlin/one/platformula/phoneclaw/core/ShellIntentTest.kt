package one.platformula.phoneclaw.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import one.platformula.phoneclaw.core.ledger.LedgerProjection
import one.platformula.phoneclaw.core.ledger.ProjectionResult
import one.platformula.phoneclaw.core.shell.CanvasTransform
import one.platformula.phoneclaw.core.shell.ControlPlaneConnectionState
import one.platformula.phoneclaw.core.shell.DexShellState
import one.platformula.phoneclaw.core.shell.IntentEffect
import one.platformula.phoneclaw.core.shell.ShellIntent
import one.platformula.phoneclaw.core.shell.ShellSelection
import one.platformula.phoneclaw.core.shell.effect
import one.platformula.phoneclaw.core.shell.reduce

/**
 * D0's central safety claim: no shell intent can alter execution state.
 *
 * These assertions are exhaustive rather than illustrative — `ShellIntent` is
 * sealed in this module, so the `when` in `effect()` cannot compile if a future
 * intent is added without classifying it.
 */
class ShellIntentTest {

    @Test
    fun `every intent is presentation only or a projection reconnect`() {
        val all = listOf(
            ShellIntent.SelectWorkspace("ws1"),
            ShellIntent.SelectNode("n1"),
            ShellIntent.SelectJob("j1"),
            ShellIntent.UpdateCanvasViewport("ws1", CanvasTransform(1f, 2f, 1.5f)),
            ShellIntent.ReconnectProjection,
        )
        all.forEach { intent ->
            val effect = intent.effect()
            assertTrue(
                effect == IntentEffect.PRESENTATION_ONLY ||
                    effect == IntentEffect.PROJECTION_RECONNECT,
                "intent $intent claimed an effect beyond D0's permitted set",
            )
        }
    }

    @Test
    fun `no execution intent type exists in the sealed hierarchy`() {
        val permitted = setOf(
            "SelectWorkspace", "SelectNode", "SelectJob",
            "UpdateCanvasViewport", "ReconnectProjection",
        )
        val declared = ShellIntent::class.sealedSubclasses.mapNotNull { it.simpleName }.toSet()
        assertEquals(
            permitted, declared,
            "D0 forbids execution intents; ShellIntent gained or lost a case",
        )
    }

    @Test
    fun `reducing every intent leaves ledger derived state untouched`() {
        val events = LedgerProjectionFixtures.chain()
        val projected = LedgerProjection().project(events) as ProjectionResult.Projected
        val before = projected.value

        var selection = ShellSelection()
        listOf(
            ShellIntent.SelectWorkspace("ws1"),
            ShellIntent.SelectNode("n1"),
            ShellIntent.SelectJob("j1"),
            ShellIntent.UpdateCanvasViewport("ws1", CanvasTransform(9f, 9f, 3f)),
            ShellIntent.ReconnectProjection,
        ).forEach { selection = selection.reduce(it) }

        // The projection is untouched: reduce() is not even given access to it.
        val after = LedgerProjection().project(events) as ProjectionResult.Projected
        assertEquals(projected.digest, after.digest)
        assertEquals(before, after.value)
    }

    @Test
    fun `canvas viewport changes are presentation state only`() {
        val selection = ShellSelection().reduce(
            ShellIntent.UpdateCanvasViewport("ws1", CanvasTransform(5f, 6f, 2f)),
        )
        assertEquals(CanvasTransform(5f, 6f, 2f), selection.viewports["ws1"])
        assertEquals(IntentEffect.PRESENTATION_ONLY, ShellIntent
            .UpdateCanvasViewport("ws1", CanvasTransform()).effect())
    }

    @Test
    fun `selection is idempotent so recreation cannot duplicate commands`() {
        val intent = ShellIntent.SelectWorkspace("ws1")
        val once = ShellSelection().reduce(intent)
        val twice = once.reduce(intent)
        assertEquals(once, twice, "replaying an intent must not compound state")
    }

    @Test
    fun `initial state is connecting and empty rather than fabricated healthy`() {
        val initial = DexShellState.initial()
        assertTrue(initial.connection is ControlPlaneConnectionState.Connecting)
        assertTrue(initial.workspaces.isEmpty())
        assertTrue(initial.nodes.isEmpty())
        assertEquals(null, initial.lastAcknowledgedEventId)
    }

    @Test
    fun `disconnected state with prior data reports itself stale`() {
        val state = DexShellState.initial().copy(
            connection = ControlPlaneConnectionState.Disconnected("service died", 12),
            projectionVersion = 5,
        )
        assertTrue(state.isStale)
    }

    @Test
    fun `connected state is not stale`() {
        val state = DexShellState.initial().copy(
            connection = ControlPlaneConnectionState.Connected,
            projectionVersion = 5,
        )
        assertTrue(!state.isStale)
    }
}
