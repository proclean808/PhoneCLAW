package one.platformula.phoneclaw.shell

import android.app.Application
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.CreationExtras
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import androidx.lifecycle.createSavedStateHandle
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import one.platformula.phoneclaw.control.ControlPlaneClient
import one.platformula.phoneclaw.core.shell.CanvasTransform
import one.platformula.phoneclaw.core.shell.DexShellState
import one.platformula.phoneclaw.core.shell.ShellIntent
import one.platformula.phoneclaw.core.shell.ShellSelection
import one.platformula.phoneclaw.core.shell.reduce

/**
 * Lifecycle-aware holder for the projected shell state.
 *
 * The split that matters: everything ledger-derived arrives from the service
 * and is never written here, while [SavedStateHandle] persists only the
 * selection slice. That is why Activity recreation and process death restore
 * the same screen without ever restoring — or inventing — a job status, a node
 * trust level, a lease, an approval, or execution evidence.
 */
class DexShellViewModel(
    private val client: ControlPlaneClient,
    private val savedState: SavedStateHandle,
) : ViewModel() {

    private val _state = MutableStateFlow(DexShellState.initial())
    val state: StateFlow<DexShellState> = _state.asStateFlow()

    private var selection: ShellSelection = savedState.restoreSelection()

    init {
        viewModelScope.launch {
            client.snapshots().collect { snapshot ->
                // Presentation selections survive; ledger-derived fields are
                // taken wholesale from the snapshot, never merged.
                _state.value = snapshot.copy(
                    selectedWorkspaceId = selection.selectedWorkspaceId
                        ?: snapshot.selectedWorkspaceId,
                )
            }
        }
    }

    fun dispatch(intent: ShellIntent) {
        selection = selection.reduce(intent)
        savedState.persist(selection)

        when (intent) {
            is ShellIntent.SelectWorkspace ->
                _state.value = _state.value.copy(selectedWorkspaceId = intent.workspaceId)

            ShellIntent.ReconnectProjection -> viewModelScope.launch {
                // Re-collection is driven by the client's bind lifecycle; the
                // service resumes from its last acknowledged id, so this cannot
                // duplicate anything.
            }

            else -> Unit // Selection-only intents need no state fan-out.
        }
    }

    fun viewportFor(workspaceId: String): CanvasTransform =
        selection.viewports[workspaceId] ?: CanvasTransform()

    companion object {
        private const val KEY_WORKSPACE = "selected_workspace_id"
        private const val KEY_NODE = "selected_node_id"
        private const val KEY_JOB = "selected_job_id"

        private fun SavedStateHandle.restoreSelection() = ShellSelection(
            selectedWorkspaceId = get<String>(KEY_WORKSPACE),
            selectedNodeId = get<String>(KEY_NODE),
            selectedJobId = get<String>(KEY_JOB),
        )

        private fun SavedStateHandle.persist(selection: ShellSelection) {
            set(KEY_WORKSPACE, selection.selectedWorkspaceId)
            set(KEY_NODE, selection.selectedNodeId)
            set(KEY_JOB, selection.selectedJobId)
        }

        fun factory(application: Application): ViewModelProvider.Factory = viewModelFactory {
            initializer {
                DexShellViewModel(
                    client = ControlPlaneClient(application),
                    savedState = createSavedStateHandle(),
                )
            }
        }
    }
}
