package com.doview.androidmods.dictation

/** A stable per-source snapshot keeps our own clipboard writes from reordering the next paste. */
internal class ImageCycles<T> {
    private val lists = mutableMapOf<String, List<T>>()
    private val positions = mutableMapOf<String, Int>()
    private var last: String? = null

    fun mainSource(setting: String, available: List<DockImageSource>): DockImageSource {
        val id = if (setting == "continue") last else setting
        return available.firstOrNull { it.id == id } ?: DockImageSource.RECENT
    }

    fun items(id: String) = lists[id]
    fun remember(id: String, items: List<T>) {
        if (items.isNotEmpty()) lists.putIfAbsent(id, items)
    }
    fun position(id: String) = positions[id]
    fun pasted(id: String) {
        val size = lists.getValue(id).size
        positions[id] = ((positions[id] ?: 0) + 1) % size
        last = id
    }
}
