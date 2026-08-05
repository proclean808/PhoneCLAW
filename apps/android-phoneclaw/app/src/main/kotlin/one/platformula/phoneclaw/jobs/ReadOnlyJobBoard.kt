package one.platformula.phoneclaw.jobs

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
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import one.platformula.phoneclaw.core.shell.DexShellState
import one.platformula.phoneclaw.core.shell.ShellIntent

/**
 * Jobs, read-only.
 *
 * There is no cancel, retry, assign, reassign or approve affordance anywhere in
 * this file, and no intent exists that could back one. Selecting a job changes
 * what is displayed and nothing else.
 */
@Composable
fun ReadOnlyJobBoard(
    state: DexShellState,
    onIntent: (ShellIntent) -> Unit,
    modifier: Modifier = Modifier,
) {
    val jobs = state.jobs.filter {
        state.selectedWorkspaceId == null || it.workspaceId == state.selectedWorkspaceId
    }
    if (jobs.isEmpty()) {
        Text("NO JOBS PROJECTED", modifier = modifier.padding(16.dp))
        return
    }
    LazyColumn(modifier) {
        items(jobs, key = { it.jobId }) { job ->
            val label = "${job.title} - ${job.status}" +
                (job.assignedNodeId?.let { " on $it" } ?: " - unassigned")
            Text(
                text = label,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onIntent(ShellIntent.SelectJob(job.jobId)) }
                    .padding(12.dp)
                    .semantics { contentDescription = label },
            )
        }
    }
}
