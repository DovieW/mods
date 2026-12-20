package com.doview.androidmods.obsidian

// Open has its own slot so a delayed Leave or Capture cannot stop an in-flight pull.
// Preserve the existing interval, delayed and manual IDs across upgrades.
internal fun vaultJobId(id: String, reason: String) = (id.hashCode() and 0x0fffffff) or when (reason) {
    "Interval" -> 0x30000000
    "Manual" -> 0x50000000
    "Reconcile" -> 0x20000000
    "Active" -> 0x10000000
    "Open" -> 0x60000000
    else -> 0x40000000
}

internal class ObsidianTransitions {
    private var inside = false

    fun change(pkg: String): String? {
        if (pkg.isBlank() || pkg == "com.android.systemui") return null
        val entering = pkg == "md.obsidian"
        if (inside == entering) return null
        inside = entering
        return if (entering) "Open" else "Leave"
    }
}
