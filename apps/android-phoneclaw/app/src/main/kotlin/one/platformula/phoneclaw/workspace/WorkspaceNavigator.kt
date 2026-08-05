package one.platformula.phoneclaw.workspace

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import one.platformula.phoneclaw.core.shell.DexShellState
import one.platformula.phoneclaw.core.shell.ShellIntent

/** Workspace list. Selecting one is presentation state and nothing more. */
@Composable
fun WorkspaceNavigator(
    state: DexShellState,
    onIntent: (ShellIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (state.workspaces.isEmpty()) {
        Text(
            text = "NO WORKSPACES PROJECTED",
            style = MaterialTheme.typography.bodyMedium,
            modifier = modifier.padding(16.dp),
        )
        return
    }
    LazyColumn(modifier) {
        items(state.workspaces, key = { it.workspaceId }) { ws ->
            val isSelected = ws.workspaceId == state.selectedWorkspaceId
            val label = "${ws.name}: ${ws.nodeCount} nodes, ${ws.activeJobCount} active jobs"
            Text(
                text = label,
                style = MaterialTheme.typography.bodyLarge,
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onIntent(ShellIntent.SelectWorkspace(ws.workspaceId)) }
                    .padding(16.dp)
                    .semantics {
                        contentDescription = label
                        selected = isSelected
                    },
            )
        }
    }
}
