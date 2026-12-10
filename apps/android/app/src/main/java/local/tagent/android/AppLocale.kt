package local.tagent.android

import android.app.Application
import android.app.LocaleManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.ContextWrapper
import android.content.res.Configuration
import android.content.res.Resources
import android.os.Build
import android.os.Handler
import android.os.LocaleList
import android.os.Looper
import android.service.quicksettings.TileService
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.os.LocaleListCompat
import local.tagent.android.core.AppLanguage
import local.tagent.android.core.AppLanguages
import java.util.Locale

/**
 * The language of the native screens ("The Android app" in docs/design/interface-language.md): the person's choice of the page, applied as the app's per-app
 * language. The choice is decided in core ([AppLanguages.decide]); here it is kept, applied and shown.
 *
 * - Kept in a preferences file of its own ([PREFS], one word, nothing else), so the walled services (the floating ball) can read it without reading the
 *   engine's store. Absent while the person never chose: the app follows the system's language then.
 * - Applied with Android's per-app language: on Android 13 and later through LocaleManager (the system keeps it, its per-app language screen shows it, every
 *   part of the app follows at once); before that through AppCompat (the activities) and [wrap] (the Application and the services, at their start).
 * - Long-lived texts are refreshed when it changes ([refresh]): the notification channels' names, the ongoing notification, the VPN tile. The accessibility
 *   services' labels and descriptions, the launcher's labels and the shortcuts are read by the system in the system's language; the per-app language does not
 *   reach them.
 */
object AppLocale {
    /** The preferences file of the language: only [AppLanguages.KEY]. Per device by nature: it is this phone's copy of the shared choice. */
    const val PREFS = "tagent.language"

    private val main = Handler(Looper.getMainLooper())
    @Volatile private var texts: Pair<AppLanguage, Context>? = null
    @Volatile private var seenLocales: String? = null

    /** The language the person chose, as this phone remembers it; null while there is none (the system's language). */
    fun chosen(context: Context): AppLanguage? =
        AppLanguage.parse(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(AppLanguages.KEY, null))

    private fun remember(context: Context, language: AppLanguage?) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (language == null) prefs.remove(AppLanguages.KEY) else prefs.putString(AppLanguages.KEY, language.word)
        prefs.apply()
    }

    /** The per-app language Android has now (null: the system's). */
    private fun applied(context: Context): AppLanguage? =
        if (Build.VERSION.SDK_INT >= 33) {
            AppLanguage.ofTags(context.getSystemService(LocaleManager::class.java)?.applicationLocales?.toLanguageTags())
        } else {
            AppLanguage.ofTags(AppCompatDelegate.getApplicationLocales().toLanguageTags())
        }

    /** Asks Android for [language] as the app's language. */
    private fun apply(context: Context, language: AppLanguage) {
        if (Build.VERSION.SDK_INT >= 33) {
            // The framework directly: AppCompat reaches LocaleManager only through an open activity, and this may come from a service.
            context.getSystemService(LocaleManager::class.java)?.applicationLocales = LocaleList.forLanguageTags(language.tag)
        } else {
            AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags(language.tag))
        }
    }

    private fun configFor(context: Context, language: AppLanguage): Configuration =
        Configuration(context.resources.configuration).apply { setLocale(Locale.forLanguageTag(language.tag)) }

    /**
     * A context whose texts are in the chosen language, for what the app draws outside its screens (notifications, the tile): right at once after a change,
     * before Android's own update reaches the process. The application context itself while there is no choice.
     */
    fun texts(context: Context): Context {
        val app = context.applicationContext ?: context
        val language = chosen(app) ?: return app
        texts?.let { (cachedLanguage, cached) -> if (cachedLanguage == language) return cached }
        val made = app.createConfigurationContext(configFor(app, language))
        texts = language to made
        return made
    }

    /**
     * The base context of the Application and of the services that show text (attachBaseContext), before Android 13: its resources in the chosen language.
     * Android 13 and later apply the per-app language to the whole process themselves: [base] as it is.
     */
    fun wrap(base: Context): Context {
        if (Build.VERSION.SDK_INT >= 33) return base
        val language = try { chosen(base) } catch (e: RuntimeException) { null } ?: return base
        val localized = base.createConfigurationContext(configFor(base, language)).resources
        return object : ContextWrapper(base) {
            override fun getResources(): Resources = localized
        }
    }

    /** At the start of the process: before Android 13, AppCompat is told the remembered choice before the first activity; from 13 on, the system's is read. */
    fun start(app: Application) {
        if (Build.VERSION.SDK_INT >= 33) {
            followSystem(app)
        } else {
            chosen(app)?.let { AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags(it.tag)) }
        }
    }

    /**
     * Android 13 and later: the person may change the app's language in the system's per-app screen. The app takes it as this phone's choice (until the page or
     * the engine says the person's choice again) and refreshes its long-lived texts.
     */
    fun followSystem(app: Context) {
        if (Build.VERSION.SDK_INT < 33) return
        val system = try { app.getSystemService(LocaleManager::class.java)?.applicationLocales?.toLanguageTags() } catch (e: RuntimeException) { null } ?: return
        if (system == seenLocales) return
        val first = seenLocales == null
        seenLocales = system
        val language = AppLanguage.ofTags(system)
        if (language == chosen(app)) return
        remember(app, language)
        if (!first) refresh(app)
    }

    /**
     * The person's choice as the page or the engine told it ([learned]; null: nothing said). Applies it when it differs from what the phone has, remembers it
     * and refreshes the long-lived texts. Any thread; the work is done on the main thread.
     */
    fun learn(context: Context, learned: AppLanguage?) {
        if (learned == null) return
        val app = context.applicationContext ?: context
        if (Looper.myLooper() != Looper.getMainLooper()) {
            main.post { learn(app, learned) }
            return
        }
        val next = AppLanguages.decide(chosen(app), applied(app), learned) ?: return
        remember(app, next)
        if (Build.VERSION.SDK_INT >= 33) seenLocales = LocaleList.forLanguageTags(next.tag).toLanguageTags()
        apply(app, next)
        refresh(app)
    }

    /**
     * The texts that stay on screen outside the app's activities, drawn again in the language now: the channels' names and descriptions (creating a channel
     * again changes only those), the ongoing notification, the VPN tile and T-Music's channel. A notice already shown keeps its words.
     */
    fun refresh(app: Context) {
        try {
            Notifier(app).createChannels(force = true)
            OngoingNotice.refresh(app, again = true)
            val system = app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            system.getNotificationChannel(MusicService.CHANNEL_ID)?.let { channel ->
                system.createNotificationChannel(NotificationChannel(channel.id, texts(app).getString(R.string.music_channel), channel.importance))
            }
            TileService.requestListeningState(app, ComponentName(app, VpnTile::class.java))
        } catch (e: RuntimeException) {
            // A refresh that fails leaves the old words until the next post; nothing depends on it.
        }
    }
}
