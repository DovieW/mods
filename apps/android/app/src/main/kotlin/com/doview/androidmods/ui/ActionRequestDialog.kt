package com.doview.androidmods.ui

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject

private val requestJsonFormat = Json { prettyPrint = true }

@Composable
internal fun ActionRequestDialog(
    body: JsonObject,
    caption: String,
    onClose: () -> Unit,
) {
    val context = LocalContext.current
    val formatted = remember(body) { requestJsonFormat.encodeToString(JsonObject.serializer(), body) }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Request JSON") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(caption, style = MaterialTheme.typography.bodySmall)
                SelectionContainer(modifier = Modifier.heightIn(max = 350.dp)) {
                    Text(formatted, Modifier.verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState()),
                        style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace)
                }
            }
        },
        confirmButton = {
            TextButton(onClick = {
                context.getSystemService(ClipboardManager::class.java)
                    .setPrimaryClip(ClipData.newPlainText("Request JSON", formatted))
            }) { Text("Copy JSON") }
        },
        dismissButton = { TextButton(onClick = onClose) { Text("Close") } },
    )
}
