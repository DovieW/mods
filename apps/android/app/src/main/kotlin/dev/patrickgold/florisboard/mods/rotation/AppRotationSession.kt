package dev.patrickgold.florisboard.mods.rotation

internal interface RotationSettings {
    val autoRotateEnabled: Boolean
    val canWrite: Boolean
    val ownsChange: Boolean
    fun setAutoRotate(enabled: Boolean): Boolean
    fun saveOwnership(owned: Boolean): Boolean
}

/** Manages one continuous visit to the selected set of apps. */
internal class AppRotationSession(private val settings: RotationSettings) {
    private var inSelectedApp = false

    fun reconcile(selected: Boolean) {
        val entering = selected && !inSelectedApp
        inSelectedApp = selected
        if (settings.ownsChange) {
            if (!settings.autoRotateEnabled || (!selected && settings.setAutoRotate(false))) {
                settings.saveOwnership(false)
            }
            return
        }
        if (!entering || !settings.canWrite || settings.autoRotateEnabled) return

        // Save the restoration marker first so an interrupted process can finish the change.
        if (settings.saveOwnership(true) && !settings.setAutoRotate(true)) {
            settings.saveOwnership(false)
        }
    }
}

internal fun String.rotationPackageSet(): Set<String> =
    split(',').filter(String::isNotEmpty).toSet()
