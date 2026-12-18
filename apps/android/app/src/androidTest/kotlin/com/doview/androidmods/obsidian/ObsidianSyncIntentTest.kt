package com.doview.androidmods.obsidian

import android.content.ClipData
import android.content.Intent
import android.net.Uri
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Test

class ObsidianSyncIntentTest {
    @Test fun syncIntentIsOnlyAnEntryPoint() {
        val uri = "androidmods://obsidian/sync"
        fun link(value: String = uri) = Intent(Intent.ACTION_VIEW, Uri.parse(value))
        check(syncRequest(link()))
        check(!syncRequest(link().setAction(Intent.ACTION_SEND)))
        check(!syncRequest(link().addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)))
        check(!syncRequest(link().apply { clipData = ClipData.newPlainText("untrusted", "input") }))
        check(!syncRequest(link("$uri?repository=other")))
        check(!syncRequest(link("$uri#other")))
        check(!syncRequest(link("androidmods://obsidian/other")))
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val component = link().setPackage(context.packageName).addCategory(Intent.CATEGORY_BROWSABLE)
            .resolveActivity(context.packageManager)
        check(component?.className == ObsidianSyncActivity::class.java.name)
    }
}
