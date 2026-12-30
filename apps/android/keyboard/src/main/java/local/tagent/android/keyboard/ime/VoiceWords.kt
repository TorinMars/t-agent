package local.tagent.android.keyboard.ime

import android.content.Context
import local.tagent.android.keyboard.R
import local.tagent.android.keyboard.core.SpeechFailure
import local.tagent.android.keyboard.core.VoiceProblem

/** The sentence that says why voice input cannot work. */
fun Context.voiceWords(problem: VoiceProblem?, failure: SpeechFailure?, detail: String): String {
    if (problem != null) {
        return when (problem) {
            VoiceProblem.PASSWORD -> getString(R.string.input_password_notice)
            VoiceProblem.OFF_IN_FIELD -> getString(R.string.input_voice_off_field)
            VoiceProblem.SWITCHED_OFF -> getString(R.string.input_voice_off_setting)
            VoiceProblem.NO_PERMISSION -> getString(R.string.input_voice_permission)
            VoiceProblem.MICROPHONE -> getString(R.string.input_voice_microphone)
            VoiceProblem.NOT_SIGNED_IN -> getString(R.string.input_voice_signed_out)
            VoiceProblem.OFFLINE -> getString(R.string.input_voice_offline)
            VoiceProblem.UNAVAILABLE -> getString(R.string.input_voice_unavailable)
            VoiceProblem.MAIN_ENGINE_ONLY -> getString(R.string.input_voice_main_engine)
            VoiceProblem.NOT_CONFIGURED -> getString(R.string.input_voice_not_set_up)
            VoiceProblem.ENGINE -> getString(R.string.input_voice_failed, detail)
        }
    }
    val kind = failure?.kind ?: return getString(R.string.input_voice_failed, detail)
    val words = when (kind) {
        SpeechFailure.Kind.CONNECT, SpeechFailure.Kind.CLOSED -> getString(R.string.input_voice_no_provider)
        SpeechFailure.Kind.REFUSED -> getString(R.string.input_voice_refused)
        SpeechFailure.Kind.TIMEOUT -> getString(R.string.input_voice_timeout)
        SpeechFailure.Kind.KEY -> getString(R.string.input_voice_key)
        SpeechFailure.Kind.PERMISSION -> getString(R.string.input_voice_key_permission)
        SpeechFailure.Kind.NOT_ENABLED -> getString(R.string.input_voice_not_enabled)
        SpeechFailure.Kind.QUOTA -> getString(R.string.input_voice_quota)
        SpeechFailure.Kind.BUSY -> getString(R.string.input_voice_busy)
        SpeechFailure.Kind.SERVICE -> return getString(R.string.input_voice_failed, failure.detail)
    }
    // The service's own code and reason, or what went wrong with the connection, after our sentence.
    return if (failure.detail.isEmpty()) words else "$words (${failure.detail})"
}
