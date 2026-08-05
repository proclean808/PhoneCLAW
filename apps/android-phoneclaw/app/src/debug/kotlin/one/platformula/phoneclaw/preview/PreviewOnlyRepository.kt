package one.platformula.phoneclaw.preview

import one.platformula.phoneclaw.core.shell.ControlPlaneConnectionState
import one.platformula.phoneclaw.core.shell.DexShellState
import one.platformula.phoneclaw.core.shell.JobProjection
import one.platformula.phoneclaw.core.shell.JobStatus
import one.platformula.phoneclaw.core.shell.NodeHealth
import one.platformula.phoneclaw.core.shell.NodeProjection
import one.platformula.phoneclaw.core.shell.NodeTrust
import one.platformula.phoneclaw.core.shell.WorkspaceProjection

/**
 * Deterministic fixtures for Compose previews and isolated UI tests ONLY.
 *
 * This file lives in the `debug` source set. It is not compiled into the
 * release variant at all, so its absence from production is structural rather
 * than a rule someone can waive. `:app:releaseDependencyAudit` additionally
 * fails the build if any release class references this package.
 *
 * It must never satisfy production acceptance. Nothing here is evidence of
 * anything: the node below is labelled UNKNOWN health precisely so a screenshot
 * of a preview can never be mistaken for a healthy live device.
 */
object PreviewOnlyRepository {

    fun sampleState(): DexShellState = DexShellState(
        connection = ControlPlaneConnectionState.Disconnected(
            reason = "PREVIEW FIXTURE - not connected to any control plane",
            lastAcknowledgedEventId = null,
        ),
        lastAcknowledgedEventId = null,
        selectedWorkspaceId = "preview-ws",
        workspaces = listOf(
            WorkspaceProjection("preview-ws", "PREVIEW WORKSPACE", nodeCount = 1, activeJobCount = 1),
        ),
        nodes = listOf(
            NodeProjection(
                nodeId = "preview-node",
                workspaceId = "preview-ws",
                label = "PREVIEW NODE",
                health = NodeHealth.UNKNOWN,
                trust = NodeTrust.UNKNOWN,
                lastSeenEpochMillis = null,
            ),
        ),
        jobs = listOf(
            JobProjection(
                jobId = "preview-job",
                workspaceId = "preview-ws",
                title = "PREVIEW JOB",
                status = JobStatus.UNKNOWN,
                assignedNodeId = null,
                submittedAtEpochMillis = 0L,
            ),
        ),
        approvals = emptyList(),
        topology = null,
        projectionVersion = 0,
    )
}
