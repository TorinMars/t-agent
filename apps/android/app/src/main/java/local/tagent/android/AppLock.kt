package local.tagent.android

import android.content.Context
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity

/** The phone's screen lock (fingerprint, face, PIN, pattern or password) through BiometricPrompt. */
object AppLock {
    private const val AUTHENTICATORS = BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL

    enum class Result { SUCCESS, FAILED, UNAVAILABLE }

    /** False when the phone has no screen lock or biometric to check with: then the switch is not offered and a set lock cannot trap the person. */
    fun isAvailable(context: Context): Boolean =
        BiometricManager.from(context).canAuthenticate(AUTHENTICATORS) == BiometricManager.BIOMETRIC_SUCCESS

    fun authenticate(activity: FragmentActivity, title: String, subtitle: String?, done: (Result) -> Unit) {
        if (!isAvailable(activity)) {
            done(Result.UNAVAILABLE)
            return
        }
        val prompt = BiometricPrompt(
            activity,
            ContextCompat.getMainExecutor(activity),
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = done(Result.SUCCESS)
                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) = done(Result.FAILED)
            },
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .setAllowedAuthenticators(AUTHENTICATORS)
            .apply { if (subtitle != null) setSubtitle(subtitle) }
            .build()
        prompt.authenticate(info)
    }
}
