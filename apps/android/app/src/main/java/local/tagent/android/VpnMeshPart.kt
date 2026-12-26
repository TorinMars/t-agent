package local.tagent.android

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.format.DateUtils
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat.AccessibilityActionCompat
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.switchmaterial.SwitchMaterial
import local.tagent.android.core.EngineStore
import local.tagent.android.core.MeshBrief
import local.tagent.android.core.MeshIdle
import local.tagent.android.core.MeshLine
import local.tagent.android.core.MeshPolicy
import local.tagent.android.core.MeshReason
import local.tagent.android.core.MeshRegistration
import local.tagent.android.core.MeshSource
import local.tagent.android.core.MeshStart
import local.tagent.android.core.MeshWay

/**
 * The part "Private network" of the VPN screen ("The VPN screen" in docs/design/android-vpn.md, "The phone as a member" in docs/design/private-network.md): joins this
 * phone to the mesh of the main engine, starts and stops its tunnel (the system VPN: every app of the phone reaches the mesh and the home network) and shows its state;
 * "Details and settings" holds the address, the last handshake and the two choices, the idle time and "Allow waking over another VPN". With the T-Agent VPN on, it goes
 * beside that VPN and the part says so. Android's VPN consent and the question before another VPN is replaced are asked here, never from a background wake. Built again
 * on its own whenever [MeshRuntime] changes (between [start] and [stop]). Made with the screen, before it is started (it registers for the consent's answer).
 * [engineBase] is the address of the engine the screen uses, or null.
 */
class VpnMeshPart(private val activity: AppCompatActivity, private val engineBase: () -> String?) {
    private var box: LinearLayout? = null
    private var busy = false
    private var joinProblem: Int? = null
    /** The person said "Replace" for the start that goes on now. */
    private var replaceAgreed = false
    /** "Details and settings" is open. Kept while the screen lives (saved instance state), not stored. */
    private var detailsOpen = false
    private var started = false
    private val changed: () -> Unit = { if (!activity.isFinishing && !activity.isDestroyed) build() }

    // Android's own VPN consent screen.
    private val consent = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            startByPerson()
        } else {
            replaceAgreed = false
            build()
        }
    }

    fun restore(state: Bundle?) {
        if (state != null) detailsOpen = state.getBoolean(STATE_DETAILS)
    }

    fun save(state: Bundle) = state.putBoolean(STATE_DETAILS, detailsOpen)

    /** Puts the part at the end of [list]; it fills its own box, so it is built again without the rest of the screen. */
    fun addTo(list: LinearLayout): View {
        val view = LinearLayout(activity)
        view.orientation = LinearLayout.VERTICAL
        list.addView(view)
        box = view
        build()
        return view
    }

    fun start() {
        started = true
        MeshRuntime.listener = changed
        MeshVpnService.refresh(activity)
        build()
    }

    fun stop() {
        started = false
        // The slot is a single one: a second VPN screen may have taken it already.
        if (MeshRuntime.listener === changed) MeshRuntime.listener = null
    }

    /** Asked for from outside (the notification, Android's VPN settings, the page's door): the details are open, and with [startNow] it starts as the switch does. */
    fun open(startNow: Boolean) {
        detailsOpen = true
        if (startNow && !MeshRuntime.running) startByPerson() else build()
    }

    private fun line(registered: Boolean): MeshLine = when {
        joinProblem != null && !registered -> MeshLine.NOT_ON_ENGINE
        !registered -> MeshLine.NOT_REGISTERED
        MeshRuntime.status == MeshRuntime.Status.STARTING || busy -> MeshLine.STARTING
        MeshRuntime.status == MeshRuntime.Status.STOPPING -> MeshLine.STOPPING
        MeshRuntime.up -> MeshLine.UP
        MeshRuntime.problem != null -> MeshLine.ERROR
        else -> MeshLine.OFF
    }

    private fun lineText(line: MeshLine): String = text(
        when (line) {
            MeshLine.NOT_ON_ENGINE -> joinProblem ?: R.string.mesh_state_not_registered
            MeshLine.NOT_REGISTERED -> R.string.mesh_state_not_registered
            MeshLine.OFF -> R.string.mesh_state_off
            MeshLine.STARTING -> R.string.mesh_state_starting
            MeshLine.UP -> if (MeshRuntime.beside) R.string.mesh_state_up_vpn else R.string.mesh_state_up
            MeshLine.STOPPING -> R.string.mesh_state_stopping
            MeshLine.ERROR -> R.string.mesh_state_error
        },
    )

    private fun text(id: Int) = activity.getString(id)

    private fun idleText(minutes: Int) =
        if (minutes == 0) text(R.string.mesh_idle_never) else activity.resources.getQuantityString(R.plurals.mesh_idle_minutes, minutes, minutes)

    private fun build() {
        val into = box ?: return
        into.removeAllViews()
        val store = MeshStore(activity)
        val registration = store.registration
        header(into, R.string.mesh_switch)
        val on = MeshRuntime.status == MeshRuntime.Status.UP || MeshRuntime.status == MeshRuntime.Status.STARTING || busy
        switchRow(into, text(R.string.mesh_switch), lineText(line(registration != null)), on) { toggle ->
            if (toggle.isChecked) {
                if (store.registration == null && engineAddress() == null) {
                    toggle.isChecked = false
                    joinProblem = R.string.mesh_no_engine
                    build()
                } else {
                    replaceAgreed = false
                    startByPerson()
                }
            } else {
                MeshController.stop(activity, MeshReason.PERSON)
            }
        }
        if (registration == null) note(into, text(R.string.mesh_intro))
        if (MeshRuntime.up) note(into, text(if (MeshRuntime.beside) R.string.mesh_via_vpn_limit else R.string.mesh_via_own_vpn))
        MeshRestorer.text(MeshRuntime.problem)?.let { note(into, text(it), error = true) }
        if (MeshRuntime.up) note(into, text(if (MeshRuntime.restored) R.string.mesh_came_back else R.string.mesh_comes_back))
        detailsRow(into, registration, store)
        if (detailsOpen) details(into, registration, store)
    }

    private fun engineAddress(): String? {
        val engines = EngineStore(PrefsStore(activity))
        return engineBase() ?: engines.notifyBase ?: engines.engine?.primaryUrl
    }

    /** The row that opens and closes the rest in place; closed, it says the address and the idle time of a joined phone. */
    private fun detailsRow(into: LinearLayout, registration: MeshRegistration?, store: MeshStore) {
        val brief = MeshBrief.of(registration, store.idleMinutes)
        val subtitle = if (detailsOpen || brief == null) null else activity.getString(R.string.mesh_details_brief, brief.address, idleText(brief.idleMinutes))
        val toggle = {
            detailsOpen = !detailsOpen
            build()
        }
        val item = row(into, text(R.string.mesh_details), subtitle, toggle)
        val mark = item.findViewById<ImageView>(R.id.row_mark)
        mark.setImageResource(R.drawable.ic_expand_more)
        mark.rotation = if (detailsOpen) 180f else 0f
        mark.visibility = View.VISIBLE
        // A screen reader says whether it is open.
        ViewCompat.replaceAccessibilityAction(item, if (detailsOpen) AccessibilityActionCompat.ACTION_COLLAPSE else AccessibilityActionCompat.ACTION_EXPAND, null) { _, _ ->
            toggle()
            true
        }
    }

    private fun details(into: LinearLayout, registration: MeshRegistration?, store: MeshStore) {
        if (registration != null) {
            row(into, text(R.string.mesh_address), registration.address)
            row(into, text(R.string.mesh_name), registration.name.ifEmpty { Build.MODEL.orEmpty() })
            val handshake = MeshRuntime.lastHandshakeSec
            row(
                into,
                text(R.string.mesh_handshake),
                if (!MeshRuntime.up) text(R.string.mesh_handshake_off) else if (handshake == 0L) text(R.string.mesh_handshake_none) else DateUtils.getRelativeTimeSpanString(handshake * 1000, System.currentTimeMillis(), DateUtils.SECOND_IN_MILLIS).toString(),
            )
            row(into, text(R.string.mesh_routes), registration.vpnRoutes().joinToString(", "))
        }
        // Beside the T-Agent VPN the idle time ends only what another device started.
        val idle = idleText(store.idleMinutes)
        val idleLine = if (MeshRuntime.beside && store.idleMinutes > 0) "$idle\n${text(R.string.mesh_idle_via_vpn)}" else idle
        row(into, text(R.string.mesh_idle), idleLine) { chooseIdle(store) }
        switchRow(into, text(R.string.mesh_allow_wake), text(R.string.mesh_allow_wake_detail), store.allowWakeOverVpn) { toggle ->
            store.allowWakeOverVpn = toggle.isChecked
        }
        row(into, text(R.string.mesh_vpn_settings), text(R.string.mesh_vpn_settings_detail)) { openVpnSettings() }
        note(into, text(R.string.mesh_outro))
    }

    private fun openVpnSettings() {
        try {
            activity.startActivity(Intent(Settings.ACTION_VPN_SETTINGS))
        } catch (e: ActivityNotFoundException) {
            Toast.makeText(activity, R.string.page_no_browser, Toast.LENGTH_SHORT).show()
        } catch (e: SecurityException) {
            Toast.makeText(activity, R.string.page_no_browser, Toast.LENGTH_SHORT).show()
        }
    }

    private fun chooseIdle(store: MeshStore) {
        val options = MeshIdle.CHOICES
        MaterialAlertDialogBuilder(activity)
            .setTitle(R.string.mesh_idle)
            .setSingleChoiceItems(options.map { idleText(it) }.toTypedArray(), options.indexOf(store.idleMinutes)) { dialog, which ->
                store.idleMinutes = options[which]
                dialog.dismiss()
                build()
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    // ---- Start ----

    /** The person turned the switch on: join the engine if needed, then Android's consent, then the question about another VPN, then the tunnel. */
    private fun startByPerson() {
        val app = activity.applicationContext
        val store = MeshStore(app)
        store.wokenOnly = false // the person holds it now (MeshHold)
        if (store.registration == null) {
            busy = true
            joinProblem = null
            build()
            Live.background {
                val joined = MeshController.join(app)
                Live.post {
                    busy = false
                    if (activity.isFinishing || activity.isDestroyed) return@post
                    when (joined) {
                        is MeshController.Join.Done -> startByPerson()
                        is MeshController.Join.OffOnEngine -> joinProblem = R.string.mesh_off_on_engine
                        is MeshController.Join.NotMain -> joinProblem = R.string.mesh_not_main
                        is MeshController.Join.NoEngine -> joinProblem = R.string.mesh_no_engine
                        is MeshController.Join.Failed -> joinProblem = R.string.mesh_join_failed
                    }
                    if (joined !is MeshController.Join.Done) build()
                }
            }
            return
        }
        val decision = MeshPolicy.decide(MeshSource.PERSON, true, MeshRuntime.up, MeshController.otherVpn(app), store.allowWakeOverVpn, replaceAgreed) {
            MeshController.consentGranted(app)
        }
        when (decision) {
            is MeshStart.AlreadyUp -> build()
            is MeshStart.AskConsent -> {
                val intent = try { VpnService.prepare(app) } catch (e: RuntimeException) { null }
                if (intent == null) startByPerson() else consent.launch(intent)
            }
            is MeshStart.AskReplace -> askReplace()
            is MeshStart.Start -> if (decision.way == MeshWay.VPN) beginBeside() else begin(decision.replacing || replaceAgreed)
            is MeshStart.Refuse -> build()
        }
    }

    /** MD2 dialog: the VPN that is on goes away until the private network stops. */
    private fun askReplace() {
        MaterialAlertDialogBuilder(activity)
            .setTitle(R.string.mesh_replace_title)
            .setMessage(R.string.mesh_replace_other)
            .setNegativeButton(android.R.string.cancel) { _, _ -> build() }
            .setOnCancelListener { build() }
            // Only now may prepare() take the other VPN's slot.
            .setPositiveButton(R.string.mesh_replace_action) { _, _ ->
                replaceAgreed = true
                startByPerson()
            }
            .show()
    }

    /** The T-Agent VPN is on: the private network goes beside it. */
    private fun beginBeside() {
        replaceAgreed = false
        MeshRuntime.set(MeshRuntime.Status.STARTING, way = MeshWay.VPN)
        if (!MihomoVpnService.meshOn(activity, null, wake = false)) {
            MeshRuntime.set(MeshRuntime.Status.OFF)
            joinProblem = R.string.mesh_problem_refused
        }
        MeshController.clearBackNotice(activity)
        build()
    }

    private fun begin(replacing: Boolean) {
        replaceAgreed = false
        if (!MeshVpnService.start(activity, MeshSource.PERSON, null, replacing)) joinProblem = R.string.mesh_problem_refused
        MeshController.clearBackNotice(activity)
        build()
    }

    // ---- Rows (the rows of the screens of App settings, item_row) ----

    private fun dp(value: Int) = (value * activity.resources.displayMetrics.density).toInt()

    private fun header(into: LinearLayout, title: Int) {
        val view = TextView(activity)
        view.setText(title)
        view.setTextAppearance(R.style.TextAppearance_TAgent_Overline)
        val pad = dp(16)
        view.setPadding(pad, pad * 3 / 2, pad, pad / 4)
        ViewCompat.setAccessibilityHeading(view, true)
        into.addView(view)
        val line = View(activity)
        line.setBackgroundColor(activity.getColor(R.color.divider))
        line.layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1)
        into.addView(line)
    }

    private fun row(into: LinearLayout, title: String, subtitle: String?, onClick: (() -> Unit)? = null): View {
        val view = LayoutInflater.from(activity).inflate(R.layout.item_row, into, false)
        view.findViewById<TextView>(R.id.row_title).text = title
        val subtitleView = view.findViewById<TextView>(R.id.row_subtitle)
        if (subtitle.isNullOrEmpty()) subtitleView.visibility = View.GONE else subtitleView.text = subtitle
        if (onClick != null) view.setOnClickListener { onClick() } else view.isClickable = false
        into.addView(view)
        return view
    }

    /** A row with a switch: the whole row toggles it; [changed] gets the new state. */
    private fun switchRow(into: LinearLayout, title: String, subtitle: String, checked: Boolean, changed: (SwitchMaterial) -> Unit) {
        val view = row(into, title, subtitle)
        val toggle = view.findViewById<SwitchMaterial>(R.id.row_switch)
        toggle.visibility = View.VISIBLE
        toggle.contentDescription = title
        toggle.isChecked = checked
        view.isClickable = true
        view.setOnClickListener { toggle.performClick() }
        toggle.setOnClickListener { changed(toggle) }
    }

    /** A line of dim text under a row (or a problem in the error colour), not a row one can tap. */
    private fun note(into: LinearLayout, text: String, error: Boolean = false) {
        val view = TextView(activity)
        view.text = text
        view.setTextAppearance(com.google.android.material.R.style.TextAppearance_MaterialComponents_Body2)
        view.setTextColor(activity.getColor(if (error) R.color.error else R.color.on_surface_medium))
        view.setPadding(dp(16), dp(8), dp(16), dp(8))
        into.addView(view)
    }

    private companion object {
        const val STATE_DETAILS = "mesh_details"
    }
}
