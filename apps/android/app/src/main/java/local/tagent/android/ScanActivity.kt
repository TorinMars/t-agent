package local.tagent.android

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.View
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.material.button.MaterialButton
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.zxing.BarcodeFormat
import com.journeyapps.barcodescanner.BarcodeCallback
import com.journeyapps.barcodescanner.BarcodeResult
import com.journeyapps.barcodescanner.DecoratedBarcodeView
import com.journeyapps.barcodescanner.DefaultDecoderFactory
import local.tagent.android.core.Pairing
import local.tagent.android.core.PairingError
import local.tagent.android.core.PairingLink
import local.tagent.android.core.PairingParse

/**
 * Scans the pairing code with the camera (zxing, no Google Play Services) and shows what it found. The camera permission is asked here and
 * nowhere else. With [EXTRA_LINK] (a `t-agent://pair` link from another app) there is no camera: the same card is shown for that link.
 * "Connect and sign in" returns the link to MainActivity, which signs in.
 */
class ScanActivity : AppCompatActivity() {
    companion object {
        const val EXTRA_LINK = "local.tagent.android.LINK"
    }

    private lateinit var barcode: DecoratedBarcodeView
    private lateinit var card: View
    private lateinit var message: TextView
    private lateinit var connect: MaterialButton
    private lateinit var permissionView: View
    private val handler = Handler(Looper.getMainLooper())

    private var foundText: String? = null
    private var found: PairingLink? = null
    private var cameraAllowed = false
    private var askedForCamera = false
    private var lastMessage: String? = null

    private val cameraLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) startCamera() else showPermissionView()
    }

    private val tick = object : Runnable {
        override fun run() {
            updateCard()
            if (found != null) handler.postDelayed(this, 1000)
        }
    }

    private val clearMessage = Runnable {
        lastMessage = null
        message.setText(R.string.scan_prompt)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Edge.enable(this)
        setContentView(R.layout.activity_scan)
        barcode = findViewById(R.id.barcode)
        card = findViewById(R.id.found_card)
        message = findViewById(R.id.scan_message)
        connect = findViewById(R.id.found_connect)
        permissionView = findViewById(R.id.permission_view)

        val root = findViewById<View>(R.id.scan_root)
        val top = findViewById<View>(R.id.scan_top)
        val density = resources.displayMetrics.density
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            top.setPadding(bars.left, bars.top, bars.right, 0)
            val pad = (16 * density).toInt()
            card.setPadding(pad + bars.left, pad, pad + bars.right, pad + bars.bottom)
            permissionView.setPadding((24 * density).toInt() + bars.left, bars.top, (24 * density).toInt() + bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }

        findViewById<View>(R.id.scan_back).setOnClickListener { finish() }
        findViewById<View>(R.id.permission_back).setOnClickListener { finish() }
        findViewById<View>(R.id.permission_allow).setOnClickListener { askForCamera() }
        findViewById<View>(R.id.permission_settings).setOnClickListener {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
        }
        findViewById<View>(R.id.found_again).setOnClickListener { scanAgain() }
        connect.setOnClickListener {
            val text = foundText ?: return@setOnClickListener
            setResult(RESULT_OK, Intent().putExtra(EXTRA_LINK, text))
            finish()
        }

        barcode.barcodeView.decoderFactory = DefaultDecoderFactory(listOf(BarcodeFormat.QR_CODE))
        barcode.setStatusText("")

        val given = intent.getStringExtra(EXTRA_LINK)
        if (given != null) {
            // A link from another app: no camera, just the card.
            barcode.visibility = View.GONE
            message.visibility = View.GONE
            when (val parsed = Pairing.parse(given)) {
                is PairingParse.Failure -> fail(Words.pairing(this, parsed.reason))
                is PairingParse.Success -> {
                    if (parsed.link.isExpired(System.currentTimeMillis())) fail(getString(R.string.pair_expired)) else showFound(given, parsed.link)
                }
            }
            findViewById<View>(R.id.found_again).visibility = View.GONE
        } else if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            startCamera()
        } else {
            askForCamera()
        }
    }

    /** A link that cannot be used: say why and leave. */
    private fun fail(reason: String) {
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.cannot_connect)
            .setMessage(reason)
            .setPositiveButton(R.string.ok) { _, _ -> finish() }
            .setOnCancelListener { finish() }
            .show()
    }

    private fun askForCamera() {
        askedForCamera = true
        permissionView.visibility = View.GONE
        cameraLauncher.launch(Manifest.permission.CAMERA)
    }

    private fun showPermissionView() {
        cameraAllowed = false
        permissionView.visibility = View.VISIBLE
        findViewById<View>(R.id.permission_settings).visibility = View.VISIBLE
    }

    private fun startCamera() {
        cameraAllowed = true
        permissionView.visibility = View.GONE
        barcode.decodeContinuous(object : BarcodeCallback {
            override fun barcodeResult(result: BarcodeResult) {
                val text = result.text ?: return
                onScanned(text)
            }
        })
        barcode.resume()
    }

    private fun onScanned(text: String) {
        if (found != null) return
        when (val parsed = Pairing.parse(text)) {
            is PairingParse.Failure -> showMessage(if (parsed.reason == PairingError.NOT_A_LINK) getString(R.string.scan_not_code) else Words.pairing(this, parsed.reason))
            is PairingParse.Success -> {
                if (parsed.link.isExpired(System.currentTimeMillis())) showMessage(getString(R.string.pair_expired)) else showFound(text, parsed.link)
            }
        }
    }

    /** An invalid or expired code: the reason in the banner, and scanning goes on. */
    private fun showMessage(text: String) {
        if (text == lastMessage) return
        lastMessage = text
        message.text = text
        handler.removeCallbacks(clearMessage)
        handler.postDelayed(clearMessage, 4000)
    }

    private fun showFound(text: String, link: PairingLink) {
        foundText = text
        found = link
        if (cameraAllowed) barcode.pause()
        message.visibility = View.GONE
        findViewById<TextView>(R.id.found_title).text = getString(R.string.scan_found, link.name)
        card.visibility = View.VISIBLE
        updateCard()
        handler.removeCallbacks(tick)
        handler.postDelayed(tick, 1000)
    }

    private fun updateCard() {
        val link = found ?: return
        val now = System.currentTimeMillis()
        val detail = findViewById<TextView>(R.id.found_detail)
        if (link.isExpired(now)) {
            detail.text = getString(R.string.pair_expired)
            connect.isEnabled = false
        } else {
            detail.text = getString(
                R.string.pair_detail,
                resources.getQuantityString(R.plurals.pair_addresses, link.urls.size, link.urls.size),
                Pairing.formatCountdown(link.secondsLeft(now)),
            )
            connect.isEnabled = true
        }
    }

    private fun scanAgain() {
        found = null
        foundText = null
        lastMessage = null
        handler.removeCallbacks(tick)
        card.visibility = View.GONE
        message.visibility = View.VISIBLE
        message.setText(R.string.scan_prompt)
        if (cameraAllowed) barcode.resume()
    }

    override fun onResume() {
        super.onResume()
        if (cameraAllowed && found == null) barcode.resume()
        if (found != null) {
            handler.removeCallbacks(tick)
            handler.post(tick)
        }
    }

    override fun onPause() {
        handler.removeCallbacks(tick)
        if (cameraAllowed) barcode.pause()
        super.onPause()
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }
}
