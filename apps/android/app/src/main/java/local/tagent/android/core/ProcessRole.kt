package local.tagent.android.core

/**
 * Which part of the app this process is ("Processes" in docs/design/app-merge.md). The keyboard runs in `<package>:ime`: it must start none of what the main
 * process starts, and above all nothing that reads the login cookie (a second process may not open the WebView's data). Pure, covered by ProcessRoleTest.
 */
object ProcessRole {
    fun isMain(processName: String?, packageName: String): Boolean = processName == null || processName == packageName
}
