# Another computer's browser

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** A session on one linked computer using T-Browser on another: the switch and its guard, the choice of browser, the command path, approvals on the session computer, what does not cross computers.

A session on one linked computer (the **session computer**) uses T-Browser on another (the **browser computer**) with `tcli browser`. The person answers the browser's questions on the session computer's pages or in that browser.

Code: `services/browser-remote-client.js` (session computer), `routes/browser-remote.js` (`/v1/browser-remote`, both directions), `services/browser-remote-access.js` (the state), `lib/browser-remote-rules.js` (capability, methods, messages), and the parts of `services/browser-bridge.js`, `browser-approvals.js`, `browser-sessions.js`, `browser-tab-care.js` and `routes/browser-ext.js` named below. Test: `test/browser-remote.test.js`. Nothing in the app or the extension changed.

## The switch

"Let my other computers use this browser" (Settings → Apps and plugins → Browser → Other computers), off by default, `system_state` `browser_remote_v1` (device scope, never synced). It covers T-Browser only (paired browsers of kind `app`), never the Chrome extension. With it off a linked computer learns only `{ exists: true, allowed: false }`, and commands, waits and answers are refused (`REMOTE_NOT_ALLOWED`).

**Guard.** `PUT /api/browser-ext/remote-access` is behind the page's login and same-origin gate like every setting. It also refuses a route run in-process for an agent (`lib/internal-request.js`, so `tcli settings`) and a request with terminal headers (`PERSON_ONLY`). No linked engine has a way to it: it is not on the list of `routes/device-settings.js`, and `/v1` has no route for it. In the registry of `tcli settings` it is `browser.remote-access`, level `page`. As with every page setting, in the access mode "local access only" a program on the computer can call the page's API.

While on, the card shows the last use (computer, session name, how long ago).

## The link and who is calling

`/v1/browser-remote` takes the token of a live service link only. The calling computer is the link's `peer_instance_id` and name, never a field of the body. `/v1/info` lists `browser:remote`; a computer without it is "runs an older version" on the other side.

## Choosing the browser

- `browser_default_v1` is `{ default: 'extension' | 'app' | null }` or `{ default: null, computer: { instance_id, name } }`. `PUT /api/browser-ext/default` takes `{ default: 'linked', computer: '<instance id>' }`. An older T-Agent reads the second shape as "newest".
- "The newest one that connected" is among this computer's browsers only.
- A command with `--browser <id>` goes where that browser is. Without it, to the chosen computer when one is chosen. A chosen computer that cannot be reached, is older or does not allow it is an error (`REMOTE_UNREACHABLE`, `REMOTE_OLDER`, `REMOTE_NOT_ALLOWED`), **never another browser**: `bridge.command` itself refuses a terminal's command without a browser while a computer is chosen.
- `GET /api/browser-ext/linked` and `linked` of `tcli browser status` list the linked computers' browsers (online, offline, not allowed, older).

## A command

The session computer posts `{ method, params, timeout_ms, session }` to `/v1/browser-remote/cmd`, with `session` = its task and terminal ids and labels (cleaned on arrival). The browser computer runs it through its own bridge with the session key `<session computer's instance id>|<task>|<terminal>`, so tabs, rules and the tab care are as for a local session (tab care keys carry the instance id, so equal ids of two computers never collide). The answer is `{ done: true, result }`, or `{ done: false, pending: { wait_id, approval }, request }` while the person is asked; the session computer then polls `/cmd/:wait_id` and gives `tcli` its own wait, so `tcli` behaves as with a local browser. When the link drops after the command was sent, the message says it may still have run (`REMOTE_LOST`).

The tab rule is unchanged. A remote session uses the tabs T-Agent opened (its own `open` first, as the last tab of the terminal); the browser computer's tabs cannot be handed to it, since its side panel lists only its own sessions.

The end of an agent's turn and a closed terminal are told with `POST /ended`, so the browser computer's tab care closes the tabs.

**Noted on both.** The browser computer keeps the last use and writes a log line per command; the session computer writes one too. A log line has the method, the ids and the computer, never params, results or page content.

## Approvals

The browser computer's approvals service records the question of a remote session with no task id of its own (it shows on no task there; the app shows it as usual). The session computer gets it in the answer of the command, shows it on its pages and notices with its own task and terminal ids, and forwards the answer (`POST /approvals/:id/answer`). The browser decides which answer was first. When it was answered in the browser, the session computer asks how (`GET /approvals/:id`) and drops the card. "Always allow" is saved on the browser computer under the remote session's key. "Interrupt the session" in the browser goes back over the link (`POST /interrupt`), only for a session that used that browser.

## Not yet

Upload, downloads, recordings (and `open --record`), workflow runs: each is refused with `REMOTE_UNSUPPORTED` and its own words, on both computers. A scheduled prompt that continues in a new session does not move its "Always allow" rules on the browser computer.
