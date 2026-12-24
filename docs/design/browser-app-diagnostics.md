# T-Agent Browser: diagnostics

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md). The app: [browser-app.md](browser-app.md).

The browser records its own errors and what goes wrong in its extensions, and sends it to the main engine, where `tcli browser diag` reads it. So a problem of the browser can be looked into without asking the person to restart it with a debugging port (the request behind it: agent report r-69aec4d8; the owner's decisions of 2026-12-23: on by default during the test period, a company computer reports like any other).

Code: `apps/browser/main/diag-scrub.js` (what may be kept), `diag-recorder.js` (the waiting file and the sending), `diag-host.js` (the listeners), `services/browser-diag.js` (the store, the way to the main engine; it cleans with the copy `lib/browser-app-contract/diag-scrub.js`), `routes/browser-diag.js`, `scripts/tcli-browser-diag.js`. Tests: `test/browser-diag.test.js`, `test/browser-app-diagnostics-electron.test.js`. The debug log: `debug-log.js` (the files), `debug-log-host.js`, `webauthn-preload.js`, `webauthn-shape.js`, `test/browser-app-debuglog.test.js`, `test/browser-app-debuglog-electron.test.js`.

## What is recorded

| kind | what |
| --- | --- |
| `main-error` | `uncaughtException` and `unhandledRejection` of the main process |
| `render-gone` | a renderer or helper process ended other than by a normal exit |
| `console` | console warnings and errors of the browser's windows and own pages |
| `preload-error` | a preload script that failed to load |
| `ext-console`, `ext-error` | warnings, errors and uncaught exceptions of extension backgrounds and extension pages, with id, name and version |
| `ext-api` | a `chrome.*` call the extension library could not answer: the call's name, fixed facts of its first argument (`type`, `state`, `focused`, `incognito`, `reasons`, and `url` as `own page`, `another extension`, `web`, `none` or a scheme) and the error |
| `ext-life` | installed, updated, enabled, disabled, removed, failed to load, background started and stopped |

Each event has its time, the browser, Electron and Chromium versions, the engine, the source (`main`, `ui`, `extension:<id>`), a count and a signature (kind, source, call, level and the message without its numbers).

## What is never recorded

Nothing reads form contents, passwords, cookies, request headers or bodies, or the clipboard. Lines of web pages, content scripts of extensions, and `log`, `info` and `debug` lines are not listened to. Everything kept goes through one function, `cleanEvent` of `diag-scrub.js`, in the browser and again on the engine:

- only the listed fields; a web address is its scheme and host name; an extension's or the browser's own page keeps its path without query and fragment; a file address is `file://` (the app's own code keeps the path inside the app); `data:` addresses and query strings go;
- cookie and authorization lines, values after names such as password, token, user or email, bearer values, mail addresses, UUIDs, JWTs, long token-like strings and long digit runs become placeholders; the home folder becomes `~`;
- a message is at most 500 characters, a stack or place at most 1500.

The rules work on text and cannot know every secret: a secret an extension writes into a warning in a form none of them matches would be kept.

## The way to the main engine

1. The browser keeps events in `diagnostics-queue.json` of its profile (at most 500 events and 512 KB, the oldest dropped). The same event again is counted on the waiting one; after a delivery the same signature waits 5 minutes, so a loop adds one row per 5 minutes.
2. Every 5 seconds, while connected, it sends a batch (at most 50 events, 40 KB) with the bridge request `diag.upload`. Only a paired browser of kind `app` may send it.
3. The engine scrubs again. When it is the main engine (or none is marked) it stores; else it sends the batch to the main engine through `services/personal-home.js` (feature `browser-diag`, sealed, link tokens only). The routes that take events are only in the inner app the main engine runs for a linked engine; there is no web route to add events. An upload is at most 100 events and 64 KB.
4. Events are answered by id as accepted only when stored. Only then does the browser remove them; after a failure it waits longer (up to 10 minutes) and sends the same ids, which are stored once.

## The store

`<data home>/browser-diag/diag-YYYY-MM-DD.jsonl` on the main engine (mode 0600, the day it arrived), kept 14 days like the VPN log, at most 5 MB a day (further events of that day are dropped). Files only: no table and no state key.

## Reading

`tcli browser diag list | show <id or signature> | summary`, with `--since`, `--engine`, `--source`, `--kind`, `--limit`, `--json`; on an engine that is not the main one the main one is asked. Lines are at most 60 characters.

## The switch

"Send diagnostic information" on `tagent-browser://settings` (`diagnostics.enabled` of `browser-settings.json`, on by default, this computer's browser only). Off: nothing is recorded, the waiting file is removed, nothing is sent. Events already on the main engine stay their 14 days.

## The debug log

The diagnostics above hold warnings and errors and go to the engine. For a problem they cannot explain there is a second, temporary and detailed log that is only ever read on this computer.

**The switch.** "Debug log" on `tagent-browser://settings`, section Diagnostics (`debugLog.enabled` and `debugLog.since` of `browser-settings.json`; off by default, this computer's browser only; independent of "Send diagnostic information"). It turns itself off 24 hours after it was switched on (looked at when the app starts and every minute). Switching it off, by hand or by itself, removes the files.

**Where and how long.** `<profile>/debug-log/current.log` and `previous.log`, by default `~/Library/Application Support/T-Agent Browser/debug-log/` (folder 0700, files 0600). At each new hour, and when `current.log` would pass 5 MB, `current.log` becomes `previous.log`; a file older than the hour before is removed, also at a start. So there is at most the last one to two hours. Lines are buffered for up to half a second and appended together; a failed write loses lines and disturbs nothing.

**What is written**, one line each: the UTC time, a kind, the text (at most 1000 characters, through `scrubText`):

- `webauthn`: the passkey requests of pages (below);
- the kinds of the table above (`main-error`, `render-gone`, `console`, `preload-error`, `ext-console`, `ext-error`, `ext-api`, `ext-life`), each occurrence;
- `ext-log`: the `log`, `info` and `debug` lines of extension backgrounds and extension pages (popup and windows included);
- `page`: warnings and errors of web pages, with the site (content scripts' warnings appear here too);
- `main`: `console.warn` and `console.error` of the app's main process.

Lines of the app's start before the profile is ready are only in the diagnostics. `log` and `info` lines of pages (and so of extensions' content and page scripts) are not written.

**Never written:** what "What is never recorded" lists, as far as the scrub rules can know it; a secret that a page or an extension writes into a console line in a form no rule matches would be in the file. **Not uploaded:** the `webauthn`, `ext-log`, `page` and `main` lines never enter `diagnostics-queue.json`; they are more than the diagnostics promise to send. The other kinds are recorded and uploaded as before. Pairing therefore does not matter for this log.

**Reading.** The files are plain text and can be read directly. Beside the switch: "Copy the last 200 lines" and "Show in Finder". There is no `tcli` command.

### Passkey requests

For a problem like "the site says the passkey is there, the password manager says none is saved": what did the site ask for? One `webauthn` line per `navigator.credentials.create` / `.get` with `publicKey`, written when the call settles, or after 120 s with the outcome `pending`; at most 60 a minute.

This is the one thing that does not only listen: a small observer is installed into web pages, only while the log is on. A change counts for pages loaded afterwards, so open tabs need a reload.

**The line**: the site (scheme and host, taken from the tab, not from the page), `create` or `get`, `rpId` as requested or `(none)`; for `get` the number of `allowCredentials` with at most 20 fingerprints and `mediation`; for `create` the number of `excludeCredentials`, the algorithm numbers, `residentKey` or `requireResidentKey`, `attachment`; `uv`; `by` (`extension`: a replaced function answered without the browser's own; `browser`: the browser's own was called; `extension>browser`: a replaced function handed the call on to it); the outcome (`ok`, `pending` or the error's name), the fingerprint of the created or used credential's id, the time, and the error's message cut to 120 characters. A fingerprint is the first 8 hex characters of the SHA-256 of the id's bytes, so a `create` and a later `get` can be compared: same `rpId`, and is the created fingerprint among the allowed ones?

`... webauthn https://example.org get rpId=example.org allow=2 [1a2b3c4d,9f8e7d6c] by=extension -> NotAllowedError (310 ms) | No passkey is saved`

**Never:** a credential id, a challenge, a user handle, user or display name, a public key, attestation or assertion bytes, client data JSON, a path or query of an address. The ids reach the main process as hex only to be hashed. An error's message is written by the site or the extension: the observer removes the request's names and ids from it (in the usual encodings) and any long run that could be a key. A `get` holds no user name, so a short name that the extension writes into its own error message would stay in the local file.

**How it is installed, and why before extensions.** `webauthn-preload.js` is a session preload, registered only while the log is on; on `http:` and `https:` pages it runs its function in the page's world (`contextBridge.executeInMainWorld`). A preload runs before every script of the page, including a `world: 'MAIN'` content script at `document_start`, which is how Bitwarden replaces `create` and `get`. A plain wrapper would then see only the fall-back calls, so the two are defined on `navigator.credentials` as accessors: the setter keeps what was assigned, the getter gives one stable wrapper per function that records and calls it. A reference taken before an assignment (the extension's saved browser function) keeps calling what it meant and marks the fall-back. An extension that puts its saved browser function back by assignment looks like a replaced function that hands on. A hand-over is recognised by the same options, `publicKey` or challenge object; an extension that builds new ones makes a second line, by the browser. The page and the extension get the same arguments, `this`, result or rejection, one microtask later. A function taken from `CredentialsContainer.prototype` is not seen.

**Frames.** The app's preloads run in the main frame only (Node integration in sub-frames stays off), so **a call from a sub-frame is not written**, and every line is from a top frame. If a passkey step leaves no line while the log is on, it ran in a frame (or in a page loaded before the switch).

## Known limits

- An interface the browser does not have at all (`chrome.sidePanel`) is seen only as the extension's own error (`Cannot read properties of undefined`), with no call name.
- A failed `chrome.offscreen` call does not pass the library's router: it is seen only when the extension writes or throws it.
- Calls that fail while an extension is first loaded, before the router is watched, are not named.
- An engine older than this feature answers the request as unknown, and the browser keeps the events in its file.
