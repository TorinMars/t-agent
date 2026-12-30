package local.tagent.android

import android.app.Activity
import android.view.View
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import local.tagent.android.core.OwnRules
import local.tagent.android.core.Subscription
import local.tagent.android.core.VpnEngine

/**
 * The person's own routing rules from the phone ("Own rules" in docs/design/android-vpn.md): "Add rule" for a connection, and changing or deleting one in the
 * list. The engine keeps them; the phone says when it could not reach it, and takes the new profile at once after a change.
 */
object RuleDialog {
    /** `GET`, `POST` or `DELETE` on the rules; `then` gets the new list, or null after the person was told why not. */
    fun call(activity: Activity, method: String, id: String?, body: String?, then: (OwnRules.View?) -> Unit) {
        val base = VpnSync.engineBase(activity)
        if (base == null) {
            Toast.makeText(activity, R.string.rules_unreachable, Toast.LENGTH_LONG).show()
            then(null)
            return
        }
        VpnSync.config(activity, base, method, OwnRules.rulesUrl(base, id), body) { answer ->
            val view = if (answer != null && answer.status == 200) OwnRules.parse(answer.body) else null
            if (view == null && method != "GET") {
                val message = answer?.let { Subscription.errorMessage(it.body) }
                val text = when {
                    answer == null -> activity.getString(R.string.rules_unreachable)
                    else -> activity.getString(R.string.rules_not_saved, message ?: answer.status.toString())
                }
                Toast.makeText(activity, text, Toast.LENGTH_LONG).show()
            }
            // The engine told the phone's live connection; taking the profile now makes it apply without that.
            if (view != null && method != "GET") {
                VpnSync.fetchProfile(activity, base) { result ->
                    if (result is VpnEngine.ProfileResult.Updated && VpnRuntime.running) MihomoVpnService.reload(activity, restartIfFails = true)
                }
            }
            then(view)
        }
    }

    private fun radio(activity: Activity, text: String, id: Int): RadioButton = RadioButton(activity).apply {
        this.text = text
        this.id = id
        minHeight = (48 * activity.resources.displayMetrics.density).toInt()
    }

    private fun matchText(activity: Activity, match: OwnRules.Match): String = activity.getString(
        when (match.kind) {
            OwnRules.Kind.HOST -> R.string.rules_match_host
            OwnRules.Kind.SUFFIX -> R.string.rules_match_suffix
            OwnRules.Kind.IP -> R.string.rules_match_ip
        },
        match.value,
    )

    private fun heading(activity: Activity, text: Int): TextView = TextView(activity).apply {
        setText(text)
        setTextAppearance(R.style.TextAppearance_TAgent_Overline)
        setPadding(0, (8 * activity.resources.displayMetrics.density).toInt(), 0, 0)
    }

    /** The dialog of "Add rule" for a connection to `host`: what to match (with the exact name that will be used), and the route. */
    fun add(activity: Activity, host: String) {
        call(activity, "GET", null, null) { view ->
            if (view == null) {
                Toast.makeText(activity, R.string.rules_unreachable, Toast.LENGTH_LONG).show()
                return@call
            }
            val matches = OwnRules.matches(host)
            val targets = listOf("DIRECT", "REJECT") + view.groups
            val box = LinearLayout(activity).apply {
                orientation = LinearLayout.VERTICAL
                val pad = (24 * activity.resources.displayMetrics.density).toInt()
                setPadding(pad, 0, pad, 0)
            }
            val what = RadioGroup(activity)
            matches.forEachIndexed { at, match -> what.addView(radio(activity, matchText(activity, match), 1000 + at)) }
            what.check(1000)
            val where = RadioGroup(activity)
            targets.forEachIndexed { at, target -> where.addView(radio(activity, targetText(activity, target), 2000 + at)) }
            where.check(2000)
            box.addView(heading(activity, R.string.rules_match))
            box.addView(what)
            box.addView(heading(activity, R.string.rules_route))
            box.addView(where)
            MaterialAlertDialogBuilder(activity)
                .setTitle(R.string.rules_add)
                .setView(ScrollView(activity).apply { addView(box) })
                .setNegativeButton(R.string.cancel, null)
                .setPositiveButton(R.string.rules_save) { _, _ ->
                    val match = matches.getOrNull(what.checkedRadioButtonId - 1000) ?: return@setPositiveButton
                    val target = targets.getOrNull(where.checkedRadioButtonId - 2000) ?: return@setPositiveButton
                    call(activity, "POST", null, OwnRules.addBody(match, target)) { saved -> if (saved != null) Toast.makeText(activity, R.string.rules_saved, Toast.LENGTH_SHORT).show() }
                }
                .show()
        }
    }

    fun targetText(activity: Activity, target: String): String = when (target) {
        "DIRECT" -> activity.getString(R.string.rules_direct)
        "REJECT" -> activity.getString(R.string.rules_reject)
        else -> target
    }
}
