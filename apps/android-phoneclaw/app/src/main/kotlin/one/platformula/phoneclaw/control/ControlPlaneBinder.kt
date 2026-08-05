package one.platformula.phoneclaw.control

import android.os.Binder
import one.platformula.phoneclaw.core.shell.DexShellState
import kotlinx.coroutines.flow.StateFlow

/**
 * Local Binder for same-process binding.
 *
 * The Activity and the service share a process in D0, so a local Binder is the
 * honest choice — AIDL would add a marshalling boundary that buys nothing and
 * obscures the fact that this is a read path. The interface below is
 * intentionally shaped so an AIDL boundary could replace it later without the
 * ViewModel changing: it exposes a snapshot flow and nothing else.
 *
 * There is no method here that writes. A client holding this binder cannot
 * append a ledger event, start a job, or approve anything.
 */
class ControlPlaneBinder(private val service: ControlPlaneService) : Binder() {

    /** Ordered, immutable snapshots. Never null, never partially applied. */
    val snapshots: StateFlow<DexShellState> get() = service.snapshots

    /** Ask the service to rebuild its subscription from the last acknowledged id. */
    fun reconnect() = service.reconnect()

    /** Record that the client has rendered through [eventId]. */
    fun acknowledge(eventId: Long) = service.acknowledge(eventId)
}
