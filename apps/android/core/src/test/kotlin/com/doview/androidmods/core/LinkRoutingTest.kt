package com.doview.androidmods.core

import kotlin.test.*

class LinkRoutingTest {
    private val github = SiteRule("github.com", "com.android.chrome", subdomains = true)
    private val route = LinkRouting(true, SiteRule.ASK, listOf(github, SiteRule("github.com", "com.github.android", "/org"),
        SiteRule("docs.github.com", SiteRule.ASK)))

    @Test fun hostAndPathBoundaries() {
        fun target(url: String) = route.match(checkNotNull(WebLink.parse(url)))?.destination
        assertEquals("com.android.chrome", target("https://GitHub.com./"))
        assertEquals("com.android.chrome", target("https://gist.github.com/org"))
        assertEquals(SiteRule.ASK, target("https://docs.github.com/path"))
        assertEquals("com.github.android", target("https://github.com/org/repo?q=123#test"))
        assertEquals("com.android.chrome", target("https://github.com/org2"))
        assertEquals("com.android.chrome", target("https://github.com/org/../other"))
        assertNull(target("https://fakegithub.com"))
        assertNull(target("https://github.com.attacker.test"))
        assertNull(target("https://example.com/?url=github.com"))
    }

    @Test fun invalidTargetsAndImports() {
        for (bad in listOf("intent://github.com","file:///tmp/a","https://github.com@bad.com/","javascript:alert(1)",
            "https://github.com\\@bad.com", "https://github.com:99999", "http://%67ithub.com/")) assertNull(WebLink.parse(bad))
        assertFalse(github.copy(host = ".com").valid())
        assertFalse(github.copy(path = "/?secret").valid())
        assertFails { route.copy(rules = route.rules + github).check() }
        assertFails { route.copy(fallback = "other/app").check() }
    }

    @Test fun optInAndRestore() {
        assertFalse(ModsConfig.decode("{}").enabled(ModId.LINK_OPENING))
        val config = ModsConfig(linkRouting = route)
        val restored = ModsConfig.decode(ModsConfig.json.encodeToString(ModsConfig.serializer(), config))
        assertEquals(route, restored.linkRouting)
        assertEquals(route.copy(enabled = false), restored.setEnabled(ModId.LINK_OPENING, false).linkRouting)
        assertEquals(listOf(ModId.LINK_OPENING), findMods(config, "github chrome"))
    }
}
