package local.tagent.android

import android.app.Activity
import android.content.Intent
import android.net.VpnService
import android.os.Build
import android.provider.Settings
import android.text.format.DateUtils
import androidx.activity.result.contract.ActivityResultContracts
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import local.tagent.android.core.MeshIdle
import local.tagent.android.core.MeshLine
import local.tagent.android.core.MeshPolicy
import local.tagent.android.core.MeshReason
import local.tagent.android.core.MeshSource
import local.tagent.android.core.MeshStart
import local.tagent.android.core.MeshWay

/**
 * App settings › Private network ("The phone as a member" in docs/design/private-network.md): joins this phone to the mesh of the main engine, starts and stops its tunnel
 * (the system VPN: every app of the phone reaches the mesh and the home network), shows its state, address and last handshake, and has the two choices: the idle time and
 * "Allow waking over another VPN". With the T-Agent VPN on, it goes beside that VPN and the screen says so. Android's VPN consent and the question before another VPN is replaced are asked here, never from a background wake. Built again
 * whenever [MeshRuntime] changes.
 */
class MeshActivity : SettingsScreen() {
    override val screenTitle = R.string.settings_mesh

    private var busy = false
    private var joinProblem: Int? = null
    /** The person said "Replace" for the start that goes on now. */
    private var replaceAgreed = false

    companion object {
        /** From the notification "Tap to turn the private network back on": the screen starts the tunnel as the switch does. */
        const val EXTRA_START = "local.tagent.android.mesh.START_NOW"
    }

    // Android's own VPN consent screen.
    private val consent = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            startByPerson()
        } else {
            replaceAgreed = false
            build()
        }
    }

    override fun onStart() {
        super.onStart()
        MeshRuntime.listener = { if (!isFinishing && !isDestroyed) build() }
        MeshVpnService.refresh(this)
        build()
        startIfAsked()
    }

    private fun startIfAsked() {
        if (!intent.getBooleanExtra(EXTRA_START, false)) return
        intent.removeExtra(EXTRA_START) // once: not again when the screen comes back
        if (!MeshRuntime.running) startByPerson()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        startIfAsked()
    }

    override fun onStop() {
        MeshRuntime.listener = null
        super.onStop()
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

    private fun lineText(line: MeshLine): String = getString(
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

    private fun reasonText(code: String?): String? = MeshRestorer.text(code)?.let { getString(it) }

    private fun idleText(minutes: Int) = if (minutes == 0) getString(R.string.mesh_idle_never) else resources.getQuantityString(R.plurals.mesh_idle_minutes, minutes, minutes)

    private fun build() {
        list.removeAllViews()
        val store = MeshStore(this)
        val registration = store.registration
        val line = line(registration != null)
        note(getString(R.string.mesh_intro))
        val on = MeshRuntime.status == MeshRuntime.Status.UP || MeshRuntime.status == MeshRuntime.Status.STARTING || busy
        switchRow(getString(R.string.mesh_switch), lineText(line), on) { toggle ->
            if (toggle.isChecked) {
                if (store.registration == null && engineBase() == null) {
                    toggle.isChecked = false
                    joinProblem = R.string.mesh_no_engine
                    build()
                } else {
                    replaceAgreed = false
                    startByPerson()
                }
            } else {
                MeshController.stop(this, MeshReason.PERSON)
            }
        }
        if (MeshRuntime.up) note(getString(if (MeshRuntime.beside) R.string.mesh_via_vpn_limit else R.string.mesh_via_own_vpn))
        reasonText(MeshRuntime.problem)?.let { note(it, error = true) }
        if (MeshRuntime.up) note(getString(if (MeshRuntime.restored) R.string.mesh_came_back else R.string.mesh_comes_back))

        if (registration != null) {
            section(R.string.mesh_section_state)
            row(getString(R.string.mesh_address), registration.address)
            row(getString(R.string.mesh_name), registration.name.ifEmpty { Build.MODEL.orEmpty() })
            val handshake = MeshRuntime.lastHandshakeSec
            row(
                getString(R.string.mesh_handshake),
                if (!MeshRuntime.up) getString(R.string.mesh_handshake_off) else if (handshake == 0L) getString(R.string.mesh_handshake_none) else DateUtils.getRelativeTimeSpanString(handshake * 1000, System.currentTimeMillis(), DateUtils.SECOND_IN_MILLIS).toString(),
            )
            row(getString(R.string.mesh_routes), registration.vpnRoutes().joinToString(", "))
        }

        section(R.string.mesh_section_settings)
        // Beside the T-Agent VPN the idle time ends only what another device started.
        val idle = idleText(store.idleMinutes)
        val idleLine = if (MeshRuntime.beside && store.idleMinutes > 0) "$idle\n${getString(R.string.mesh_idle_via_vpn)}" else idle
        row(getString(R.string.mesh_idle), idleLine) { chooseIdle(store) }
        switchRow(getString(R.string.mesh_allow_wake), getString(R.string.mesh_allow_wake_detail), store.allowWakeOverVpn) { toggle ->
            store.allowWakeOverVpn = toggle.isChecked
        }
        row(getString(R.string.mesh_vpn_settings), getString(R.string.mesh_vpn_settings_detail)) { startSettings(Intent(Settings.ACTION_VPN_SETTINGS)) }
        note(getString(R.string.mesh_outro))
    }

    private fun chooseIdle(store: MeshStore) {
        val options = MeshIdle.CHOICES
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.mesh_idle)
            .setSingleChoiceItems(options.map { idleText(it) }.toTypedArray(), options.indexOf(store.idleMinutes)) { dialog, which ->
                store.idleMinutes = options[which]
                dialog.dismiss()
                build()
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    /** The person turned the switch on: join the engine if needed, then Android's consent, then the question about another VPN, then the tunnel. */
    private fun startByPerson() {
        val app = applicationContext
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
                    if (isFinishing || isDestroyed) return@post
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
        MaterialAlertDialogBuilder(this)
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
        if (!MihomoVpnService.meshOn(this, null, wake = false)) {
            MeshRuntime.set(MeshRuntime.Status.OFF)
            joinProblem = R.string.mesh_problem_refused
        }
        MeshController.clearBackNotice(this)
        build()
    }

    private fun begin(replacing: Boolean) {
        replaceAgreed = false
        if (!MeshVpnService.start(this, MeshSource.PERSON, null, replacing)) joinProblem = R.string.mesh_problem_refused
        MeshController.clearBackNotice(this)
        build()
    }
}
