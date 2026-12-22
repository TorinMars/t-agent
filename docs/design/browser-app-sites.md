# T-Agent Browser: what websites may do, failed pages and clearing data

Part of the design index in [DESIGN.md](../../DESIGN.md). The app is `apps/browser/`; see [browser-app.md](browser-app.md).

## Websites

`main/site-host.js` (Electron wiring), `main/site-permissions.js` (the decision and the store), `main/load-errors.js` (error words, certificate exceptions, the in-tab page), `main/i18n.js` (the words of native dialogs and in-tab pages), `main/signin-window.js` + `ui/SignIn.jsx`, `main/clear-data.js`, `ui/SiteSettings.jsx`.

The rule for all of it: what grants something to a website, or gets past a warning, is chosen by the person in the app's own UI. No bridge command reaches it, and nothing of it is granted while an agent session holds the tab.

### Permissions

The profile session's request and check handlers go through `permissions.js`: the pages of an installed extension keep their clipboard rule, everything else goes to `site-host.js`. The UI's default session still refuses everything.

| Electron permission | Web page | While a session holds the tab |
| --- | --- | --- |
| `fullscreen`, `pointerLock` | Always | Refused while the cover is up (a recording has no cover) |
| `clipboard-sanitized-write` (writing on a user gesture; without one Chromium asks for `clipboard-read`, so the person is asked) | Always | Always |
| `persistent-storage`, `background-sync`, `screen-wake-lock`, `mediaKeySystem`, `sensors`, `midi` (without sysex) | Always | Always |
| `media` (camera, microphone), `geolocation`, `geolocation-approximate`, `notifications`, `clipboard-read`, `midiSysex` | Ask | Never, also not a saved Always allow |
| `local-network`, `local-network-access`, `loopback-network` | Ask (one kind, "devices on the local network"; Chrome asks too) | Never |
| `openExternal` (`mailto:`, `tel:`, app links) | Ask | Never |
| `display-capture` (screen sharing) | The picker, every time | Never |
| `hid`, `serial`, `usb` (and device permissions), `fileSystem`, `keyboardLock`, `automatic-fullscreen`, `window-management`, `local-fonts`, `idle-detection`, `speaker-selection`, `storage-access`, `top-level-storage-access`, `deprecated-sync-clipboard-read`, `captured-surface-control`, `payment-handler`, `periodic-background-sync`, `background-fetch`, `nfc`, `smart-card`, `system-wake-lock`, `web-printing`, `web-app-installation`, `ar`, `vr`, `hand-tracking`, `unknown` | Never | Never |

- **Origins.** A choice belongs to the requesting origin; a frame's request names the frame's origin and, when different, the page around it. The device permissions need a secure origin for both (`https`, or `localhost`, `127.x`, `[::1]`).
- **The question** is a native sheet on the tab's window: Block (default), Allow this time (until the page is left), Always allow. Block is saved; a blocked site is not asked again. One question per page: the same one again waits for the answer, a different one is refused. A background tab is asked when it is shown, except for reading the clipboard, which is refused there at once.
- **Saved choices** are in `<userData>/site-permissions.json` (`{ version, sites: { origin: { kind: 'allow' | 'block' } } }`), local to this computer. A missing or damaged file means nothing is saved.
- **macOS.** After a site is allowed the camera and the microphone also need the system's consent (`askForMediaAccess`); the built app carries `NSCameraUsageDescription`, `NSMicrophoneUsageDescription`, `NSLocationUsageDescription` and `NSLocationWhenInUseUsageDescription` (`scripts/build-browser-app.js`).
- **Links for another application.** A tab still never loads such an address; the app asks (Cancel, Open, and on a secure origin "Always open links of this kind from this site") and calls `shell.openExternal`. Never for `http`, `file`, `javascript`, `data`, `blob`, `about`, `chrome*`, `devtools`, `view-source`, `tagent*` and the like. A saved choice opens at most once in 1.5 s per page.
- **Screen sharing** uses the macOS system picker (`useSystemPicker`); where there is none, a native menu of screens and windows. No sound is captured. It is never saved.
- **The agent rule.** A session "holds" a tab when it owns it (also while `tabs.open` is still loading it) and the person has not taken it over; a popup of a held tab is held too. Then no question is shown, and a line "Refused: the page wanted to ..." appears among the steps of the session panel. After Take over the tab is the person's and the rules apply as usual.
- **Site settings** `tagent-browser://site-settings` (app menu "Site Settings…", and `window.tagentBrowser.chrome.siteSettings()` from the UI window, for the address bar's lock): the site of the tab in front with every permission, then every site with saved choices; each a select of Ask, Allow, Block, Remove per site, "Reset all" (confirmed). Requests `site:list`, `site:set`, `site:remove`, `site:reset` are answered only for that page, and changes (and "Clear browsing data") are refused from a tab a session holds.

### Error pages

- **A load that failed** (`did-fail-load` of the main frame, not an aborted one, `http`/`https` only): the page is drawn inside the tab's own empty error document (an opaque origin, so the failed site gets nothing), so the address, Back, Forward and Reload work as usual. Words by class: not connected, site not found, refused, too slow, closed, unreachable, too many redirects, other with the code; a Retry button. History keeps the old title of the address.
- **A certificate problem** on the main frame: a warning with the host, what is wrong (another name, expired, not trusted, other) and the code; "Back to safety" is the main button; "Advanced" has "Proceed to <host> (unsafe)", which allows that host and certificate fingerprint until the app quits (in memory only). While a session holds the tab there is no Proceed and a saved exception is not used. Sub-resources with a bad certificate are refused silently. The tab model has `certificateError` (event `security`) so the address bar can show "Not secure".
- **A tab whose process ended** (`render-process-gone`) gets a page over it with Reload; the tab strip keeps the title.

### Sign-in

The `login` event (basic and proxy authentication) opens a small window of the app (host, realm, user name, password, Cancel, Sign in). Nothing is stored by the app (Chromium keeps the answer in memory for the session). Cancelled while a session holds the tab.

### Unsaved changes

`beforeunload` shows "Leave site? Changes you made may not be saved." with Stay (default) and Leave, for navigation, reload, closing a tab and closing a window. A close the person makes is asked also while a session holds the tab; anything else then stays. A close by a session or an extension does not ask. To close a window the app looks (through the debugger protocol) for tabs whose main frame has a listener and asks for those only; one Stay keeps the window. A tab closed by the person therefore goes a moment after the call, not within it; a page that does not answer at all is closed after 3 seconds. Quitting the app does not ask.

### Clearing browsing data

The History page's "Clear browsing data": a time range and four kinds: browsing history, download history (both follow the range; running downloads stay), cookies and other site data, cached files (both always all time, and the dialog says so). Cookies and site data use `session.clearData` without the origins of installed extensions, plus the HTTP sign-in cache. The pairing with the engine (`bridge-pairing.json`), bookmarks, saved site permissions, extensions and their storage are not touched.

## Not done

- A page's `Notification.permission` and `navigator.permissions.query` read `denied` until the person allowed the site (Electron's check handler can only say yes or no), so a site that looks first does not ask.
- Web Push does not work (Electron has no push service). Location depends on Chromium's location provider in Electron and was not tried on a real machine.
- A camera or microphone already running in a tab is not stopped when a session takes the tab.
- A leave question from a frame inside the page is asked on navigation, but closing a window looks at the main frame only.
- Permissions, sign-in and the dialogs were not tried by a person with real devices; the system picker was not opened by the tests.
