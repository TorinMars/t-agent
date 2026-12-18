# Extension spike: the Bitwarden check (2026-12-19)

Throwaway code that answers one question: does the Bitwarden browser extension (Chromium, Manifest V3) work inside T-Agent Browser
(Electron `session.loadExtension` plus `electron-chrome-extensions`)? The results are in "Bitwarden check (2026-12-19)" in
`docs/design/browser-app-extensions.md`. This is not a product feature and not part of `scripts/test-manifest.js`: it needs a download (the
extension) and, for the account steps, a server and an account, so it never runs in the test suite.

## Files

- `loader.js` - installs `electron-chrome-extensions` on the profile session, loads the unpacked extension(s), registers the app's tabs for
  `chrome.tabs`, collects the service worker's console output into a JSON-lines log. The hook that started it in `main/index.js`
  (`TA_BROWSER_EXTENSIONS_DIR`) was removed in item E.1: the app has real extension support now (`main/extensions.js`). This file is kept as reference
  only; `explore.js`, `probe.js` and the other scripts that need it will not start it any more.
- `explore.js` - loads the extension, waits, prints the service worker state, the content-script worlds of the page, the popup and
  the web-accessible resources, and writes screenshots (`webContents.capturePage()`) and the event log into an output folder.
- `probe-ext/` - our own tiny extension that calls the `chrome.*` APIs Bitwarden depends on and logs one `PROBE:` line per call; `probe.js`
  runs it in the app (also: main-world scripts, web-accessible resources, `use_dynamic_url`, the library's popup window).
- `chromium-compare.js` - the same extensions in Playwright's Chromium, to tell Electron's gaps from the extension's.
- `test-server.js` - a local login form (`/login`) and a WebAuthn page (`/webauthn`, `navigator.credentials.create/get`), open them as
  `http://localhost:<port>/...` (`localhost` counts as a secure context).

## Running it

```sh
cd apps/browser && npm install     # Electron and electron-chrome-extensions (see ../README.md for the proxy variables)
# Get the extension into a scratch folder OUTSIDE the repository (never commit it; parts of it are GPL-3.0):
#   curl -L -o bw.crx 'https://clients2.google.com/service/update2/crx?response=redirect&prodversion=140.0.0.0&acceptformat=crx2,crx3&x=id%3Dnngceckbapebfimnlniiiahkandclblb%26uc'
#   then unzip it after the CRX3 header (12 bytes + the header length stored at bytes 8-11, little endian) into <scratch>/ext
node spikes/extensions/explore.js <scratch>/ext <scratch>/out
node spikes/extensions/probe.js <scratch>/out
node spikes/extensions/chromium-compare.js <scratch>/ext <scratch>/out
```

All three run headless (no display needed). The popup window of the library is never shown headless (Chromium reports no preferred
size for a hidden window); `explore.js` sets its size by hand to capture it.
