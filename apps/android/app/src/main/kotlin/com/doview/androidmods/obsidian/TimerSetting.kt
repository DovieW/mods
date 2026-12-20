package com.doview.androidmods.obsidian

import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.text.input.KeyboardType

@Composable
internal fun TimerSetting(label: String, value: Int, minimum: Int, idle: Boolean, update: (Int) -> Unit) {
    var input by rememberSaveable { mutableStateOf<String?>(null) }
    val seconds = minimum == 0
    val unit = if (seconds) "seconds" else "minutes"
    val maximum = if (seconds) 3600 else 1440
    val zero = if (seconds) "Immediate" else "Off"
    TextButton({ input = value.toString() }, enabled = idle) {
        Text("$label · " + if (value == 0) zero else "$value $unit")
    }
    val text = input ?: return
    val number = text.toIntOrNull()
    val valid = number != null && (number == 0 || number in minimum..maximum)
    AlertDialog(onDismissRequest = { input = null }, title = { Text(label) },
        text = {
            OutlinedTextField(text, { input = it }, singleLine = true, isError = !valid,
                label = { Text(if (seconds) "Seconds" else "Minutes") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                supportingText = { Text("${minimum.coerceAtLeast(1)}–$maximum $unit or 0 for $zero") })
        },
        confirmButton = { TextButton({ update(checkNotNull(number)); input = null }, enabled = valid && idle) { Text("Apply") } },
        dismissButton = { TextButton({ input = null }) { Text("Cancel") } })
}
