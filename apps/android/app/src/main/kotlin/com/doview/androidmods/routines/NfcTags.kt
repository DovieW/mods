package com.doview.androidmods.routines

import android.app.Activity
import android.app.AlertDialog
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.nfc.*
import android.nfc.tech.IsoDep
import android.nfc.tech.MifareUltralight
import android.nfc.tech.Ndef
import android.nfc.tech.NdefFormatable
import android.nfc.tech.NfcV
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import com.doview.androidmods.core.TagPolicy
import com.doview.androidmods.mods
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first

internal fun syncTagDispatch(context: Context, enabled: Boolean) {
    val pm = context.packageManager
    if (!pm.hasSystemFeature(PackageManager.FEATURE_NFC)) return
    fun sync(component: ComponentName, on: Boolean) {
        val next = if (on) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DEFAULT
        if (pm.getComponentEnabledSetting(component) != next)
            pm.setComponentEnabledSetting(component, next, PackageManager.DONT_KILL_APP)
    }
    sync(ComponentName(context, NfcDispatchActivity::class.java), enabled)
    sync(ComponentName(context, "com.doview.androidmods.routines.LinkedTagActivity"), enabled &&
        context.getSharedPreferences("routines-local-v1", Context.MODE_PRIVATE).getBoolean("linked", false))
}

internal val Context.reader: NfcAdapter? get() = getSystemService(NfcManager::class.java)?.defaultAdapter

internal fun NfcAdapter.listen(activity: Activity, read: (Tag) -> Unit) {
    val flags = NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_NFC_V or
        NfcAdapter.FLAG_READER_NFC_B or NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS
    enableReaderMode(activity, { tag -> read(tag) }, flags, null)
}

internal data class TagRead(
    val uid: String?, val token: String?, val prior: List<Byte>, val used: Int,
    val writable: Boolean, val linkable: Boolean
)

internal fun scanTag(tag: Tag): TagRead {
    require(IsoDep.get(tag) == null)
    val ndef = Ndef.get(tag)
    val message = ndef?.use {
        it.connect()
        it.ndefMessage
    }
    val record = message?.records?.singleOrNull()?.takeIf { it.toMimeType() == TagPolicy.MIME }
    val contents = message?.toByteArray() ?: byteArrayOf()
    val linked = NdefFormatable.get(tag) != null || MifareUltralight.get(tag) != null || NfcV.get(tag) != null
    return TagRead(TagPolicy.uid(tag.id ?: byteArrayOf()), record?.payload?.let(TagPolicy::token),
        MessageDigest.getInstance("SHA-256").digest(contents).toList(), contents.size,
        ndef?.isWritable ?: (NdefFormatable.get(tag) != null), linked)
}

/** Only a second, explicitly approved scan of the same unchanged tag can write. */
internal fun writeTag(tag: Tag, first: TagRead, token: ByteArray): String? {
    require(first.writable && first.uid != null && scanTag(tag) == first)
    val message = NdefMessage(NdefRecord.createMime(TagPolicy.MIME, token))
    val ndef = Ndef.get(tag)
    if (ndef == null) {
        requireNotNull(NdefFormatable.get(tag)).use { it.connect(); it.format(message) }
        // Newly formatted tags need discovery again before Android exposes Ndef.
        return null
    }
    ndef.use {
        it.connect()
        require(it.isWritable && it.maxSize >= message.toByteArray().size)
        it.writeNdefMessage(message)
        require(it.ndefMessage?.toByteArray()?.contentEquals(message.toByteArray()) == true)
    }
    return TagPolicy.token(token)
}

/**
 * An exported intent is only a wake-up hint. Never trust parcelled IDs, NDEF data, extras or
 * intents. A fresh reader callback from Android while this activity is resumed is mandatory.
 */
class NfcDispatchActivity : ComponentActivity() {
    private val seen = AtomicBoolean()
    private var timeout: Job? = null
    private var dialog: AlertDialog? = null
    private var handling = false
    private var running = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null || intent.action !in setOf(NfcAdapter.ACTION_NDEF_DISCOVERED,
                NfcAdapter.ACTION_TECH_DISCOVERED) || !mods.routines.unlocked() || !mods.profilePrivacy.allowed())
            finish()
    }

    override fun onResume() {
        super.onResume()
        if (isFinishing || handling) return
        val adapter = reader ?: return finish()
        timeout = lifecycleScope.launch {
            delay(1200)
            if (!handling) {
                dialog = AlertDialog.Builder(this@NfcDispatchActivity).setMessage("Hold the tag near the phone")
                    .setNegativeButton("Cancel") { _, _ -> finish() }.setOnCancelListener { finish() }.show()
                delay(5000)
                finish()
            }
        }
        try {
            adapter.listen(this) { tag ->
                if (seen.compareAndSet(false, true)) lifecycleScope.launch {
                    val scanned = withContext(Dispatchers.IO) { runCatching { scanTag(tag) }.getOrNull() }
                    if (!lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) || isFinishing) return@launch
                    handling = true
                    timeout?.cancel()
                    dialog?.dismiss()
                    runCatching { adapter.disableReaderMode(this@NfcDispatchActivity) }
                    try {
                        if (scanned == null) return@launch finish()
                        val config = withTimeout(3000) { mods.config.filterNotNull().first() }
                        if (!config.nfcActionsEnabled || !config.routinesEnabled) return@launch finish()
                        val book = mods.routines.load()
                        val key = scanned.token ?: scanned.uid
                        val match = book.state.tags.singleOrNull { it.key == key } ?: return@launch finish()
                        if (!lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return@launch finish()
                        when (mods.routines.decision(match)) {
                            "run" -> execute(match, book)
                            "preview" -> {
                                val plan = book.plan(match.target)
                                val steps = plan.lines.joinToString("\n") { "  ".repeat(it.depth - 1) + it.title }
                                dialog = AlertDialog.Builder(this@NfcDispatchActivity)
                                    .setTitle(match.name).setMessage(plan.routine.name + "\n\n" + steps)
                                    .setNegativeButton("Cancel") { _, _ -> finish() }
                                    .setPositiveButton("Run") { _, _ -> lifecycleScope.launch { execute(match, book) } }
                                    .setOnCancelListener { finish() }.show()
                            }
                            else -> finish()
                        }
                    } catch (cancelled: CancellationException) {
                        if (cancelled is TimeoutCancellationException) done("setup") else throw cancelled
                    } catch (_: Exception) { done("setup") }
                }
            }
        } catch (_: Exception) { finish() }
    }

    private suspend fun execute(tag: com.doview.androidmods.core.LinkedTag, reviewed: PhoneLibrary) {
        if (running || isFinishing || !lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return
        running = true
        try {
            done(mods.routines.run(this, tag.target, tag, reviewed = reviewed))
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            done("setup")
        }
    }

    private fun done(code: String) {
        if (code !in setOf("ok", "busy", "cooldown", "cancelled") && !isDestroyed)
            Toast.makeText(this, explain(code), Toast.LENGTH_LONG).show()
        finish()
    }

    override fun onPause() {
        timeout?.cancel()
        runCatching { reader?.disableReaderMode(this) }
        // Leaving a preview invalidates this tap. A running action may open system settings.
        if (!running) {
            dialog?.dismiss()
            finish()
        }
        super.onPause()
    }

    override fun onDestroy() {
        dialog?.dismiss()
        super.onDestroy()
    }
}
