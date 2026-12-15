package com.doview.androidmods.ui

import android.content.Intent
import android.provider.Settings
import android.view.inputmethod.InputMethodManager
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.doview.androidmods.core.ModsConfig

@Composable
internal fun keyboardSelected(): Boolean {
    val context = LocalContext.current
    fun selected() = Settings.Secure.getString(context.contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD)
        ?.let(android.content.ComponentName::unflattenFromString)?.className ==
        com.doview.androidmods.keyboard.ModsKeyboard::class.java.name
    var chosen by remember { mutableStateOf(selected()) }
    androidx.lifecycle.compose.LifecycleResumeEffect(context) {
        chosen = selected()
        val uri = Settings.Secure.getUriFor(Settings.Secure.DEFAULT_INPUT_METHOD)
        val observer = object : android.database.ContentObserver(android.os.Handler(android.os.Looper.getMainLooper())) {
            override fun onChange(selfChange: Boolean) { chosen = selected() }
        }
        context.contentResolver.registerContentObserver(uri, false, observer)
        onPauseOrDispose { context.contentResolver.unregisterContentObserver(observer) }
    }
    return chosen
}

@Composable
internal fun KeyboardScreen(config: ModsConfig, edit: ((ModsConfig) -> ModsConfig) -> Unit) {
    val context = LocalContext.current
    var preview by remember { mutableStateOf("") }
    var error by remember { mutableStateOf(false) }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("Dovie’s Keyboard", style = MaterialTheme.typography.titleLarge)
        Text("Enable the English keyboard in Android, then choose it below. Use the globe key to switch back at any time.")
        Button(onClick = {
            error = runCatching { context.startActivity(Intent(Settings.ACTION_INPUT_METHOD_SETTINGS)) }.isFailure
        }) { Text("Open keyboard settings") }
        OutlinedButton(onClick = {
            context.getSystemService(InputMethodManager::class.java).showInputMethodPicker()
        }) { Text("Choose keyboard") }
        if (error) Text("Open the keyboard list in Android Settings.", color = MaterialTheme.colorScheme.error)
        OutlinedTextField(preview, { preview = it }, label = { Text("Try typing here") }, modifier = Modifier.fillMaxWidth())
        Text("Typing stays on this device. Drag the space bar to move the cursor. Double-tap Shift for Caps Lock.")
        Toggle("Number row", config.keyboardNumbers) { value -> edit { it.copy(keyboardNumbers = value) } }
        Toggle("Capitalize sentences", config.keyboardCapitalization) { value -> edit { it.copy(keyboardCapitalization = value) } }
        Toggle("Key vibrations", config.keyboardHaptics) { value -> edit { it.copy(keyboardHaptics = value) } }
        Toggle("Dictation, Clipboard and Images", config.keyboardTools) { value -> edit { it.copy(keyboardTools = value) } }
        Text("Paste inserts the current clipboard item. Clipboard opens history. Dictate uses the same dock as Volume Down.")
        Text("If images fail in an app, hold Images there to use clipboard paste until the app updates. Hold again to restore automatic delivery.")
        Text("These keys use your existing Android Mods permissions. Volume Down still starts dictation. Check attachments before sending.")
    }
}
