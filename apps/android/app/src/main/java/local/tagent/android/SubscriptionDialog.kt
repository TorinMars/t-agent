package local.tagent.android

import android.content.DialogInterface
import android.text.InputType
import android.widget.LinearLayout
import androidx.appcompat.app.AppCompatActivity
import com.google.android.material.button.MaterialButton
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.textfield.TextInputEditText
import com.google.android.material.textfield.TextInputLayout
import local.tagent.android.core.Subscription
import local.tagent.android.core.Subscriptions

/**
 * The form of a subscription ("The subscription in the app" in docs/design/android-vpn.md): its name (not for the default), its address (masked until the eye
 * button when a saved one is edited) and Update every. It checks what the engine checks and shows the engine's refusal under the field. Nothing typed here is
 * logged or kept.
 */
object SubscriptionDialog {
    /** What the person saved: each null when it was not changed ([name] also for the default). */
    class Result(val name: String?, val url: String?, val hours: Int?)

    /** [save] sends it and calls `finish(error, aboutName)`; a null error closes the form. */
    fun show(
        activity: AppCompatActivity,
        title: Int,
        withName: Boolean,
        name: String,
        url: String,
        hours: Int,
        hoursText: (Int) -> String,
        nameProblem: (Subscriptions.NameProblem) -> String,
        urlProblem: (Subscription.Problem) -> String,
        save: (Result, finish: (error: String?, aboutName: Boolean) -> Unit) -> Unit,
    ) {
        val dp = activity.resources.displayMetrics.density
        fun px(value: Int) = (value * dp).toInt()
        val box = LinearLayout(activity)
        box.orientation = LinearLayout.VERTICAL
        box.setPadding(px(24), px(8), px(24), 0)
        fun field(label: Int, initial: String, type: Int, mask: Boolean): Pair<TextInputLayout, TextInputEditText> {
            val layout = TextInputLayout(activity, null, com.google.android.material.R.attr.textInputStyle)
            layout.setHint(label)
            val input = TextInputEditText(layout.context)
            input.inputType = type
            // A password type switches to the monospace face, which would reach the label too.
            input.typeface = android.graphics.Typeface.DEFAULT
            input.setText(initial)
            layout.addView(input)
            if (mask) layout.typeface = android.graphics.Typeface.DEFAULT
            if (mask) layout.endIconMode = TextInputLayout.END_ICON_PASSWORD_TOGGLE
            box.addView(layout)
            return layout to input
        }
        val nameField = if (withName) field(R.string.vpn_sub_name, name, InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES, false) else null
        val saved = url.isNotEmpty()
        val urlType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS or
            if (saved) InputType.TYPE_TEXT_VARIATION_PASSWORD else InputType.TYPE_TEXT_VARIATION_URI
        val (urlLayout, urlInput) = field(R.string.vpn_subscription_field, url, urlType, saved)
        urlLayout.helperText = activity.getString(R.string.vpn_subscription_helper)
        var chosen = hours
        val every = MaterialButton(activity, null, com.google.android.material.R.attr.borderlessButtonStyle)
        every.isAllCaps = false
        every.letterSpacing = 0f
        every.text = activity.getString(R.string.vpn_sub_hours, hoursText(chosen))
        every.setOnClickListener {
            MaterialAlertDialogBuilder(activity)
                .setTitle(R.string.vpn_subscription_hours)
                .setSingleChoiceItems(Subscription.HOURS.map { hoursText(it) }.toTypedArray(), Subscription.HOURS.indexOf(chosen)) { shown, which ->
                    shown.dismiss()
                    chosen = Subscription.HOURS[which]
                    every.text = activity.getString(R.string.vpn_sub_hours, hoursText(chosen))
                }
                .setNegativeButton(R.string.cancel, null)
                .show()
        }
        box.addView(every)
        val scroll = android.widget.ScrollView(activity)
        scroll.addView(box)
        val dialog = MaterialAlertDialogBuilder(activity)
            .setTitle(title)
            .setView(scroll)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(R.string.vpn_subscription_save, null)
            .create()
        dialog.setOnShowListener {
            val button = dialog.getButton(DialogInterface.BUTTON_POSITIVE)
            button.setOnClickListener {
                val typedName = nameField?.second?.text?.toString().orEmpty()
                val typedUrl = urlInput.text?.toString().orEmpty().trim()
                val badName = if (withName) Subscriptions.checkName(typedName) else null
                // A default without an address may stay without one while only the interval is chosen.
                val badUrl = if (!withName && url.isEmpty() && typedUrl.isEmpty()) null else (Subscription.check(typedUrl) as? Subscription.Check.Bad)?.problem
                nameField?.first?.error = badName?.let(nameProblem)
                urlLayout.error = badUrl?.let(urlProblem)
                if (badName != null || badUrl != null) return@setOnClickListener
                button.isEnabled = false
                val result = Result(
                    name = if (withName && Subscriptions.cleanName(typedName) != name) typedName else null,
                    url = typedUrl.takeIf { it != url },
                    hours = chosen.takeIf { it != hours },
                )
                save(result) { error, aboutName ->
                    button.isEnabled = true
                    if (error == null) dialog.dismiss() else if (aboutName && nameField != null) nameField.first.error = error else urlLayout.error = error
                }
            }
        }
        dialog.show()
    }
}
