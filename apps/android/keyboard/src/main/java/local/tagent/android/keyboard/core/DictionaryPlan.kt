package local.tagent.android.keyboard.core

import local.tagent.android.rime.RimeHost

// The decisions about getting the dictionary ("The dictionary" in docs/design/input.md), without android.* (DictionaryPlanTest).

/** What to do with the answer of the person's T-Agent about its copy of the dictionary. */
enum class EngineStep { DOWNLOAD, WAIT, GITHUB }

/** [state] and [sha256] as the engine answered, null when it could not be asked (older, signed out, unreachable); [pin] is this build's release. */
fun engineStep(state: String?, sha256: String?, pin: String): EngineStep = when {
    sha256 != pin -> EngineStep.GITHUB
    state == "ready" -> EngineStep.DOWNLOAD
    state == "fetching" -> EngineStep.WAIT
    else -> EngineStep.GITHUB
}

sealed class FetchState {
    data object Idle : FetchState()
    /** [percent] is null when it is not known. */
    data class Downloading(val percent: Int?) : FetchState()
    data object Installing : FetchState()
    data object Failed : FetchState()
}

/** What the candidate bar says about the dictionary instead of its usual content; null for nothing. */
sealed class DictionaryBar {
    data object Offer : DictionaryBar()
    data class Downloading(val percent: Int?) : DictionaryBar()
    data object Preparing : DictionaryBar()
    data object Failed : DictionaryBar()
}

/** Only while Chinese is being typed ([pinyin]: never in a password field). A tap starts the download from [DictionaryBar.Offer] and [DictionaryBar.Failed]. */
fun dictionaryBar(pinyin: Boolean, engine: RimeHost.State, fetch: FetchState): DictionaryBar? = when {
    !pinyin || engine == RimeHost.State.READY || engine == RimeHost.State.FAILED -> null
    fetch is FetchState.Downloading -> DictionaryBar.Downloading(fetch.percent)
    fetch is FetchState.Installing -> DictionaryBar.Preparing
    engine != RimeHost.State.MISSING -> null
    fetch is FetchState.Failed -> DictionaryBar.Failed
    else -> DictionaryBar.Offer
}
