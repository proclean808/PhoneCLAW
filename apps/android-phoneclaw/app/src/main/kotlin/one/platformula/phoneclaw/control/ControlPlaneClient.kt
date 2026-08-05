package one.platformula.phoneclaw.control

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.IBinder
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import one.platformula.phoneclaw.core.shell.ControlPlaneConnectionState
import one.platformula.phoneclaw.core.shell.DexShellState

/**
 * Binds to [ControlPlaneService] and exposes its snapshots as a cold Flow.
 *
 * Disconnection is a first-class emission, not an exception or a silence. When
 * the service dies the client emits an explicit [ControlPlaneConnectionState.Disconnected]
 * carrying the last acknowledged event id, so the UI can say "stale, last seen
 * event N" instead of quietly showing yesterday's data as if it were current.
 */
class ControlPlaneClient(private val context: Context) {

    fun snapshots(): Flow<DexShellState> = callbackFlow {
        var binder: ControlPlaneBinder? = null

        val connection = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
                val b = service as? ControlPlaneBinder
                if (b == null) {
                    trySend(
                        DexShellState.initial().copy(
                            connection = ControlPlaneConnectionState.Disconnected(
                                reason = "unexpected binder type",
                                lastAcknowledgedEventId = null,
                            ),
                        ),
                    )
                    return
                }
                binder = b
                launch { b.snapshots.collectLatest { trySend(it) } }
            }

            override fun onServiceDisconnected(name: ComponentName?) {
                trySend(
                    DexShellState.initial().copy(
                        connection = ControlPlaneConnectionState.Disconnected(
                            reason = "control plane service disconnected",
                            lastAcknowledgedEventId = binder?.snapshots?.value?.lastAcknowledgedEventId,
                        ),
                    ),
                )
                binder = null
            }
        }

        val intent = Intent(context, ControlPlaneService::class.java)
        val bound = context.bindService(intent, connection, Context.BIND_AUTO_CREATE)
        if (!bound) {
            trySend(
                DexShellState.initial().copy(
                    connection = ControlPlaneConnectionState.Disconnected(
                        reason = "could not bind control plane service",
                        lastAcknowledgedEventId = null,
                    ),
                ),
            )
        }

        awaitClose { runCatching { context.unbindService(connection) } }
    }

    fun reconnect(binder: ControlPlaneBinder?) = binder?.reconnect()
}
