# Android crash reports

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Android crash reports without the phone: the recorder's whole cause chain, one file per crash, the crash store of the main engine (signatures, counts, 200 entries, 30 days), the retrace through R8's mapping (attached to the GitHub Release), the one T-Attention task per new crash, `tcli crash`

The owner and the agents find and fix a crash of the Android app from the engine alone, without connecting the phone with adb (the user's request, 2026-12-21, after 2.275.0 closed at once on a Xiaomi phone). The phone records the whole cause chain, the main engine groups the crashes, puts the names and line numbers of the source back, says so in T-Attention the first time, and `tcli crash` shows the result.

## The crash recorder on the phone

`CrashRecord.kt` (the handler and the files) and `core/CrashReport.kt` (the pure part, `CrashReportTest`):

- **Installed first**, in `TAgentApp.attachBaseContext` (a second call from `onCreate` does nothing), so that a crash of a content provider or of a library's start-up code is seen too.
- **One file per crash** in `noBackup/vpn/crash-pending/crash-<ms>-<n>.jsonl`, written synchronously and forced to the disk (`FileDescriptor.sync`) before the previous handler runs. The older recorder had one file that each crash overwrote and each start deleted; in a crash loop (the app crashes at the same place on every start) the start's background thread could delete the record that the new crash had just written. The start reads only the files it listed, so a crash of this run keeps its file; at most 20 files are read, the older ones are dropped. The file of the older recorder (`crash-pending.jsonl`) is read like the others.
- **Sent at once**, on a thread the handler waits for at most 3 seconds (`VpnLog.sendNow`, `POST /api/android-app/vpn-log`). The file is deleted only when the engine took at least one event (`accepted` in its answer; before, any 200 counted, also "accepted 0, rejected 1"), or refused it for good (400, 413). Otherwise the next start puts it into the normal VPN log path.
- **A record that cannot be built** (an exhausted stack or memory makes `CrashReport.crash` throw) falls back to `CrashReport.minimal`: only the class and the message, so the kind of crash is never lost.
- **The cause chain** (`CrashReport.stackText`): every throwable of the `cause` chain (cycle-safe, at most 8) and then the suppressed ones, each with its class, its message cut to 300 and its first frames: the outer one 16, a cause in the middle 8, the root cause 16 (always kept), a suppressed one 4, with `... N more` for the rest. The whole text is at most 8000 characters; when it is longer the frames shrink step by step (the root cause keeps at least 6), then the suppressed ones and the middle causes go, so the root cause is never cut off. The old recorder kept the first 40 frames overall, and the real root cause of 2.275.0 was cut away.
- **The fields** of a `handler` record: `source`, `thread`, `app` (version name), `code` (version code), `os` (`14 (34)`: release and SDK), `exc` (the outer class), `root` (the class of the root cause), `msg`, `stack`. The phone model is the `dev` of the VPN log line (the upload's `X-T-Agent-Device`). No cookie, token, URL query or file path of the person's content (`CrashReport.redact` on every message).
- **The system's record** (`ApplicationExitInfo`, Android 11 and later) adds an `exit` record for a crash, a native crash or a "not responding" newer than the last one sent. An exit with reason `crash` carries `bare`: `true` when no handler record of this app lies within 15 seconds before it (the handler's times are kept in the `crash_record` preferences); the exit's `app` is the version running when it was recorded, because the system does not say which version died.
- **Last crash** for App settings > About: the preferences hold its time, version and root class (written with `commit()` in the handler); the row "Last crash" shows them (`settings_last_crash*` in the string resources).

### Why a handler record can be missing (2026-12-21)

Two `exit` records (reason crash, 00:59:10.547Z and .551Z) had no `handler` record, while the crash at 02:11:34 had both. The causes found in the code, all of them real:

1. A crash loop: the start's thread deleted the one pending file after the new crash had overwritten it (fixed: one file per crash).
2. A 200 answer with `accepted: 0` was taken as "sent" and the file deleted (fixed: `accepted` is read).
3. A crash before the handler was installed (a content provider, `attachBaseContext`) has no handler (fixed: installed in `attachBaseContext`; what runs earlier than the Application class cannot be covered).
4. The handler itself failing on an exhausted stack or memory (fixed: the minimal record).
5. A library that sets its own default handler later without calling ours (not fixable here; the `exit` record with `bare: true` shows that it happened).

Which of them hit the two records is not known; the `bare` flag on the next such crash says whether the handler ran.

## The crash store (main engine)

`services/android-crashes.js`, called by `services/vpn-log.js` for every accepted `crash` line of a phone (`onCrash`); the line also stays in the VPN log as before.

- **Signature**: the class of the root cause plus the first frame of the app's own code (`local.tagent.`, after the retrace; else the first frame), hashed to 8 hex digits (`id`). An `exit` record the handler already covered (`bare: false`, or, for an older app, a handler record of the same device within 20 seconds before it) is not counted again; an exit without a handler record is a signature of its own (`exit:crash:bare`), and `anr` and `crash-native` have theirs.
- **An entry**: count, first and last seen, the versions and devices with their counts, the newest record whole (`latest`), `fixed_in`, `regressions` and the T-Attention task. At most 200 entries and 30 days (the oldest go first). The same line uploaded twice is counted once (a list of the last 200 `device|time|source|reason`).
- **Where**: the file `<data home>/android-crashes/crashes.json` (mode 0600, written through a temporary file), not the database: it is data of the main engine like the VPN log's files, and it holds no `system_state` key. The cache of mappings is `<data home>/android-crashes/mappings/`.
- **The alert**: the first time a signature is seen, or seen in an app version newer than `fixed_in` (`tcli crash fixed`), one top-level T-Attention task (source `android-crash`, status `waiting_user`) titled `Android crash: <root short name> in <Class.method>`, with the notes: version, device, Android version, thread, root cause and message, the first frame of the app, the count, `tcli crash show <id>`. A repeat only updates the notes of that task (no status change, no new task; a task that was deleted is not made again). At most 5 new tasks a day (the rest are stored without a task). The switch is `tcli crash alerts on|off` (default on, kept in the same file). The app has a screen of its own only in the phone (the About row); there is no page screen, so the gate for new features has nothing to register: it is neither an app nor a pinned place, and its only setting is the switch in tcli.

## Retrace

`lib/crash-retrace.js` reads R8's mapping (ProGuard format with R8's extras: class renames, method line ranges `a:b:type name(args):c:d`, inlined frames written as `type Other.method(args)` which give one frame each, the innermost first, `0:0` meaning no line, the source file in `# {"id":"sourceFile","fileName":"X.kt"}`) lazily: the lines are scanned once for the classes and the members of a class are parsed when a frame of it is retraced (the mapping of a release build has about 250 000 lines and takes about 40 ms). It puts back the class names of the headers (`Caused by:` and `Suppressed:` too) and every frame, with or without the `at` prefix.

The mapping of the crash's app version (the `android_version` of the release that built it, which may be older than the engine's; its mapping stays on that release) is looked for in this order: `apps/android/dist/mapping/t-agent-<v>-mapping.txt.gz` of this install (the build keeps the newest 60), the cache of the engine, then the GitHub Release of that version (`t-agent-<v>-mapping.txt.gz`, fetched with the same host rules as the app's own fetch, at most 32 MB, cached, the newest 12 kept, a version without one is not asked again for 10 minutes). Without a mapping `tcli crash show` prints the raw stack and says which version has none. The signature uses the retraced names, so one crash is one entry across versions although R8 changes the names.

`scripts/release-publish.js` attaches `t-agent-<v>-mapping.txt.gz` from `apps/android/dist/mapping/` to the GitHub Release of the version, after the app's own two assets, independent of them (nothing is uploaded when the build kept no mapping, and a mapping that is attached already is left). Versions released before this have no mapping asset; an engine that built them has the file in its `dist/mapping/`.

## tcli crash

`scripts/tcli-crash.js`, relay `routes/android-crashes.js` (`/api/tcli/crash/*`: the terminal credential on this machine only, 409 `APP_MAIN_ENGINE_ONLY` on an engine that is not the main one, like `tcli vpn`); tests `test/android-crashes.test.js`, `test/crash-retrace.test.js`.

- `list [--since 7d] [--json]`: id, count, last time, version, root cause and where.
- `show <id> [--raw] [--json]`: the newest record with the cause chain and the stack in source names (`--raw`: as sent).
- `fixed <id> [--version X.Y.Z]` and `alerts [on|off]`.

`tcli vpn summary` still has its "Crashes" section (the last crash with a trace, its root cause and first app frame; it now finds the frame also when the newest crash line is an exit record, which has no trace) and points to `tcli crash list`.

## Not verified

The phone's part (the files, the fsync, the About row, a real crash) was built and unit-tested on the JVM but not run on a phone; the download of a mapping from a real GitHub Release was not run (the test uses a fake download); the retrace was tried on the real mapping of 2.275.0 only by hand.
