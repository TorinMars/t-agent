package local.tagent.android.core

import org.snakeyaml.engine.v2.api.Load
import org.snakeyaml.engine.v2.api.LoadSettings
import org.snakeyaml.engine.v2.api.LoadSettingsBuilder

/**
 * The one way the app reads YAML. snakeyaml-engine 2.8 reads through a buffer of 1024 characters, and a character outside the BMP (a flag in a proxy's name is two
 * surrogate pairs) that lies across the end of a buffer makes its reader throw `IndexOutOfBoundsException`, so whether a profile can be read would depend on
 * where its characters happen to fall. The buffer set here is longer than the text, so the text is read in one piece and no pair is ever cut.
 */
object YamlRead {
    /** The value of [text]; [settings] adds the caller's own settings. Throws the library's RuntimeException for a text that is not YAML. */
    fun load(text: String, settings: LoadSettingsBuilder.() -> Unit = {}): Any? {
        val builder = LoadSettings.builder().setBufferSize(maxOf(1024, text.length + 1))
        builder.settings()
        return Load(builder.build()).loadFromString(text)
    }
}
