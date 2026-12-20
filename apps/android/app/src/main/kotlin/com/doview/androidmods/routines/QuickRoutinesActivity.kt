package com.doview.androidmods.routines

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.doview.androidmods.core.RunTarget
import com.doview.androidmods.mods
import com.doview.androidmods.ui.LinkRow
import com.doview.androidmods.ui.ModsTheme
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** Quick Actions opens a local picker. No argument in the launching intent can select a routine. */
class QuickRoutinesActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!mods.routines.unlocked() || !mods.profilePrivacy.allowed()) {
            finish()
            return
        }
        setContent {
            val config by mods.config.collectAsStateWithLifecycle()
            if (config?.routinesEnabled == false) LaunchedEffect(Unit) { finish() }
            if (config?.routinesEnabled == true) ModsTheme(config?.appearance ?: "system") {
                val book = phoneLibrary()
                val error by mods.routines.lastProblem.collectAsStateWithLifecycle()
                if (book != null) Picker(book)
                else if (error != null) AlertDialog(onDismissRequest = ::finish,
                    text = { Text(error.orEmpty()) },
                    confirmButton = { TextButton(onClick = ::finish) { Text("Close") } })
            }
        }
    }

    @Composable
    private fun Picker(book: PhoneLibrary) {
        val runtime = mods.routines
        val scope = rememberCoroutineScope()
        var pending by remember { mutableStateOf<RunTarget?>(null) }
        var setup by remember { mutableStateOf<RunTarget?>(null) }
        var busy by remember { mutableStateOf(false) }
        var problem by remember { mutableStateOf<String?>(null) }
        val selected = pending
        val target = setup
        val plan = remember(target, book.lib) { target?.let { runCatching { book.plan(it) }.getOrNull() } }

        fun request(item: RunTarget) {
            if (busy) return
            pending = null
            problem = null
            val ready = runCatching { book.plan(item) }.getOrNull()
            if (ready == null || !book.state.bindings.keys.containsAll(ready.resources)) {
                setup = item
                return
            }
            busy = true
            scope.launch {
                try {
                    when (val code = runtime.run(this@QuickRoutinesActivity, item, quick = true)) {
                        "ok", "cancelled" -> finish()
                        else -> { setup = item; problem = explain(code) }
                    }
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) { problem = "Could not run this routine. Check device storage." }
                finally { busy = false }
            }
        }
        if (selected != null && book.lib.routines.containsKey(selected.id)) {
            Parameters(book, selected, book.lib.routines.getValue(selected.id).inputs, { pending = null }, ::request)
            return
        }
        fun dismiss() {
            if (busy) runtime.cancel()
            else if (target != null) { setup = null; problem = null }
            else finish()
        }
        AlertDialog(onDismissRequest = ::dismiss,
            title = { Text(if (busy) "Running…" else if (target == null) "Run a routine" else "Check setup") },
            text = {
                if (!busy) Column {
                    problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                    if (target != null) {
                        if (plan == null) Text("The routine changed. Choose it again.")
                        else Column(Modifier.heightIn(max = 400.dp).verticalScroll(rememberScrollState())) { Preview(book, plan) }
                    } else {
                        val choices = book.lib.routines.values.filter { it.id !in book.state.disabled }
                        if (choices.isEmpty()) Text("Enable a routine first.")
                        LazyColumn(Modifier.heightIn(max = 420.dp)) {
                            items(choices, key = { it.id }) { item ->
                                val entry = RunTarget(item.id)
                                val missing = item.inputs.isEmpty() && !book.state.bindings.keys.containsAll(book.plan(entry).resources)
                                LinkRow(item.name, if (missing) "Setup needed" else item.description) {
                                    if (item.inputs.isEmpty()) request(entry) else pending = entry
                                }
                            }
                        }
                    }
                }
            },
            dismissButton = { TextButton(onClick = ::dismiss) {
                Text(if (busy) "Cancel run" else if (target == null) "Close" else "Back")
            } },
            confirmButton = {
                if (!busy && target == null) TextButton(onClick = {
                    startActivity(routinesIntent(this@QuickRoutinesActivity))
                    finish()
                }) { Text("Manage") }
                else if (!busy && target != null && plan != null)
                    TextButton(enabled = book.state.bindings.keys.containsAll(plan.resources), onClick = { request(target) }) { Text("Run") }
            })
    }
}
