// PlatFormula.ONE — Termux gateway bridge (native side).
// SOURCE ONLY — not compiled in the preview app.
//
// This runs as a foreground service. It listens on a loopback HTTP port
// (default 8788, configurable via SharedPreferences) and forwards allowlisted
// capability invocations to Termux via the RUN_COMMAND intent. It captures
// stdout/stderr/exit code from Termux's response file descriptors, evaluates
// postconditions, and returns a structured JSON response the JS control-plane
// consumes as-is.

package one.platformula.native.gateway

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.*
import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Contract this service honours:
 *
 *   POST http://127.0.0.1:<port>/exec
 *   Authorization: Bearer <token>
 *   {
 *     "capability_id": "fs.list",
 *     "executable": "ls",
 *     "args": { "path": "." },
 *     "cwd": "~/workspace",
 *     "timeout_ms": 15000,
 *     "verifications": [ { "kind": "exit_code_zero", "args": {} } ],
 *     "nonce": "...",
 *     "issued_at": "..."
 *   }
 *
 *   → 200 OK
 *   {
 *     "ok": true,
 *     "exit_code": 0,
 *     "stdout": "...",
 *     "stderr": "",
 *     "duration_ms": 87,
 *     "artifacts": [],
 *     "verifications": [ {"kind":"exit_code_zero","passed":true,"detail":"exit_code=0"} ],
 *     "server_version": "gw-1.0.0"
 *   }
 */
class TermuxGatewayService : Service() {

  companion object {
    const val CHANNEL_ID = "pf1_gateway"
    const val NOTIF_ID = 8801
    const val MAX_STDOUT_BYTES = 128 * 1024
    const val MAX_STDERR_BYTES = 128 * 1024
    const val PORT_DEFAULT = 8788
  }

  private var scope: CoroutineScope? = null
  private var httpServer: LoopbackHttpServer? = null
  private lateinit var allowlist: Set<String>
  private lateinit var authTokenSha256: ByteArray

  override fun onCreate() {
    super.onCreate()
    startForeground(NOTIF_ID, buildNotif())
    scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
    allowlist = loadAllowlist(this)
    authTokenSha256 = loadAuthTokenDigest(this)
    httpServer = LoopbackHttpServer(port = PORT_DEFAULT, handler = ::handle).also { it.start(scope!!) }
  }

  override fun onDestroy() {
    httpServer?.stop()
    scope?.cancel()
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun buildNotif(): Notification {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
      nm.createNotificationChannel(NotificationChannel(CHANNEL_ID, "PlatFormula gateway", NotificationManager.IMPORTANCE_LOW))
    }
    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(android.R.drawable.ic_menu_manage)
      .setContentTitle("PlatFormula gateway")
      .setContentText("Listening on 127.0.0.1:$PORT_DEFAULT · policy-gated")
      .setOngoing(true)
      .build()
  }

  /**
   * The one and only entry point. Enforces:
   *  1. Authorization: Bearer <token> matches a stored SHA-256 hash.
   *  2. capability_id ∈ allowlist.
   *  3. Argument type check (delegated to CapabilityRegistry).
   *  4. Nonce uniqueness (Set, cleared every 5 min).
   *  5. Execution via TermuxRunCommand.execute(); captures stdout/stderr/exit.
   *  6. Postcondition evaluation, verbatim reporting.
   */
  private suspend fun handle(request: GatewayRequest, bearer: String?): GatewayResponse {
    if (bearer == null || !constantTimeEquals(sha256(bearer), authTokenSha256)) {
      return GatewayResponse.error(-401, "auth failed")
    }
    if (request.capability_id !in allowlist) {
      return GatewayResponse.error(-403, "capability not allowlisted: ${request.capability_id}")
    }
    val argErr = CapabilityRegistry.validate(request.capability_id, request.args)
    if (argErr != null) {
      return GatewayResponse.error(-422, "arg validation failed: $argErr")
    }
    if (!NonceTracker.consume(request.nonce)) {
      return GatewayResponse.error(-409, "duplicate or expired nonce")
    }
    val start = System.currentTimeMillis()
    val res = TermuxRunCommand.execute(
      context = this,
      capabilityId = request.capability_id,
      executable = request.executable,
      args = request.args,
      cwd = request.cwd,
      timeoutMs = request.timeout_ms,
      maxStdout = MAX_STDOUT_BYTES,
      maxStderr = MAX_STDERR_BYTES,
    )
    val duration = System.currentTimeMillis() - start
    val verifications = Postconditions.evaluate(request.verifications, res)
    return GatewayResponse(
      ok = res.exitCode == 0 && verifications.all { it.passed },
      exit_code = res.exitCode,
      stdout = res.stdout,
      stderr = res.stderr,
      duration_ms = duration,
      artifacts = res.artifacts,
      verifications = verifications,
      server_version = BuildConfig.VERSION_NAME,
    )
  }
}

// ---------------------------------------------------------------------------
// Supporting types (skeleton — real implementations are straightforward).
// ---------------------------------------------------------------------------

data class GatewayRequest(
  val capability_id: String,
  val executable: String,
  val args: Map<String, Any?>,
  val cwd: String?,
  val timeout_ms: Int,
  val verifications: List<VerificationSpec>,
  val nonce: String,
  val issued_at: String,
)

data class VerificationSpec(val kind: String, val args: Map<String, Any?>)

data class Verification(val kind: String, val passed: Boolean, val detail: String)

data class GatewayResponse(
  val ok: Boolean,
  val exit_code: Int,
  val stdout: String,
  val stderr: String,
  val duration_ms: Long,
  val artifacts: List<String>,
  val verifications: List<Verification>,
  val server_version: String,
) {
  companion object {
    fun error(exit: Int, msg: String) = GatewayResponse(
      ok = false, exit_code = exit, stdout = "", stderr = msg, duration_ms = 0,
      artifacts = emptyList(),
      verifications = listOf(Verification("gateway.contract", false, msg)),
      server_version = BuildConfig.VERSION_NAME,
    )
  }
}

// Auth helpers ---------------------------------------------------------------

private fun sha256(s: String): ByteArray =
  MessageDigest.getInstance("SHA-256").digest(s.toByteArray(Charsets.UTF_8))

private fun constantTimeEquals(a: ByteArray, b: ByteArray): Boolean {
  if (a.size != b.size) return false
  var r = 0
  for (i in a.indices) r = r or (a[i].toInt() xor b[i].toInt())
  return r == 0
}

// Placeholders — real files live alongside this one, omitted here for brevity.
object BuildConfig { const val VERSION_NAME = "gw-1.0.0" }
private fun loadAllowlist(ctx: Context): Set<String> = TODO()
private fun loadAuthTokenDigest(ctx: Context): ByteArray = TODO()
object CapabilityRegistry { fun validate(id: String, args: Map<String, Any?>): String? = TODO() }
object NonceTracker { fun consume(n: String): Boolean = TODO() }
object TermuxRunCommand {
  data class Result(val exitCode: Int, val stdout: String, val stderr: String, val artifacts: List<String>)
  fun execute(context: Context, capabilityId: String, executable: String, args: Map<String, Any?>,
              cwd: String?, timeoutMs: Int, maxStdout: Int, maxStderr: Int): Result = TODO()
}
object Postconditions {
  fun evaluate(specs: List<VerificationSpec>, res: TermuxRunCommand.Result): List<Verification> = TODO()
}
class LoopbackHttpServer(val port: Int, val handler: suspend (GatewayRequest, String?) -> GatewayResponse) {
  fun start(scope: CoroutineScope) = TODO()
  fun stop() = TODO()
}
