package one.platformula.phoneclaw.shell

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import one.platformula.phoneclaw.core.shell.ControlPlaneConnectionState
import one.platformula.phoneclaw.core.shell.DexShellState

/**
 * Always-visible truth about whether the projection is current.
 *
 * Every non-connected state is spelled out. There is deliberately no "assume
 * fine" rendering: if the shell cannot confirm it is live, it says so, because
 * a stale topology that looks live is the failure mode this whole milestone is
 * designed to prevent.
 */
@Composable
fun ConnectionStatusBar(state: DexShellState, modifier: Modifier = Modifier) {
    val (text, container) = when (val c = state.connection) {
        is ControlPlaneConnectionState.Connected ->
            "Connected - through event ${state.lastAcknowledgedEventId ?: 0}" to
                MaterialTheme.colorScheme.secondaryContainer

        is ControlPlaneConnectionState.Connecting ->
            "Connecting to control plane" to MaterialTheme.colorScheme.surfaceVariant

        is ControlPlaneConnectionState.Disconnected ->
            "DISCONNECTED - ${c.reason}. Showing stale projection through event " +
                "${c.lastAcknowledgedEventId ?: 0}" to MaterialTheme.colorScheme.errorContainer

        is ControlPlaneConnectionState.IncompatibleSchema ->
            "INCOMPATIBLE LEDGER SCHEMA - expected major ${c.expectedMajor}, " +
                "found ${c.receivedMajor}. Projection stopped." to
                MaterialTheme.colorScheme.errorContainer

        is ControlPlaneConnectionState.LedgerUnreadable ->
            "LEDGER UNREADABLE - ${c.detail}. Projection stopped." to
                MaterialTheme.colorScheme.errorContainer
    }

    Text(
        text = text,
        style = MaterialTheme.typography.labelLarge,
        modifier = modifier
            .fillMaxWidth()
            .background(container)
            .padding(12.dp)
            .semantics {
                contentDescription = text
                liveRegion = LiveRegionMode.Polite
            },
    )
}
