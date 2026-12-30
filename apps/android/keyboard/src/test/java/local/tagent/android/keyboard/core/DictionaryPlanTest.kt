package local.tagent.android.keyboard.core

import local.tagent.android.rime.RimeHost
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DictionaryPlanTest {
    @Test fun theEngineIsUsedOnlyForThisBuildsRelease() {
        assertEquals(EngineStep.DOWNLOAD, engineStep("ready", "a", "a"))
        assertEquals(EngineStep.WAIT, engineStep("fetching", "a", "a"))
        assertEquals(EngineStep.GITHUB, engineStep("failed", "a", "a"))
        assertEquals(EngineStep.GITHUB, engineStep("ready", "b", "a"))
        assertEquals(EngineStep.GITHUB, engineStep(null, null, "a"))
    }

    @Test fun theBarOffersTheDownloadWhileChineseHasNoDictionary() {
        assertEquals(DictionaryBar.Offer, dictionaryBar(true, RimeHost.State.MISSING, FetchState.Idle))
        assertEquals(DictionaryBar.Failed, dictionaryBar(true, RimeHost.State.MISSING, FetchState.Failed))
        assertEquals(DictionaryBar.Downloading(42), dictionaryBar(true, RimeHost.State.MISSING, FetchState.Downloading(42)))
        assertEquals(DictionaryBar.Preparing, dictionaryBar(true, RimeHost.State.MISSING, FetchState.Installing))
        assertNull(dictionaryBar(false, RimeHost.State.MISSING, FetchState.Idle))
        assertNull(dictionaryBar(true, RimeHost.State.READY, FetchState.Idle))
        assertNull(dictionaryBar(true, RimeHost.State.PREPARING, FetchState.Idle))
    }
}
