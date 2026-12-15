package com.doview.androidmods.core

enum class ModFilter { ALL, FAVORITES, ENABLED, DISABLED }

fun findMods(config: ModsConfig, query: String, favoritesOnly: Boolean = false): List<ModId> =
    findMods(config, query, if (favoritesOnly) ModFilter.FAVORITES else ModFilter.ALL)

fun findMods(config: ModsConfig, query: String, filter: ModFilter): List<ModId> {
    val words = query.lowercase().split(Regex("\\s+")).filter(String::isNotEmpty)
    return ModId.entries.filter { mod ->
        val info = androidCapabilities.getValue(mod)
        val text = listOf(mod.id, mod.title, info.category, info.description, *info.keywords.toTypedArray())
            .joinToString(" ").lowercase()
        words.all(text::contains) && when (filter) {
            ModFilter.ALL -> true
            ModFilter.FAVORITES -> mod.id in config.favoriteModIds
            ModFilter.ENABLED -> config.enabled(mod)
            ModFilter.DISABLED -> !config.enabled(mod)
        }
    }.sortedWith(compareByDescending<ModId> { it.id in config.favoriteModIds }.thenByDescending(config::enabled))
}

fun ModsConfig.toggleFavorite(mod: ModId) = copy(
    favoriteModIds = if (mod.id in favoriteModIds) favoriteModIds - mod.id else favoriteModIds + mod.id,
)

@kotlinx.serialization.Serializable
data class CatalogProfile(
    val favorites: Set<String>, val appearance: String, val suggestions: Map<String, String>,
) {
    fun restore(config: ModsConfig) = config.copy(
        favoriteModIds = favorites, appearance = appearance, modelPreferences = suggestions,
    )
}

fun ModsConfig.saveProfile(name: String): ModsConfig {
    require(name !in catalogProfiles)
    val profile = CatalogProfile(favoriteModIds, appearance, modelPreferences)
    return copy(catalogProfiles = catalogProfiles + (name to profile)).checked()
}

fun ModsConfig.checkCatalog() {
    require(favoriteModIds.all { key -> ModId.entries.any { it.id == key } })
    require(appearance in setOf("system", "dark", "light"))
    require(modelPreferences.all { (task, alias) -> sharedModels[alias]?.tasks?.contains(task) == true })
}
