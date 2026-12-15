package com.doview.androidmods.platform

internal const val GOOGLE_MESSAGES = "com.google.android.apps.messaging"
internal const val GOOGLE_MESSAGES_COMPOSER = "$GOOGLE_MESSAGES:id/compose_message_text"

/** All candidates supplied by the Android adapter must already be visible, writable editors. */
internal fun <T : Any> findInsertionEditor(
    packageName: String,
    focused: T?,
    byId: (String) -> List<T>,
    candidates: () -> Sequence<T>,
    resourceId: (T) -> String?,
): T? {
    if (focused != null) return focused
    if (packageName == GOOGLE_MESSAGES) {
        val composers = byId(GOOGLE_MESSAGES_COMPOSER)
        if (composers.isNotEmpty()) return composers.singleOrNull()
    }
    return candidates().filter { field ->
        val id = resourceId(field).orEmpty().substringAfterLast('/')
        id != "url_bar" && (id != "search_src_text" || packageName == "bitpit.launcher")
    }.take(2).singleOrNull()
}
