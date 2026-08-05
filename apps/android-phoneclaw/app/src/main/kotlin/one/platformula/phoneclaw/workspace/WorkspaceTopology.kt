package one.platformula.phoneclaw.workspace

import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.Canvas
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import one.platformula.phoneclaw.core.shell.CanvasTransform
import one.platformula.phoneclaw.core.shell.DexShellState
import one.platformula.phoneclaw.core.shell.ShellIntent

/**
 * Hybrid topology view: a Canvas layer for edges and grid, with node cards laid
 * out above it.
 *
 * Pan and zoom emit UpdateCanvasViewport, which is presentation state. No
 * gesture on this surface can assign a job, enroll a node, transfer an
 * artifact, or mutate membership - there is no intent that could carry it.
 *
 * Accessibility: every node is reachable by traversal because each card owns a
 * semantics node with its own contentDescription. Canvas-drawn edges are
 * decorative and are described in the container's summary rather than being
 * individually focusable.
 */
@Composable
fun WorkspaceTopology(
    state: DexShellState,
    onIntent: (ShellIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    val topology = state.topology
    if (topology == null || topology.positions.isEmpty()) {
        Text("NO TOPOLOGY PROJECTED", modifier = modifier.padding(16.dp))
        return
    }

    var transform by remember(topology.workspaceId) { mutableStateOf(CanvasTransform()) }
    val edgeColor = MaterialTheme.colorScheme.outline
    val summary = "Workspace topology: ${topology.positions.size} nodes, " +
        "${topology.edges.size} connections"

    Box(
        modifier
            .fillMaxSize()
            .semantics { contentDescription = summary }
            .pointerInput(topology.workspaceId) {
                detectTransformGestures { _, pan, zoom, _ ->
                    transform = transform.copy(
                        translateX = transform.translateX + pan.x,
                        translateY = transform.translateY + pan.y,
                        scale = (transform.scale * zoom).coerceIn(MIN_SCALE, MAX_SCALE),
                    )
                    onIntent(ShellIntent.UpdateCanvasViewport(topology.workspaceId, transform))
                }
            },
    ) {
        val byId = topology.positions.associateBy { it.nodeId }
        Canvas(Modifier.fillMaxSize()) {
            topology.edges.forEach { edge ->
                val from = byId[edge.fromNodeId] ?: return@forEach
                val to = byId[edge.toNodeId] ?: return@forEach
                drawLine(
                    color = edgeColor,
                    start = Offset(
                        from.x * transform.scale + transform.translateX,
                        from.y * transform.scale + transform.translateY,
                    ),
                    end = Offset(
                        to.x * transform.scale + transform.translateX,
                        to.y * transform.scale + transform.translateY,
                    ),
                    strokeWidth = 2f,
                )
            }
        }
        TopologyNodeLayer(state, topology.workspaceId, onIntent)
    }
}

private const val MIN_SCALE = 0.25f
private const val MAX_SCALE = 4f
