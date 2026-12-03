# Browser downloads

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

Files a session downloads in the browser (extension 1.1.0): tracking in the extension, the file route on the tcli relay and `tcli browser download`. The agent clicks a download link with `tcli browser click`; the browser saves the file in its own download folder; the agent then gets the file into its task with `tcli browser download get`. This is feature C of the side panel work (the wire contract is section 3.13 of the plan; the sessions and the gate are in `docs/design/browser-permissions.md`).

## What is tracked

- Code: `extensions/chrome/downloads.js` (the worker's module), `routes/browser-downloads.js` and `services/browser-downloads.js` (the file), `scripts/tcli-browser-downloads.js` (tcli).
- A download is tracked only when a T-Agent command acted in a tab in the 10 seconds before Chrome started it (`chrome.downloads.onCreated`). The worker calls `noteCommand(tabId, method, session)` for every command that used a tab; only acting commands count (everything except the reads `page.snapshot`, `page.query`, `page.wait`, `page.screenshot`, `page.console`, `page.fetch`, `page.dialog`, `debug.detach`, `tabs.list`, `tabs.activate`, `tabs.close`, `tabs.reveal` and the `net.*`, `record.*` and `downloads.*` methods). The person's own downloads are never listed, and neither is one that no recent command explains.
- Attribution of a download to a tab, among the tabs with an acting command in that window (a tab that is gone is left out): the tab whose address equals the download's `referrer` (a `#fragment` does not count); else the most recent tab whose site (`siteOf` of `./site.js`) is the referrer's, the final address's or the address's of the download; else the most recent one. The entry belongs to the session of that command (`meta.session.key`); with an older server there is no session and the entry has `session_key: null`.
- A session sees only its entries: `downloads.list` and `downloads.wait` filter by the session of the command (a command without a session sees only the entries without one). A named download of another session is `DOWNLOAD_NOT_FOUND`, the same answer as a download that does not exist.

## The entry

```json
{ "download_id": "d_17", "tab_id": 123, "session_key": "9f2c0e…|21|term-b",
  "url": "https://acme.example/reports/q3.pdf", "filename": "q3.pdf", "path": "/Users/dana/Downloads/q3.pdf",
  "mime": "application/pdf", "bytes_total": 214032, "bytes_received": 214032,
  "state": "complete", "error": null, "danger": "safe", "started_at": 1764600000000, "ended_at": 1764600002000 }
```

- `download_id` is `d_` plus Chrome's id (unique while the browser runs). `state` is `in_progress`, `complete` or `failed` (Chrome's `interrupted`; `error` is Chrome's reason, for example `NETWORK_FAILED`, `FILE_NO_SPACE`, or `ERASED` when the person removed an unfinished download from Chrome's list). `path` is Chrome's `filename` when it is an absolute path, else `null` (Chrome has not chosen the place yet); `filename` is its last part. `url` is cut at 300 characters. `bytes_total` is `null` while the size is unknown. `danger` is Chrome's value (`safe` and others); a file Chrome holds as dangerous stays `in_progress`.
- Chrome sends no event for the bytes received: `downloads.list` and `downloads.wait` ask `chrome.downloads.search` for every unfinished entry they return.
- At most 50 entries, kept in `chrome.storage.session` as `downloads`; the oldest finished one is dropped first (an unfinished one only when all are unfinished). `download_meta` holds the recent acting commands (tab, time, session; at most 20, so a restarted worker still explains a download that woke it) and the ids a `wait` has returned. Nothing goes to `chrome.storage.local`: a restart of the browser forgets the entries (Chrome's ids start again).
- Tabs: `chrome.tabs.onReplaced` moves the entries and the recent command of the old tab id to the new one; `onRemoved` forgets the recent command and keeps the entries (a download often ends after its tab closed).
- The listeners (`onCreated`, `onChanged`, `onErased`, `tabs.onRemoved`, `tabs.onReplaced`) are registered synchronously in `initDownloads`, which the worker calls once at the top level, so a restarted service worker does not lose the event that woke it. Their work runs one after the other, after the worker's `ready` promise, so `onChanged` never overtakes the `onCreated` of the same download. Without `chrome.downloads` (the other fake-Chrome tests) nothing is registered.

## Methods

Neither needs a tab; both run before `getTab`. A `tab_id` of `null` is the same as none (the file route sends `null` so that the bridge does not add the tab this terminal used last).

| Method | Params | Answer |
| --- | --- | --- |
| `downloads.list` | `{ tab_id?, download_id?, limit? ≤ 50 }` | `{ downloads: [entry] }`, newest first |
| `downloads.wait` | `{ tab_id?, download_id?, timeout_ms? }` (default 30000, at most 110000) | `{ download: entry, done: true }` when the entry is `complete` or `failed` |

`wait` takes the newest entry of the session (in the tab, when `tab_id` is given) that no earlier `wait` has returned, or the named one (which may be asked again). When there is none yet it waits for one to start. It does not change its mind: the entry chosen first is the one it reports. At the timeout it answers `{ download, done: false }` when the entry is still in progress, else `TIMEOUT` "No download started in this tab". A download that a `wait` returned with `done: true` is not chosen again (the list still shows it). Errors: `BAD_PARAMS` (a bad `tab_id`, `download_id` or `limit`), `DOWNLOAD_NOT_FOUND`.

The hello lists `downloads` in `features` and the two methods in `methods`; an older extension answers `UNKNOWN_METHOD` as for any unknown method.

## The file route

`GET /api/tcli/browser/downloads/:id/file` on the tcli relay (the hook token and the terminal, as every route there). The route asks the extension for the entry (`downloads.list { download_id, tab_id: null }` with the terminal context, so the extension applies the session) and checks the entry (`services/browser-downloads.js`, `checkDownloadFile`):

1. the id looks like `d_<digits>`, and the extension returns that entry (another session's or an unknown entry: 404 `DOWNLOAD_NOT_FOUND`; an older extension: 400 `UNKNOWN_METHOD`);
2. `state` is `complete` (409 `DOWNLOAD_NOT_READY`);
3. `path` is an absolute string without NUL (404 `DOWNLOAD_NOT_FOUND`);
4. the path resolves (`realpath`) to a regular file (404 `DOWNLOAD_NOT_FOUND`);
5. the size on disk equals `bytes_total` when that is known (409 `DOWNLOAD_NOT_READY`: still being written, or changed);
6. the size is at most 2 GiB (413 `BAD_PARAMS`);
7. it is not a credential: the rules of `services/browser-upload.js` (the folders `.ssh`, `.aws`, `.gnupg`, `.kube`, `.docker`, `.config/gh` and `.tagent` under the home folder, and the names `.env*`, `id_rsa` and its kin, `*.pem`, `*.p12`, `*.pfx`, `.netrc`, `.npmrc`, `.pypirc`, `credentials(.json)`), tested on the real path and on the given one, so a harmless name that links to a key is refused too (403 `BAD_PARAMS`).

The rules are copied, not imported (the upload module's limits differ); `test/browser-downloads.test.js` compares the two on a list of names.

Then it opens the file, checks the open file again (a regular file of the same size), and streams it: `Content-Type: application/octet-stream`, `Content-Length`, `X-T-Agent-Filename: <encodeURIComponent(filename)>`, `X-Content-Type-Options: nosniff`. The file is read as a stream (never loaded into memory) up to the size that was checked. No answer and no log line contains the path.

The browser and T-Agent are on one computer, so the file is already on the engine's disk; the HTTP stream is on purpose, so that a later linked browser provider can proxy it (as the OSS relay proxies `object`), and the file then lands on the engine where tcli runs.

## tcli

`tcli browser download <wait|list|get>` (the group is listed in `tcli browser help`, block "Downloads").

- `wait [--tab T] [--timeout MS]` prints `Downloaded q3.pdf (209 KB) · d_17`, `Still downloading q3.pdf (42%) · d_17; run it again` (or `(209 KB so far)` when the size is unknown), or, exit 1, `Download failed: q3.pdf (NETWORK_FAILED) · d_17`. Without `--tab` it covers the whole session. `--timeout` is at most 110000 (a usage error above it); the command allows the HTTP call 5 s more. `--json` prints the answer (`{ download, done }`) and the exit code stays 1 for a failed download.
- `list [--tab T]` prints one line per entry (id, state or percent, size, name, address); with none it says that only downloads that follow a tcli browser action are tracked.
- `get <id> [-o file] [--force]` writes the file into the terminal's working folder: `-o file` (a folder as `-o` gets the downloaded name inside it), else the downloaded name; a name with a path separator, a leading dot, a control character or more than 200 bytes becomes `download-<id>`. The bytes go to `<file>.tcli-part-<pid>` (mode 0600), which is renamed when the size matches `Content-Length` (the pattern of `scripts/tcli-browser-records.js`); a failure removes it. An existing file is refused without `--force` (without it the part file is linked into place, so a file that appeared meanwhile is never overwritten). It prints `Saved q3.pdf (209 KB)` (the path relative to the working folder, or absolute when outside it); `--json` prints `{ download_id, file, size, filename }`.
- Names from the page are shown on one line without control characters (a terminal escape in a file name does nothing).
- Exit codes follow the status: `DOWNLOAD_NOT_FOUND` 404 is 3, `DOWNLOAD_NOT_READY` 409 is 1; both come with their hint (`lib/browser-error-hints.js`).

## Asking before a download

A tracked download of a session is paused at once and the person is asked whether it may start (extension 1.2.0). The worker gives the downloads module the hook `ask: info => gate.askDownload(info)`; the module calls it with `{ tab_id, session_key, filename, bytes, url, site_url }`, where `url` is the download's address and `site_url` the address of the tab the download is attributed to (the site of the question and of a rule). The gate answers `'allowed'` at once when nothing needs asking: an older server, an entry without a session, a handover in mode `free`, a `download` rule for that session and site, or a download question allowed on that tab in the last 10 seconds. Else it opens a question without a held command (`cmd_id: null`, `action.verb: 'download'`, the file name and size, the tab's site), which waits up to 5 minutes for an answer `'allowed' | 'denied' | 'expired' | 'cancelled'`.

- The person sees the question in the Chrome side panel and on the T-Agent page, like the other questions of the tab; `Always allow downloads on {site}` adds the rule for that session and site. While it is open the tab is `waiting` and other commands on it are refused; `downloads.list` and `downloads.wait` do not take a tab and pass.
- While the question is open the entry has `asking: true` and stays `in_progress`. An allowed download resumes. A `tcli browser download wait` that finds it not done prints `Waiting for the person to allow the download of q3.pdf · d_17; run it again` (exit 0, like "Still downloading"); `--json` prints the entry with `asking: true`.
- A denied or cancelled download is cancelled and erased from Chrome's list; its entry becomes `failed` with `ACTION_DENIED`, and `ended_at` is set. An expired question gives `ACTION_TIMEOUT`. The Chrome events for that cancel and erase do not change the answer.
- Limits: the pause follows Chrome's `onCreated`, so a small file can complete first; a pause Chrome refuses (the file is done, or the download cannot be paused) leaves the entry as it was and nothing is asked. With "Ask where to save each file before downloading", Chrome's own dialog appears as well; the file starts only after both the place is chosen and the question is answered. A download Chrome blocks or holds as dangerous may never reach a pausable state; it is left as Chrome leaves it, not asked.

## Known limits

- The redaction of the worker (`lib/browser-redact.js`) hides any value under a key whose name has the word `session` in it, so `session_key` of an entry reaches the server as `<redacted:N>`. Nothing depends on it: the extension filters by session itself, and the route needs only the id and the file.
- The 10 s window is the only evidence of "T-Agent started this"; a download started by a script a command ran earlier (more than 10 s before) is not tracked. A page that opens its download in a new tab acts through the opener tab, which is the one attributed.
- A download Chrome holds as dangerous never becomes `complete` until the person accepts it; `wait` ends with `done: false`.

## Tests

- `extensions/chrome/test/downloads.test.cjs`: a fake `chrome.downloads` (what is tracked, the three attributions, progress, complete, interrupted, `wait` once per entry, both timeouts, sessions, the 50 limit, a restart of the worker, replaced and removed tabs), and one test in real headless Chromium: a click on an `a[download]`, then `downloads.wait` reaches `complete` and the path is readable. Playwright takes over downloads and names the files by a GUID, so the test sets the browser's own behaviour back with `Browser.setDownloadBehavior { behavior: 'allow', downloadPath }` (a temporary folder) and also writes the download folder into the profile's `Preferences`; `acceptDownloads: false` would cancel every download.
- `test/browser-downloads.test.js`: the route against the relay, the bridge and a fake extension (headers and bytes, not ready, other session, not a regular file, credential names, size mismatch, the limit, no path in an answer, an older extension), and the three tcli commands run as a terminal runs them.
