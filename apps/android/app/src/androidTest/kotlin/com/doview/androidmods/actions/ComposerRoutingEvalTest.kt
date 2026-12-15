package com.doview.androidmods.actions

import com.doview.androidmods.settings.ProviderUse
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.doview.androidmods.mods
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ComposerRoutingEvalTest {
    @Test
    fun evaluateSyntheticComposerCases() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("liveComposerEval") == "true")
        val app = InstrumentationRegistry.getInstrumentation().targetContext.mods
        val store = ActionEvalStore(app)
        val suite = store.load().suite
        val cases = suite.cases.filter { it.target == "composer_recipient" }
        assertEquals(4, cases.size)
        runBlocking {
            val provider = app.settings.readOpenAi(ProviderUse.ACTIONS)
            val settings = app.settings.config.data.first().instantActions
            val resolver = checkNotNull(app.settings.readActionResolver(settings.resolver))
            val record = ActionEvalRecord(
                UUID.randomUUID().toString(), Instant.now().toString(), suite.groups.getValue("composer_recipient"),
                ActionCloud.ROUTING_MODEL, cases, ActionEvalRun(emptyList(), 0, cases.size), resolverSetup = resolver.label,
            )
            val run = runActionEval(cases, provider, ActionEvalBudget(), resolver) { store.save(record.copy(run = it)) }
            store.save(record.copy(run = run, finished = true))
            assertEquals(cases.size, run.results.size)
            assertTrue(run.results.flatMap { it.failures }.toString(), run.results.all { it.failures.isEmpty() })
        }
    }
}
