package one.platformula.phoneclaw.workspace

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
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
 * Focusable node cards over the canvas.
 *
 * Kept as ordinary composables rather than canvas drawings precisely so
 * keyboard traversal and screen readers reach every node - a node painted onto
 * a Canvas would be invisible to accessibility services.
 */
@Composable
fun TopologyNodeLayer(
    state: DexShellState,
    workspaceId: String,
    onIntent: (ShellIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    val nodes = state.nodes.filter { it.workspaceId == workspaceId }
    Column(modifier) {
        nodes.forEach { node ->
            val label = "Node ${node.label}, health ${node.health}, trust ${node.trust}"
            Text(
                text = label,
                style = MaterialTheme.typography.labelMedium,
                modifier = Modifier
                    .clickable { onIntent(ShellIntent.SelectNode(node.nodeId)) }
                    .padding(8.dp)
                    .semantics { contentDescription = label },
            )
        }
    }
}
