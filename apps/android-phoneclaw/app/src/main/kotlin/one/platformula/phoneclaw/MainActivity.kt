package one.platformula.phoneclaw

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import one.platformula.phoneclaw.shell.DexShellViewModel
import one.platformula.phoneclaw.shell.PhoneClawShell

/**
 * The single, resizable Activity.
 *
 * It holds no state of its own. Every field the UI renders comes from the
 * ViewModel's StateFlow, which is itself a projection of the ledger — so
 * recreation on DeX resize, rotation, display attach/detach or process death
 * rebuilds the same screen without the Activity needing to remember anything.
 */
class MainActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                val vm: DexShellViewModel = viewModel(factory = DexShellViewModel.factory(application))
                val state by vm.state.collectAsStateWithLifecycle()
                PhoneClawShell(state = state, onIntent = vm::dispatch)
            }
        }
    }
}
