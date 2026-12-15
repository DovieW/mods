package com.doview.androidmods.core

enum class MonseyTrailsRoute(val title: String, val section: String, private vararg val aliases: String) {
    NEW_SQUARE("New Square", "NY-new-square"),
    MONSEY("Monsey", "NY-monsey"),
    BORO_PARK("Boro Park", "NY-boro-park", "Borough Park"),
    WILLIAMSBURG("Williamsburg", "NY-williamsburg"),
    MANHATTAN("Manhattan", "NY-manhattan"),
    WALL_STREET("Wall Street", "NY-wall-street"),
    BH("B&H", "NY-bh", "B&H Photo", "B and H", "B and H Photo"),
    KIRYAS_YOEL("Kiryas Yoel", "KJ-kiryas-yoel", "Kiryas Joel", "KJ", "KJ Express Kiryas Yoel"),
    KJ_MONSEY("KJ Express Monsey", "KJ-monsey", "KJ Monsey"),
    WESTGATE("Lakewood Westgate", "LE-lakewood-westgate", "Westgate"),
    SQUANKUM_KENNEDY("Lakewood Squankum and Kennedy", "LE-lakewood-sq-kennedy", "Squankum and Kennedy", "Lakewood Sq. Kennedy"),
    FLATBUSH("Lakewood Express Flatbush", "LE-flatbush", "Flatbush"),
    LAKEWOOD_BORO_PARK("Lakewood Express Boro Park", "LE-boro-park", "Lakewood Boro Park", "Lakewood Borough Park");

    companion object {
        val routeNames get() = entries.joinToString { it.title }

        fun fromSpeech(name: String): MonseyTrailsRoute? {
            val target = name.trim().trimEnd('.', '!', '?')
            return entries.firstOrNull { route ->
                route.title.equals(target, ignoreCase = true) || route.aliases.any { it.equals(target, ignoreCase = true) }
            }
        }
    }
}
