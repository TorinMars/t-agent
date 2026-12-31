# Mail

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** The Mail plugin: reading QQ Mail, 163, Gmail and other IMAP mailboxes from an inbox page and `tcli mail` (read, mark read or unread, archive; never delete or send; the inbox marks an opened message read, an agent reading does not): presets, accounts on the main engine and sealed, the IMAP service and its limits, the sandboxed HTML view, routes and the relay, the plugin page, and the fake IMAP server of the tests

Why: the person's mail is where invoices, codes and replies arrive, and an agent that works for them often needs to look something up there. Mail is a plugin ("Mail" in the Plugin market) that reads QQ Mail, 163, 126, Gmail, iCloud, Tencent Exmail, Aliyun Mail and any other IMAP mailbox with an authorization code or an app password. The person reads in an inbox page; agent sessions read through `tcli mail`. **Read, mark read or unread, and archive only: nothing is deleted, sent or replied to. A read by the server never marks a message read (`tcli mail read` included); the inbox page marks a message the person opens (the owner's decision, 2026-12-29, which replaces "opening a message changes nothing on the server").**

## What is decided

- **IMAP with an authorization code** (never the login password). Libraries: `imapflow` 2.12.2 (the IMAP client) and `mailparser` 3.15.4 (`simpleParser`), both pinned in `package.json`.
- **Where the accounts live.** On the main engine (each engine keeps its own while no main engine is marked), shared by every device and every client: the engine-neutral rule of "One experience on every device and engine" in `AGENTS.md`. An engine that is not the main one forwards every call to the main engine over the service link (`services/personal-home.js`, feature `mail`, capability `mail:home`), as the Prototypes do. The accounts are one `system_state` row, `mail_accounts_v1`, sealed as a whole with `lib/token-crypto.js` (key from the session secret) and declared in `lib/server-state-keys.js` ("Server state keys" in [server-state-keys.md](server-state-keys.md)). When a main engine is marked later, an engine hands its accounts over once (`services/mail-home.js` `migrate`, `POST /mail/import` on the main engine) and removes them. An older main engine without `mail:home` means each engine keeps its own, with a note on the plugin page.
- **A password never leaves the server.** An account is `{ id, label, address, preset, host, port, security, color, password: { set: true } }` in every answer; the code is read only for the login. It is not in a log, an error, a URL or a header. A refused login says so with the provider's hint ("where to get the code") and never echoes what was typed.
- **Account management is page-only**: add, edit, remove and the switch refuse an agent (`403 MAIL_PAGE_ONLY`), as does the move back that Undo uses.
- **Untrusted content.** A message is data from other people. `tcli mail help` says so, and `tcli mail read` prints a notice line before the text. The HTML is cleaned on the server and shown in a sandboxed iframe (below).

## Presets

`lib/mail-presets.js`. Each preset has a server, a port, `security` and a one-line `hint` shown in the add form:

| Preset | Server | Notes |
| --- | --- | --- |
| QQ Mail | `imap.qq.com:993` | turn on IMAP/SMTP in the settings and generate an authorization code |
| 163 Mail, 126 Mail | `imap.163.com`, `imap.126.com` | the server wants the IMAP ID command (`idCommand`), sent before the folder is opened |
| Gmail | `imap.gmail.com:993` | an app password (2-Step Verification on); archive goes to All Mail |
| iCloud Mail | `imap.mail.me.com:993` | an app-specific password |
| Tencent Exmail | `imap.exmail.qq.com:993` | a client-specific password |
| Aliyun Mail | `imap.aliyun.com:993` | the mailbox password or its independent password |
| Other | host, port and encryption typed in | `ssl` or `starttls`; an unencrypted connection only to a loopback address (tests) |

Outlook.com and Hotmail are listed as "not supported yet" with the reason (Microsoft needs OAuth), not hidden. A preset's host cannot be overridden by a host sent with it; only "Other" takes one. Up to 10 accounts; each gets a colour from a fixed list.

## The service

`services/mail-imap.js` (one connection per account, calls one after another on it, closed after 30 s idle) and `services/mail.js` (accounts, the on/off switch, the merge of accounts, the paging cursor).

- **Folders** with their special-use flags (`inbox`, `archive`, `all`, `trash`, `junk`, `sent`, `drafts`, `folder`), the inbox first.
- **A page of messages**, newest first, with sender, subject, date, unread flag, whether it has an attachment and a snippet (the first text part, partly fetched). The page of several accounts is one list: each account gives its page and the merge takes the newest; the cursor is base64url JSON `{ accountId: beforeUid }`, so nothing is lost or repeated between pages. An account that fails does not blank the others: its error is in `errors`; all failing is an error.
- **Search**: `q` (text), `from`, `to`, `subject`, `since`, `before` (`YYYY-MM-DD`) and `unread`, as IMAP `SEARCH` (UTF-8, so Chinese works).
- **One message**: headers, text, cleaned HTML (cid images of up to 1 MB each inlined as data URLs), the attachment list (a body structure gives the size as it travels; for base64 the shown size is the file's estimate), and `remoteImages` (how many the HTML points at, all blocked).
- **The peek rule.** Folders are opened **read-only** (`EXAMINE`) and bodies are fetched with `BODY.PEEK`, so `\Seen` is never set by reading. The tests check the commands the fake server saw: no body fetch without `PEEK`, no `SELECT` for a read.
- **Mark** sets or clears `\Seen` (the folder is opened for writing only for this).
- **Unread count**: the first page of a list also says `unread`, the folder's unread messages (an IMAP `UID SEARCH UNSEEN` on the folder that is open already; no extra connection), summed over the accounts that answered. A search does not change it.
- **Mark all as read** (`markAll`): the unread messages of the chosen account and folder (every inbox with no account) that match the list's search, the newest **500** over all accounts (`capped` says there are more). It returns exactly the ids it changed; **Undo** (`markMany` with `read: false`) marks those unread, leaving out one that is gone. Both are for the page only. An older main engine without these routes answers `MAIL_MAIN_OFFLINE` ("needs an update") and no `unread` count.
- **Previews** are plain text: comments, `<style>`, `<script>`, `<title>` and a head without a body are dropped, also when the fetched part ends inside one, and style rules left in the text (`stripStyleCode`, `lib/mail-parse.js`) are taken out only when the selector and the properties are CSS, so ordinary braces stay. An HTML part whose first 1200 bytes hold no text is read again up to 32 KB.
- **Archive** moves the message with `MOVE` (`COPY` plus the answer's `COPYUID`) to the `\Archive` folder; on Gmail (capability `X-GM-EXT-1`) it moves out of INBOX into `\All` (All Mail). With no archive folder it is `409 MAIL_NO_ARCHIVE` ("create one in your mail program"): T-Agent creates no folder. **Undo** moves it back (`unarchive`) to the folder it came from; it refuses the trash and junk folders. The new id is in the answer (with `UIDPLUS`; else the message is found again by its `Message-ID` header).
- **Message ids** are `<account id>.<base64url folder>.<UIDVALIDITY>.<UID>` (`lib/mail-ids.js`). A folder rebuilt on the server changes `UIDVALIDITY`, so an old id is `409 MAIL_STALE_ID`, never another message.
- **Limits** (`LIMITS` in `services/mail-imap.js`): 5 MB of a message source read for its text (more sets `truncated`), 25 MB for one attachment (`413 MAIL_ATTACHMENT_TOO_LARGE`), a page of 30 (at most 100), 20 s per call (`504 MAIL_UNREACHABLE`), 10 minutes for an attachment stream.
- **Errors**: `MAIL_AUTH_FAILED` (**424**, not 401: a 401 would sign the page out; with the preset's hint), `MAIL_REFUSED`, `MAIL_UNREACHABLE` (502 / 504), `MAIL_NOT_FOUND` (404), `MAIL_NO_ARCHIVE`, `MAIL_STALE_ID`, `MAIL_ACCOUNT_EXISTS`, `MAIL_LIMIT`, `MAIL_DISABLED` (403), `MAIL_MAIN_OFFLINE` (503: the main engine is away or too old), `MAIL_INVALID` and `MAIL_INVALID_ID` (400), `MAIL_PAGE_ONLY` (403). The messages are English with Chinese in `public/js/i18n-zh-server.js`.

## HTML from other people

`lib/mail-html.js`. `sanitize` keeps an allow-list of tags and attributes (no scripts, frames, forms, objects, event handlers, `javascript:` links), keeps the message's own `style` (cleaned: no `@import`, `url(` to the network, `expression`), makes every link `target="_blank" rel="noopener noreferrer"`, and replaces a remote image address by nothing while counting it. `frameDocument` builds the iframe document: a content security policy first (`default-src 'none'`, no scripts, connect, frames, forms; `img-src data:`), `<base target="_blank">`, a light page style. The page shows it with `sandbox="allow-popups allow-popups-to-escape-sandbox"` (no scripts, no forms, no same origin, no top navigation) and `referrerpolicy="no-referrer"`. "Show images" rebuilds the document with `img-src data: https: http:` for that message only; until then the remote host is never contacted. Defence in depth: the browser test feeds the frame an unsanitised message with a script and an `onerror`, and checks that nothing runs.

## Routes

One router (`routes/mail.js`), mounted three times over the same backend (`services/mail-home.js`):

- `/api/mail` for the page, behind the browser login and the same-origin rule;
- `/api/tcli/mail` for `tcli mail` (`routes/tcli-mail.js`): the terminal credential (`X-T-Agent-Task`, `-Terminal`, `-Token`), this machine only, no scheduled-script grant scope (403 `TCLI_GRANT_SCOPE`), `agent: true`;
- `/mail` in the main engine's inner app (`trustForwarded`), reached only through the service link's home route, whose allow list (`allowsHomeRequest`) names the routes below and nothing else.

```
GET    /presets                          -> { presets, unsupported }
GET    /status, /accounts                -> { enabled, accounts, where }
PUT    /enabled                  (page)  { enabled }
POST   /accounts                 (page)  { preset, address, password, label?, host?, port?, security? }  the login is tried first -> 201 { account, test }
PATCH  /accounts/:id             (page)  { label?, password?, ... }  a changed login is tried first
DELETE /accounts/:id             (page)
GET    /folders?account=
GET    /messages?account=&folder=&limit=&cursor=&unread=1&q=&from=&to=&subject=&since=&before=   -> { messages, nextCursor, errors }
GET    /messages/:id                     -> the message
GET    /messages/:id/attachments/:name   a download (a name or its number; `Content-Type: application/octet-stream`, `nosniff`, `Content-Disposition: attachment`)
POST   /messages/mark-all        (page)  { account?, folder?, q?, from?, ... } -> { ids, limit, capped, errors }
POST   /messages/mark-many       (page)  { ids, read } -> { ids, errors }
POST   /messages/:id/mark                { read }
POST   /messages/:id/archive
POST   /messages/:id/unarchive   (page)  { folder? }
```

Through the main engine the list goes as `POST /mail/messages/list` and an attachment as `GET .../base64` (a sealed answer of at most 10 MB; a bigger one is refused). `where` says `none`, `main` or `through` (with the main engine's name and whether it is online).

## tcli mail

`scripts/tcli-mail.js` (wired by one `GROUPS.mail` line in `scripts/tcli.js`; the skill index `rules/skills/tcli/SKILL.md` has one line; the detail is `tcli mail help`). Commands: `accounts`, `folders [--account]`, `list [--account A] [--folder F] [--unread] [--limit N] [--cursor C]`, `search <text> [--from] [--to] [--subject] [--since] [--before] [--unread] ...`, `read <id> [--html]`, `attach <id> <name|number> --out <file> [--force]`, `mark <id> read|unread`, `archive <id>`, all with `--json`. An account is named by id, address or label (the only account needs no name). `list` prints one line per message (`id  * date  sender  subject`, `*` for unread) and `More: --cursor C`. Exit codes: 0 ok, 1 usage or refused (a login the server refused, a stale id), 2 not in a T-Agent terminal or Mail turned off, 3 not found, 4 server, network, mail server or main engine offline. `attach` writes through a part file and renames it, never over an existing file without `--force`.

## The inbox page

`scripts/h5-shell/Mail.jsx` (the lazy chunk `screen-mail`, `ui.actions.openMail(target)` / `closeMail()`, state `app` with id `mail` and its `target`, "Built in step 2" in `apps-built-steps-1-5.md`). It is a dialog, not a destination of the navigation: opened from the Mail plugin page ("Open inbox"), by the deep link `?mail=1` (the list) or `?mail=<message id>` (that message), taken out of the address at once like the other links.

- **List head**: a search field (words `from:` `to:` `subject:` `since:` `before:` `is:unread` and free text, `mail-model.mjs` `parseSearch`) with the mailbox choice beside it (a folder select under it for one account); **All** / **Unread (N)** (choosing one reads the list again) and **Mark all as read**, with an **Undo** capsule.
- **Rows** (`theme.mail`; approved prototype pr-ggz4sqkpn3): under the date headings **Today**, **Yesterday**, **Earlier**, two lines of 48px with a pointer and 60px in touch input mode: a fixed gutter with an 8px primary dot for an unread message; sender, clip and time (primary blue when unread); subject, snippet, and with more than one account a small bar in the account's colour and its name (`theme.mail.accounts` maps the names of `lib/mail-presets.js` `COLORS`). Unread: bold primary text. Read: regular secondary text and a dimmer snippet. With a pointer, hovering or keyboard focus shows **mark** and **archive** buttons in place of the time; a phone has neither (and no swipe). "Load more" uses the cursor. A phone pulls down at the top to refresh; every device has a refresh button. An account that failed is named above the list.
- **Reading**: a compact header (subject; sender and time; recipients and the account), the buttons **Mark as read / unread** and **Archive** with the attachments beside them (inline ones are not listed), a slim line about remote images with **Show images**, and the body in the sandboxed iframe: an HTML message on a white sheet, a text one in the page's own colours and font.
- **Read state**: a message that was opened (a deep link too) is marked read after about a second (`READ_AFTER_MS`); opening another or closing sooner cancels it; **Mark as unread** takes it back and it is not marked again. A row read while **Unread** is chosen stays until the filter is chosen again. A computer opens no message by itself: the pane says "N unread. Select a message to read it."
- **Archive** removes the row at once (a computer goes on to the next message) and shows a capsule "Archived" with **Undo** (`unarchive` back to the folder it came from); there is no confirmation: nothing is deleted.
- **Layout** (MD2, the page theme): a phone gets a top layer and a message opens as a sub-page inside it (`#h5-mail-reader`), so Back returns to the list and then closes the layer; a computer gets one panel with the list (400 px) and the reading pane side by side.
- **Empty states**: no mailbox ("Add a mailbox" opens the plugin page), Mail off, a server that does not answer (with "Try again").

## The Mail plugin page

`feature:mail` in `plugin-catalog.mjs` (built in; it has a switch, it is not removable). Its one part is `mail-accounts` (`MailSettings.jsx`, in Settings, shared scope; a mailbox is not a core setting, so it is not locked with them): the switch "Mail" (`PUT /api/mail/enabled`; turning it off closes every connection and keeps the accounts), where the mailboxes are kept, the list of mailboxes with **Edit** (a name, and a new code that is tried first; empty keeps the saved one) and **Remove** (a confirmation: the code cannot be restored), **Open inbox**, and the form "Add a mailbox": provider (with Outlook.com listed, disabled, with its reason under the form), the provider's hint, address, authorization code (a password field), the server fields for "Other", an optional name; Save tries the login and says why it failed.

## Tests

Nothing reaches a real mail server and no real address or code is used. **`test-support/fake-imap.js` is a small IMAP server on 127.0.0.1** that the real `imapflow` talks to (CAPABILITY, ID, LOGIN, LIST with special-use, STATUS, SELECT/EXAMINE, UID SEARCH, UID FETCH with `BODY.PEEK` sections and partials, UID STORE, UID COPY/MOVE with COPYUID; options `requireId`, `hang`, `capabilities`); it records every command, so a test can prove the peek rule. The browser script mocks `/api/mail` instead.

| File | What it covers |
| --- | --- |
| `test/mail-lib.test.js` | presets, account checks, ids, the HTML sanitiser and frame, the body-structure parsing |
| `test/mail-imap.test.js` | the IMAP layer on the fake server: login and a refused login, the ID command, folders, paging, search, read (plain, HTML only, attachments), the peek rule, mark, archive and Undo, Gmail, no archive, stale ids, limits, time limit, connection reuse |
| `test/mail-service.test.js` | accounts on an in-memory database: add with a failed and a passed login, sealed storage, no code in answers or logs, edit, remove, the switch, the merged list and its cursor, a failing account, hand-over |
| `test/mail-routes.test.js` | the page router, the relay with and without the hook token and the grant, page-only routes, an attachment, forwarding through a main engine, an offline or old main, the hand-over |
| `test/tcli-mail.test.js` | the CLI spawned against the relay: help, parsing, output, `--json`, `attach`, exit codes |
| `test/h5-mail-model.test.js` | the page's pure helpers |
| `scripts/test-h5-mail-browser.cjs` | the inbox and the plugin page at 390 and 1440 (and in Chinese) with a mocked API: the sandbox and the blocked images, mark by opening and by hand, the Unread view, mark all and Undo, hover buttons, archive and Undo, search, paging, deep links |

Tests that already list parts or features (`test/plugin-catalog.test.js`, `test/h5-settings-tabs.test.js`, `test/settings-search.test.js`, `test/page-bundles.test.js`, `test/agent-skills.test.js`) include Mail.

## Limits and what is left out

- No deleting, sending, replying, moving to other folders, flags other than `\Seen`, or creating folders.
- No OAuth: Outlook.com and Hotmail are not supported yet (said in the add form).
- No push: the page reads when it opens, on refresh and on a filter change. No polling in the background.
- Messages are not stored on T-Agent: every read goes to the mail server.
- Only the first text part is read for the snippet; a message over 5 MB is read up to that size.
