package local.tagent.android.keyboard.core

import android.text.InputType
import android.view.inputmethod.EditorInfo

/** What a text field asks of the keyboard. [action] is the editor action Enter performs, or null for a plain Enter. */
data class Field(val secure: Boolean = false, val noLearning: Boolean = false, val numeric: Boolean = false, val action: Int? = null, val suggest: Boolean = false) {
    companion object {
        // Only constants of the platform are used, so this runs in a plain unit test.
        fun of(inputType: Int, imeOptions: Int): Field {
            val kind = inputType and InputType.TYPE_MASK_CLASS
            val variation = inputType and InputType.TYPE_MASK_VARIATION
            val secure = when (kind) {
                InputType.TYPE_CLASS_TEXT -> variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
                    variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD ||
                    variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD
                InputType.TYPE_CLASS_NUMBER -> variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD
                else -> false
            }
            val numeric = kind == InputType.TYPE_CLASS_NUMBER || kind == InputType.TYPE_CLASS_PHONE || kind == InputType.TYPE_CLASS_DATETIME
            val multiline = inputType and InputType.TYPE_TEXT_FLAG_MULTI_LINE != 0
            val wanted = imeOptions and EditorInfo.IME_MASK_ACTION
            val action = wanted.takeIf {
                !multiline && imeOptions and EditorInfo.IME_FLAG_NO_ENTER_ACTION == 0 &&
                    it != EditorInfo.IME_ACTION_NONE && it != EditorInfo.IME_ACTION_UNSPECIFIED
            }
            // English suggestions: ordinary text only, not addresses, and not where the field asks for none.
            val suggest = !secure && kind == InputType.TYPE_CLASS_TEXT && inputType and InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS == 0 &&
                variation != InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS && variation != InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS &&
                variation != InputType.TYPE_TEXT_VARIATION_URI
            return Field(secure, imeOptions and EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING != 0, numeric, action, suggest)
        }
    }
}
