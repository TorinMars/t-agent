# T-Browser: diagnostics

> The app itself is documented in t-browser (`TorinMars/t-browser`, `docs/design/`); this page is about the server's side. Part of the T-Agent design document; the index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** T-Browser diagnostics: what is recorded and what is never recorded, the way to the main engine, the 14-day store, `tcli browser diag`, the switch.

The browser records its own errors and what goes wrong in its extensions, and sends it to the main engine, where `tcli browser diag` reads it. So a problem of the browser can be looked into without asking the person to restart it with a debugging port (the request behind it: agent report r-69aec4d8; the owner's decisions of 2026-12-23: on by default during the test period, a company computer reports like any other).

Code here: `services/browser-diag.js` (the store, the way to the main engine; it cleans with the copy `lib/browser-app-contract/diag-scrub.js`), `routes/browser-diag.js`, `scripts/tcli-browser-diag.js`. Test: `test/browser-diag.test.js`. The collecting and sending side and the local debug log are in t-browser.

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

## Known limits

- An interface the browser does not have at all (`chrome.sidePanel`) is seen only as the extension's own error (`Cannot read properties of undefined`), with no call name.
- A failed `chrome.offscreen` call does not pass the library's router: it is seen only when the extension writes or throws it.
- Calls that fail while an extension is first loaded, before the router is watched, are not named.
- An engine older than this feature answers the request as unknown, and the browser keeps the events in its file.
