package local.tagent.android

import android.content.Context
import android.app.PendingIntent
import android.content.Intent
import android.net.VpnService
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import local.tagent.android.core.SlotStep
import local.tagent.android.core.VpnPath
import local.tagent.android.core.VpnSlot

/**
 * The Quick Settings tile of the VPN ("The tile" in docs/design/android-vpn.md): tap to turn the VPN on or off. When Android's consent for this app's VPN is not given
 * yet, or there is no profile yet, it opens the VPN screen instead (which asks and starts).
 */
class VpnTile : TileService() {
    // The app's language before Android 13 (AppLocale.wrap); from 13 on the system applies it.
    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(AppLocale.wrap(base))
    }

    private val changed: () -> Unit = { paint() }

    override fun onStartListening() {
        VpnRuntime.listen(changed)
        paint()
    }

    override fun onStopListening() {
        VpnRuntime.unlisten(changed)
    }

    override fun onClick() {
        when (VpnRuntime.status) {
            VpnRuntime.Status.ON, VpnRuntime.Status.STARTING -> MihomoVpnService.stop(this)
            VpnRuntime.Status.STOPPING -> Unit
            // Android may refuse a foreground service started from the panel; the screen starts it then. With another app's VPN on, the screen asks first:
            // prepare() would take its slot (VpnSlot).
            VpnRuntime.Status.OFF -> if (!MihomoVpnService.core(this).isFile || VpnSlot.step(VpnPath.VPN_SWITCH, MeshController.otherVpn(this), false) != SlotStep.PREPARE || VpnService.prepare(this) != null || VpnStore(this).profile == null || !MihomoVpnService.start(this)) openScreen()
        }
    }

    private fun openScreen() {
        val intent = Intent(this, VpnActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(VpnActivity.EXTRA_START, true)
        if (Build.VERSION.SDK_INT >= 34) {
            startActivityAndCollapse(PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(intent)
        }
    }

    private fun paint() {
        val tile = qsTile ?: return
        // In the app's language now, also right after it changed (AppLocale.refresh asks the tile to listen again).
        val words = AppLocale.texts(this)
        tile.label = words.getString(R.string.vpn_title)
        tile.state = if (!MihomoVpnService.core(this).isFile) Tile.STATE_UNAVAILABLE else when (VpnRuntime.status) {
            VpnRuntime.Status.ON -> Tile.STATE_ACTIVE
            VpnRuntime.Status.STARTING -> Tile.STATE_ACTIVE
            else -> Tile.STATE_INACTIVE
        }
        if (Build.VERSION.SDK_INT >= 29) {
            tile.subtitle = when (VpnRuntime.status) {
                VpnRuntime.Status.ON -> words.getString(R.string.vpn_tile_on)
                VpnRuntime.Status.STARTING -> words.getString(R.string.vpn_state_starting)
                else -> words.getString(R.string.vpn_tile_off)
            }
        }
        tile.updateTile()
    }
}
