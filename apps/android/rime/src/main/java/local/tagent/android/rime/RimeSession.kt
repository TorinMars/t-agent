package local.tagent.android.rime

private fun ByteArray?.text(): String = if (this == null) "" else String(this, Charsets.UTF_8)

/**
 * One librime session on the schema of T-Input. Create it only after [RimeHost] is ready. A session closed under it (the learned words were read or
 * written, [UserWords]) is made again at the next call.
 */
class RimeSession internal constructor(private var id: Long) : InputEngine, AutoCloseable {
    private var learning = true

    private fun live(): Long {
        if (!RimeNative.findSession(id)) {
            id = RimeNative.createSession(RimeHost.SCHEMA.toByteArray())
            if (!learning) apply()
        }
        return id
    }

    private fun apply() = RimeNative.setOption(id, "private_mode".toByteArray(), !learning)

    override fun processKey(key: Int): Boolean = RimeNative.processKey(live(), key, 0)

    override fun takeCommit(): String? = RimeNative.takeCommit(live())?.text()

    override fun preedit(): String = RimeNative.preedit(live()).text()

    override fun input(): String = RimeNative.input(live()).text()

    override fun replaceInput(text: String) {
        RimeNative.setInput(live(), text.toByteArray())
    }

    override fun candidates(limit: Int): List<String> = RimeNative.candidates(live(), limit).map { it.text() }

    override fun select(index: Int): Boolean = RimeNative.select(live(), index)

    override fun clear() = RimeNative.clear(live())

    // librime's own switch for fields that ask not to be learned from: nothing is written to the user dictionary while it is on.
    override fun setLearning(enabled: Boolean) {
        learning = enabled
        live()
        apply()
    }

    override fun close() {
        if (RimeNative.findSession(id)) RimeNative.destroySession(id)
    }
}
