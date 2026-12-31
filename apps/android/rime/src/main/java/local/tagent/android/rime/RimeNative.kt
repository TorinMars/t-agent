package local.tagent.android.rime

/** The raw JNI calls (src/main/cpp/tagent_rime_jni.cpp). Text is UTF-8 bytes. */
internal object RimeNative {
    init {
        System.loadLibrary("rime")
        System.loadLibrary("tagentrime")
    }

    external fun setup(sharedDir: ByteArray, userDir: ByteArray)
    external fun deploy(full: Boolean): Boolean
    external fun createSession(schema: ByteArray): Long
    external fun destroySession(session: Long)
    external fun processKey(session: Long, key: Int, mask: Int): Boolean
    external fun takeCommit(session: Long): ByteArray?
    external fun preedit(session: Long): ByteArray?
    external fun input(session: Long): ByteArray?
    external fun setInput(session: Long, input: ByteArray): Boolean
    external fun candidates(session: Long, limit: Int): Array<ByteArray>
    external fun select(session: Long, index: Int): Boolean
    external fun clear(session: Long)
    external fun setOption(session: Long, name: ByteArray, value: Boolean)
    external fun closeSessions()
    external fun findSession(session: Long): Boolean
    external fun backupUserDict(name: ByteArray): Boolean
    external fun userDataSyncDir(): ByteArray?
    external fun importUserDict(name: ByteArray, file: ByteArray): Int
}
