package local.tagent.android.rime

private fun ByteArray?.text(): String = if (this == null) "" else String(this, Charsets.UTF_8)

/** One librime session on the schema of T-Input. Create it only after [RimeHost] is ready. */
class RimeSession internal constructor(private val id: Long) : InputEngine, AutoCloseable {
    override fun processKey(key: Int): Boolean = RimeNative.processKey(id, key, 0)

    override fun takeCommit(): String? = RimeNative.takeCommit(id)?.text()

    override fun preedit(): String = RimeNative.preedit(id).text()

    override fun candidates(limit: Int): List<String> = RimeNative.candidates(id, limit).map { it.text() }

    override fun select(index: Int): Boolean = RimeNative.select(id, index)

    override fun clear() = RimeNative.clear(id)

    // librime's own switch for fields that ask not to be learned from: nothing is written to the user dictionary while it is on.
    override fun setLearning(enabled: Boolean) = RimeNative.setOption(id, "private_mode".toByteArray(), !enabled)

    override fun close() = RimeNative.destroySession(id)
}
