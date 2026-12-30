package local.tagent.android.browser.core

// What a website may use. The default is to ask, and "not allowed" is what a closed question means.

enum class SiteKind(val id: String) { CAMERA("camera"), MICROPHONE("microphone"), LOCATION("location") }

enum class SiteAnswer(val id: String) { BLOCK("block"), ALLOW("allow") }

enum class SiteStep { ASK, GRANT, DENY }

/** What happens with a request for [kinds] given the kept answers. A private tab reads no kept "allow" and keeps none. */
fun siteStep(kinds: List<SiteKind>, kept: (SiteKind) -> SiteAnswer?, private: Boolean): SiteStep {
    if (kinds.isEmpty()) return SiteStep.DENY
    val answers = kinds.map { kept(it) }
    return when {
        answers.any { it == SiteAnswer.BLOCK } -> SiteStep.DENY
        !private && answers.all { it == SiteAnswer.ALLOW } -> SiteStep.GRANT
        else -> SiteStep.ASK
    }
}
