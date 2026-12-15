package com.doview.androidmods.links

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.verify.domain.DomainVerificationManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.doview.androidmods.core.WebLink
import com.doview.androidmods.ui.notice

internal const val GITHUB = "com.github.android"
private const val SAMPLE = "https://browser.invalid/"

internal data class Handler(val id: String, val name: String)
internal data class Association(val app: Handler, val domains: List<String>, val allowed: Boolean?)
internal data class LinkApps(
    val browsers: List<Handler> = emptyList(),
    val apps: List<Association> = emptyList(),
    val defaultId: String? = null,
    val githubDestination: String? = null,
)

internal fun syncLinkHandler(context: Context, enabled: Boolean) {
    val component = ComponentName(context, OpenLinkActivity::class.java)
    val pm = context.packageManager
    val state = if (enabled) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DEFAULT
    if (pm.getComponentEnabledSetting(component) != state) {
        pm.setComponentEnabledSetting(component, state, PackageManager.DONT_KILL_APP)
    }
}

internal fun webIntent(url: String, target: String? = null) =
    Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE).setPackage(target)

internal fun Context.handlers(url: String, target: String? = null): List<Handler> {
    val pm = packageManager
    return pm.queryIntentActivities(webIntent(url, target), PackageManager.MATCH_DEFAULT_ONLY or PackageManager.MATCH_ALL)
        .filter { it.activityInfo.exported && it.activityInfo.permission == null && it.activityInfo.packageName != packageName }
        .distinctBy { it.activityInfo.packageName }
        .map { Handler(it.activityInfo.packageName, it.activityInfo.applicationInfo.loadLabel(pm).toString()) }
        .sortedBy { it.name.lowercase() }
}

internal fun Context.linkApps(): LinkApps {
    val pm = packageManager
    val browsers = handlers(SAMPLE)
    val current = pm.resolveActivity(webIntent(SAMPLE), PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName
    val installed = pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
        .distinctBy { it.activityInfo.packageName }.filter { it.activityInfo.packageName != packageName }
    val apps = installed.map { item ->
        val id = item.activityInfo.packageName
        val app = Handler(id, item.activityInfo.applicationInfo.loadLabel(pm).toString())
        if (Build.VERSION.SDK_INT >= 31) {
            val state = runCatching {
                getSystemService(DomainVerificationManager::class.java)?.getDomainVerificationUserState(id)
            }.getOrNull()
            Association(app, state?.hostToStateMap?.keys?.sorted().orEmpty(), state?.isLinkHandlingAllowed)
        } else Association(app, emptyList(), null)
    }.sortedWith(compareBy({ it.app.id != GITHUB }, { it.domains.isEmpty() }, { it.app.name.lowercase() }))
    val github = pm.resolveActivity(webIntent("https://github.com/"), PackageManager.MATCH_DEFAULT_ONLY)
        ?.activityInfo?.applicationInfo?.takeIf { it.packageName != "android" }?.loadLabel(pm)?.toString()
    return LinkApps(browsers, apps, current, github)
}

internal fun Context.openAssociation(id: String) {
    val data = Uri.fromParts("package", id, null)
    if (Build.VERSION.SDK_INT >= 31 && runCatching {
        startActivity(Intent(Settings.ACTION_APP_OPEN_BY_DEFAULT_SETTINGS, data))
    }.isSuccess) return
    runCatching { startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, data)) }
        .onFailure { notice("App settings unavailable") }
}

internal fun incomingLink(intent: Intent): Pair<String, WebLink>? {
    if (intent.action != Intent.ACTION_VIEW) return null
    val data = intent.data ?: return null
    val url = data.toString()
    val link = WebLink.parse(url) ?: return null
    if (data.host?.lowercase()?.removeSuffix(".") != link.host) return null
    return url to link
}
