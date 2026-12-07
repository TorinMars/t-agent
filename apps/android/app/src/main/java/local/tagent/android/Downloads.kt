package local.tagent.android

import android.Manifest
import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.webkit.CookieManager
import android.webkit.URLUtil
import androidx.core.content.ContextCompat
import local.tagent.android.core.UrlPolicy

/** Downloads through the system DownloadManager, with the login cookie of the web view. */
object Downloads {
    const val APK_MIME = "application/vnd.android.package-archive"

    /** True when the public Downloads folder can be written: always from Android 10, else after the storage permission. */
    fun canWritePublic(context: Context): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.WRITE_EXTERNAL_STORAGE) == android.content.pm.PackageManager.PERMISSION_GRANTED

    /** A file of the page into the Downloads folder; returns the file name shown to the person. */
    fun enqueuePage(context: Context, url: String, userAgent: String?, contentDisposition: String?, mimeType: String?): String {
        val name = UrlPolicy.safeDownloadName(URLUtil.guessFileName(url, contentDisposition, mimeType))
        val request = DownloadManager.Request(Uri.parse(url))
            .setTitle(name)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
        if (!mimeType.isNullOrEmpty()) request.setMimeType(mimeType)
        addHeaders(request, url, userAgent)
        manager(context).enqueue(request)
        return name
    }

    /** The app update from the engine into the app's own folder (no storage permission needed); returns the download id. */
    fun enqueueApk(context: Context, url: String, version: String, userAgent: String?): Long {
        val request = DownloadManager.Request(Uri.parse(url))
            .setTitle("T-Agent $version")
            .setMimeType(APK_MIME)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, "t-agent-${UrlPolicy.safeDownloadName(version)}.apk")
        addHeaders(request, url, userAgent)
        return manager(context).enqueue(request)
    }

    fun manager(context: Context): DownloadManager = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager

    private fun addHeaders(request: DownloadManager.Request, url: String, userAgent: String?) {
        val cookie = CookieManager.getInstance().getCookie(url)
        if (!cookie.isNullOrEmpty()) request.addRequestHeader("Cookie", cookie)
        if (!userAgent.isNullOrEmpty()) request.addRequestHeader("User-Agent", userAgent)
    }
}
