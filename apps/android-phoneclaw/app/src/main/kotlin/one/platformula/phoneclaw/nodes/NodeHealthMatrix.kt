package one.platformula.phoneclaw.nodes

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import one.platformula.phoneclaw.core.shell.DexShellState
import one.platformula.phoneclaw.core.shell.ShellIntent

/**
 * Node health grid.
 *
 * UNKNOWN is rendered as UNKNOWN. The shell never promotes missing telemetry to
 * a healthy-looking default.
 */
@Composable
fun NodeHealthMatrix(
    state: DexShellState,
    onIntent: (ShellIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    val nodes = state.nodes.filter {
        state.selectedWorkspaceId == null || it.workspaceId == state.selectedWorkspaceId
    }
    if (nodes.isEmpty()) {
        Text("NO NODES PROJECTED", modifier = modifier.padding(16.dp))
        return
    }
    LazyVerticalGrid(columns = GridCells.Adaptive(minSize = 180.dp), modifier = modifier) {
        items(nodes, key = { it.nodeId }) { node ->
            val label = "${node.label}: health ${node.health}, trust ${node.trust}"
            Text(
                text = label,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier
                    .clickable { onIntent(ShellIntent.SelectNode(node.nodeId)) }
                    .padding(12.dp)
                    .semantics { contentDescription = label },
            )
        }
    }
}
