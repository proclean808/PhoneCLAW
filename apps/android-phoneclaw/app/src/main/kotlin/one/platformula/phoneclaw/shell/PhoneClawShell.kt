package one.platformula.phoneclaw.shell

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.adaptive.currentWindowAdaptiveInfo
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.window.core.layout.WindowWidthSizeClass
import one.platformula.phoneclaw.core.shell.DexShellState
import one.platformula.phoneclaw.core.shell.ShellIntent
import one.platformula.phoneclaw.jobs.ReadOnlyJobBoard
import one.platformula.phoneclaw.nodes.NodeHealthMatrix
import one.platformula.phoneclaw.workspace.WorkspaceNavigator
import one.platformula.phoneclaw.workspace.WorkspaceTopology

/** Which primary surface the compact and medium layouts are showing. */
enum class ShellPane { TOPOLOGY, JOBS, NODES }

/**
 * The adaptive root.
 *
 * Sizing comes from [currentWindowAdaptiveInfo], i.e. the current *application
 * window* — not the physical display. Under DeX the app is a resizable window
 * on a large screen, so display metrics would report "expanded" for a window
 * the user has dragged down to phone width.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PhoneClawShell(
    state: DexShellState,
    onIntent: (ShellIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    val widthClass = currentWindowAdaptiveInfo().windowSizeClass.windowWidthSizeClass
    var pane by rememberSaveable { mutableStateOf(ShellPane.TOPOLOGY) }

    when (widthClass) {
        WindowWidthSizeClass.EXPANDED -> ExpandedLayout(state, pane, onIntent) { pane = it }
        WindowWidthSizeClass.MEDIUM -> MediumLayout(state, pane, onIntent) { pane = it }
        else -> CompactLayout(state, pane, onIntent) { pane = it }
    }
}

@Composable
private fun ExpandedLayout(
    state: DexShellState,
    pane: ShellPane,
    onIntent: (ShellIntent) -> Unit,
    onPane: (ShellPane) -> Unit,
) {
    Row(Modifier.fillMaxSize()) {
        NavigationRail {
            ShellPane.entries.forEach { p ->
                NavigationRailItem(
                    selected = pane == p,
                    onClick = { onPane(p) },
                    icon = {},
                    label = { Text(p.label()) },
                    modifier = Modifier.semantics { contentDescription = p.label() },
                )
            }
        }
        Column(Modifier.width(280.dp)) {
            ConnectionStatusBar(state)
            WorkspaceNavigator(state, onIntent, Modifier.fillMaxWidth())
        }
        Column(Modifier.fillMaxSize()) {
            WorkspaceTopology(state, onIntent, Modifier.fillMaxWidth().padding(8.dp))
            ReadOnlyJobBoard(state, onIntent, Modifier.fillMaxWidth().padding(8.dp))
            NodeHealthMatrix(state, onIntent, Modifier.fillMaxWidth().padding(8.dp))
        }
    }
}

@Composable
private fun MediumLayout(
    state: DexShellState,
    pane: ShellPane,
    onIntent: (ShellIntent) -> Unit,
    onPane: (ShellPane) -> Unit,
) {
    Row(Modifier.fillMaxSize()) {
        NavigationRail {
            ShellPane.entries.forEach { p ->
                NavigationRailItem(
                    selected = pane == p,
                    onClick = { onPane(p) },
                    icon = {},
                    label = { Text(p.label()) },
                )
            }
        }
        Column(Modifier.fillMaxSize()) {
            ConnectionStatusBar(state)
            PrimaryPane(state, pane, onIntent, Modifier.fillMaxSize())
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CompactLayout(
    state: DexShellState,
    pane: ShellPane,
    onIntent: (ShellIntent) -> Unit,
    onPane: (ShellPane) -> Unit,
) {
    Scaffold(
        topBar = { TopAppBar(title = { Text("PhoneCLAW") }) },
        bottomBar = {
            NavigationBar {
                ShellPane.entries.forEach { p ->
                    NavigationBarItem(
                        selected = pane == p,
                        onClick = { onPane(p) },
                        icon = {},
                        label = { Text(p.label()) },
                    )
                }
            }
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            // Status is never clipped in compact: a stale projection the user
            // cannot see is worse than no projection at all.
            ConnectionStatusBar(state)
            PrimaryPane(state, pane, onIntent, Modifier.fillMaxSize())
        }
    }
}

@Composable
private fun PrimaryPane(
    state: DexShellState,
    pane: ShellPane,
    onIntent: (ShellIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    when (pane) {
        ShellPane.TOPOLOGY -> WorkspaceTopology(state, onIntent, modifier)
        ShellPane.JOBS -> ReadOnlyJobBoard(state, onIntent, modifier)
        ShellPane.NODES -> NodeHealthMatrix(state, onIntent, modifier)
    }
}

private fun ShellPane.label(): String = when (this) {
    ShellPane.TOPOLOGY -> "Topology"
    ShellPane.JOBS -> "Jobs"
    ShellPane.NODES -> "Nodes"
}
