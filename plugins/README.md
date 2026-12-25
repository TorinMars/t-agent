# T-Attention plugins

Plugins connect T-Attention (the attention hub: tasks that need you) to other tools. Each plugin is a folder:

- `plugins/listeners/<name>/`: a **listener** watches a tool from outside (hooks, webhooks) and creates or updates tasks through the HTTP API, with `lib/attention-client.js`.
- `plugins/notifiers/<name>/`: a **notifier** runs inside the server and tells the user when a task changes (see "T-Attention" in `docs/design/architecture-features-and-page.md`).
- `plugins/vscode/<name>/`: a **vscode** plugin carries a VS Code extension (declarative, unless it is built in) that can be put into VS Code (see "VS Code extension format" below).

## Listener format

```
plugins/listeners/<name>/
  manifest.json   {"name", "version", "kind": "listener", "description", "entry", "events"}
  <entry>         the program the tool runs (for example hook.js)
```

- `name`: short id, also the `source` of the tasks it writes and the prefix of their `external_ref` (`<name>:<id>`).
- `entry`: the file to run; `events`: the tool events it handles (for documentation and tests).
- A listener talks to `/api/attention` with a token (Settings -> Account and security -> CLI tokens) and reads the same config as the `t-attention` CLI: `TA_ATTENTION_URL` / `TA_ATTENTION_TOKEN`, else `~/.tagent/attention-client.json` (written by `t-attention login`; `TAGENT_HOME` moves the folder).
- Rules: one task per unit of work (a session, a build), addressed by `PUT /api/attention/by-ref/<external_ref>`; send the title only when the task is created; set `attention_reason` when the user is needed; never mark work `done` on its own (use `review`). A listener runs inside someone else's tool: it must be fast (short timeout), print nothing, always succeed, log errors to a file under the data folder, and do nothing without a config.

## claude (Claude Code)

`plugins/listeners/claude/hook.js` is a Claude Code command hook, one task per Claude session (`claude:<session_id>`):

| Claude Code event | Task |
|---|---|
| `UserPromptSubmit` | `working`; the first prompt (80 characters) is the title; clears the reason; `meta` `{cwd, host}` |
| `Notification` (`permission_prompt`, `elicitation_dialog`, `elicitation_url_dialog`, `agent_needs_input`, `worker_permission_prompt`) | `waiting_user`, reason = the message |
| `PreToolUse` (`AskUserQuestion`, `ExitPlanMode`: they stop for the person without a Notification) | `waiting_user`, reason = the question (several joined with ` / `), or "Review the plan"; pending `question` / `permission`. A Notification for the same dialog within 2 minutes changes nothing; their `PostToolUse` brings the task back to `working` |
| `Stop` | `review`, reason = Claude's last message. While sub-agents of the session still run (their logs in `<session>/subagents/`, recent and unfinished): stays `working` with a timeline note, so the Stop after the last sub-agent is the one that notifies |
| `StopFailure` (API error) | `failed`, reason = the error |
| `SessionEnd` | `review` if it was still `working` or `waiting_user` |
| `PostToolUse`, `PostToolUseFailure` | back to `working` after a prompt was answered; only when the last status this hook set was `waiting_user` (a small state file in `~/.tagent/listeners/claude-state/`), so normal tool calls send nothing |

Each event also fills the task's `context` (goal, latest prompt, last reply, what is pending with the tool and command, changed files from `git diff --numstat` with a 1.5 s limit, branch, resume command, the T-Agent task and terminal from `TA_HOOK_URL`) and sends an `activity` for the timeline. On a change to `waiting_user` or `review` it sends an `excerpt`: the last 8 KiB of readable text of the transcript (the server only passes it to the optional AI summary and never stores it). `PermissionRequest` only remembers the tool for the next permission notification and makes no request.

The hooks are in `rules/claude/settings.json` and reach `~/.claude/settings.json` through `lib/listener-install.js` (`t-attention login`, `t-attention pair`, and "Install on this machine" on the Claude listener page of Settings -> Apps and plugins), which adds only the missing listener entries, replaces an older version of them and keeps everything else. They find this install through `~/.tagent/listeners/claude-hook.path` (written by the same steps), else through `$TA_ATTENTION_HOOK` (set in every T-Agent terminal together with `TA_ATTENTION_URL` and a per-terminal `TA_ATTENTION_TOKEN`); without either, and without `node`, they do nothing. The current entry runs `TA_ATTENTION_ENTRY=2 node <hook>`; an older entry left next to it does nothing for an event that has the current one, so an event is never reported twice. Another machine connects with a pairing code from the page: `t-attention pair <code> --url <address>`. Errors go to `~/.tagent/listeners/claude.log`. Set `TA_ATTENTION_LISTENER=0` to turn the listener off for one shell.

## Notifier format

```
plugins/notifiers/<name>/
  manifest.json   {"name", "version", "kind": "notifier", "description", "config"?, "test"?, "customUi"?, "modes"?}
  index.js        { name, label, configFields, notify(), test() } and optional ready(), status(), routes(), close(), direct
```

`direct: true` says the notifier also takes free-form messages of agent sessions (`tcli notify`): `notify({ reason: 'direct', mode: 'message', item: null, message: { title, text, from }, link, config, values, log, origin })`, where `text` is at most 3000 characters with newlines and `origin` (`{ name }` or null) is the linked device it was relayed from. See "Direct messages" under "T-Attention notifiers" in `docs/design/attention-notifiers.md`.

### Settings in the manifest (`config`, `test`, `customUi`)

Simple settings are described in the manifest; the server validates and stores them (per user, encrypted, with an on / off switch) and Settings -> Apps and plugins draws the form on the plugin's page. Example:

```json
"config": [
  { "key": "url", "label": "Webhook URL", "type": "string", "required": true, "placeholder": "https://example.com/hook" },
  { "key": "apiKey", "label": "API key", "type": "secret", "help": "From the provider's dashboard" },
  { "key": "seconds", "label": "Ring time (seconds)", "type": "number", "integer": true, "min": 5, "max": 120, "default": 30 },
  { "key": "loud", "label": "Loud", "type": "boolean", "default": false },
  { "key": "level", "label": "Level", "type": "select", "options": ["low", { "value": "high", "label": "High", "help": "Shown while High is chosen" }], "default": "low" },
  { "key": "host", "label": "Server", "type": "string", "showWhen": { "key": "level", "values": ["high"] } }
],
"test": true,
"customUi": "telegram"
```

- `type`: `string`, `secret`, `number`, `boolean` or `select`. `key`: letters, digits and `_`, starting with a letter. `label` is required; `help`, `placeholder`, `required`, `default` are optional. `options` only for a select; `min`, `max`, `integer` only for a number; a secret cannot have a default. At most 30 fields. An invalid `config` skips the plugin (the overview shows why).
- A select option may have its own `help` (at most 300 characters): the page shows it under the select while that option is chosen, instead of the field's `help` (for example the setup steps of one provider). An `https://` address in any help text is drawn as a link.
- `showWhen` `{ "key": "<a select field>", "values": [<its option values>] }`: the page shows the field only while that select has one of the values, and a `required` field is only required then (the page and the server both check it this way). Hidden values are kept as they are.
- A secret is never sent back to the browser (`{ "set": true }` only) and an empty secret in a save keeps the saved one.
- `test` (default `true`): the page shows a Test button that calls `test(config, { kind: 'message', link, values, owner, log })`; return `{ ok, message? }` or throw. Never put a secret in the message (the server also hides stored secrets in it).
- `customUi`: the name of a section the page draws itself (Telegram's login); the generic form is shown below it.
- `modes`: what the message and call rules may choose for this notifier, a list of `message`, `call`, `off` (`off` is always allowed). Default: all three. A notifier that cannot ring says `["message", "off"]`: the table "When to tell me" offers only those, a save with another mode is refused (400 "<name> cannot make calls"), and a mode saved before counts as `message`.
- `direct: true` in `index.js`: the plugin also takes free-form messages (not about an item): `notify({ reason: 'direct', mode: 'message', item: null, message: { title?, text, from? }, link?, config, values, log, origin? })`. `text` is plain text (newlines allowed, at most 3000 characters), `title` and `from` (who sent it) at most 200; throw on failure.
- `notify` and `test` get `values` (the settings with defaults) and also find them merged into `config`. A plugin switched off gets no `notify` call. Values your plugin wrote to its own store under a schema key are moved into these settings the first time they are read.
- API: `GET/PUT /api/attention/plugins/<name>/config` (`{ enabled, values }`), `POST /api/attention/plugins/<name>/test`; see "Plugin settings from the manifest" in `docs/design/attention-cli-and-listener.md`.

A plugin whose manifest cannot be read or whose `index.js` lacks `notify` / `test` (or has another `name`) is skipped and logged; the plugin overview (`GET /api/attention/plugins`, `t-attention plugins`, Settings -> Apps and plugins) still lists it with `loaded: false` and the error.

### Optional hook `status(config, owner)`

Called with the plugin's stored settings and the user. It returns an object for the plugin's own settings page; two fields are also read by the plugin overview:

- `configured`: `true` when the plugin can deliver (for Telegram: logged in and account 2 chosen), else `false`. Without the field the overview shows `null` (unknown).
- `summary`: one short line, for example `Logged in as Ann (+86*******78) -> account 2 Bob`. Never put a secret in it: no session string, api key, hash, token or password, and mask phone numbers. As a safety net the overview drops a summary that contains a stored setting named like session, hash, token, secret, password or key.

`status` must be fast and must not use the network: the overview calls it on every request.

## email

`plugins/notifiers/email/` sends T-Attention messages by email from the person's own mailbox over SMTP (`nodemailer`, loaded only when an email is sent). Everything is in the manifest form (Settings -> Apps and plugins -> email):

| Setting | Notes |
|---|---|
| Email provider | `gmail` (default), `163` (163 Mail, NetEase) or `custom` (Other SMTP server). The help under it changes with the choice. |
| Sender email address | Required. Sends the emails and logs in to the SMTP server. |
| App password or authorization code | Required secret. Gmail: an app password (2-Step Verification first, then https://myaccount.google.com/apppasswords). 163: the authorization code from Settings -> POP3/SMTP/IMAP after turning on the SMTP service. Never the login password. |
| Send to (optional) | Comma separated, at most 10. Empty: the sender address itself. |
| Sender name | Default `T-Agent`. |
| SMTP server, Encryption, Port | Only for Other SMTP server (`showWhen`). Encryption `ssl` (implicit TLS, default port 465), `starttls` (required STARTTLS, 587) or `none` (only for a server on this computer, 25). |

- Presets: Gmail `smtp.gmail.com:465` and 163 `smtp.163.com:465`, both implicit TLS; they win over the server fields. A sender address on another domain is not refused; the Test result adds a hint (for Gmail it may be a Google Workspace mailbox).
- `modes: ["message", "off"]`: email cannot ring. A call that still arrives returns `{ fallback: 'message', error: 'Email cannot make calls' }`.
- Status emails: subject `[T-Attention] <status> · <title>`, a plain text part and a simple HTML part (every value escaped, inline styles only, no images) with what it needs, the command, the reason, what you asked, the summary or last reply, the changed files, where it runs and the link. Direct messages (`direct: true`): subject `[T-Agent] <title>` (else the first line of the text), the text, `From: <from>` and the link.
- Test sends "T-Agent test email" and answers `Test email sent to s***@gmail.com`. `status()` gives `Gmail · s***@gmail.com → m***@example.com` (masked, no network).
- Connecting, the greeting and an idle socket each time out after 20 s. Errors are short: "The email server refused the login: check the address and the app password / authorization code", "Cannot reach the email server <host>:<port>", and a few more; the password and its base64 forms never reach an error or a log. Proxies are not used.

## widget

`plugins/notifiers/widget/` shows T-Attention messages as a bubble beside the T-Attention desktop window on this Mac (`widgets/macos/`). Nothing goes over the network: each message becomes a notice in the in-memory queue of `services/widget-notices.js`, which the window reads with `GET /api/attention/widget/notices?after=<seq>`; a click on the bubble opens the notice's `target`.

| Setting | Meaning |
| --- | --- |
| Show for | `5`, `8` (default), `15` or `30` seconds, or `0` "Until I close it". |

- Ready only on macOS, in a server that may start the window, with the window switched on (Settings -> Apps and plugins -> Desktop window (macOS) -> This device) and running. Otherwise it is skipped like a notifier that is not set up, and the Test button says why. It exports `whyNotReady()` for that.
- Local to each Mac: never relayed to the Telegram sender of the linked devices.
- `direct: true` (`tcli notify --via widget`), `modes: ["message", "off"]`; a call that still arrives falls back to a message.
- Target of a click: the item's own `link_url` (a page path `/...` against the address the window talks to), else the notification link, else the T-Agent page on this Mac. Only http(s) without credentials. The notice shape is in "Floating window notices" in `docs/design/attention-desktop-window.md`.

## VS Code extension format

```
plugins/vscode/<name>/
  manifest.json   {"name", "version", "kind": "vscode", "description"}
  package.json    the extension manifest (name, publisher, version, engines.vscode, contributes)
  ...             grammars, language configuration, themes, snippets, README.md, CHANGELOG.md, LICENSE.md
```

- The plugin folder is the extension: everything in it is packed into the `.vsix`, except T-Agent's own `manifest.json` (at the root), `.install.json`, `.git`, `node_modules` and `*.vsix`. `package.json` needs `name`, `publisher`, `version` (semver) and `engines.vscode`.
- **Declarative only** for every plugin that is not built into T-Agent (from a marketplace, a Git address or a linked folder): no `main`, no `browser`, no `extensionDependencies`, no `dependencies`. The marketplace refuses such an extension, because installing it into VS Code would run its code there. Only a plugin that is part of the T-Agent repository itself (`plugins/vscode/<name>/`, decided by its folder) may have `main`; today that is `t-agent-vscode` (Go to Definition for Java). `browser` and dependencies are refused for it too. Contributes such as `languages`, `grammars`, `themes`, `snippets` are fine.
- Installing the plugin from the marketplace only copies it (the preview shows what it contains). Putting it into VS Code is a second step: `t-attention plugins install-vscode <name> [--target desktop|web|both]`, or `POST /api/attention/market/plugins/<name>/vscode` (see "Installing into VS Code" in `docs/design/attention-cli-and-listener.md`). It runs the VS Code `code` program with `--install-extension` and the `.vsix` built by `scripts/build-vsix.js` (`node scripts/build-vsix.js <folder> [--out <file or folder>]` builds one by hand).
- Built in: `t-agent-vscode` (`plugins/vscode/t-agent-vscode/`), Protocol Buffers (`.proto`) highlighting for proto2, proto3 and editions.

## Publishing a plugin (marketplace)

Anyone can publish a plugin in a Git repository; users install it from Settings -> Apps and plugins -> Available, which installs it on every linked device (each engine installs it itself; see "Plugins on every device" in docs/design/plugin-market.md), or with `t-attention plugins install <name|git-url>`. The server downloads it, shows what it contains and installs it only after the user confirms, pinned to that commit. Installed plugins live in `<data folder>/plugins/{listeners,notifiers,vscode}/<name>/` (`~/.tagent` by default); see "Plugin marketplace" in `docs/design/attention-cli-and-listener.md`.

**Repository layout**: the plugin folder is the repository root, or a subfolder of it (users give it as `https://host/repo.git#<ref>:<subfolder>`, an index entry as `"path"`). It contains `manifest.json` and the files of the format above (a notifier: `index.js`; a listener: its `entry`). Rules:

- `manifest.json` needs `name` (`^[a-z0-9][a-z0-9-]{0,40}$`, not the name of a built-in plugin: `claude`, `telegram`, `email`, `widget`, `t-agent-vscode`), `version`, `kind` (`listener`, `notifier` or `vscode`) and `description` (at most 500 characters); a notifier's `config` must be valid (see above).
- **No dependencies**: nothing is installed with npm. Use Node built-ins only, or put the dependencies you need inside the folder (a `node_modules` you commit). A `package.json` with dependencies and no `node_modules` shows the warning "needs dependencies; not supported".
- At most 2000 files and 20 MiB. Symlinks must be relative and stay inside the plugin folder. Submodules, Git LFS files and Git hooks are not used.
- Tag your releases. Users pin a commit; `t-attention plugins update` (or the Update button) installs the newer commit of the same ref, and the plugin's settings stay.
- The preview tells the user when the code uses `child_process`, network modules or `fetch`, `vm` or worker threads. A notifier runs inside the T-Agent server; a listener is only copied, and its tool must be set up to run it (say how in your README).

**Index entry**: to appear in the marketplace search, add an entry to an index. The official index is `marketplace.json` at the root of the T-Agent repository (open a pull request); users can add their own indexes (https URLs) under "Sources".

```json
{
  "name": "my-bell",
  "kind": "notifier",
  "description": "Rings a bell on my desk when a task needs me.",
  "version": "1.2.0",
  "repo": "https://github.com/me/t-attention-bell.git",
  "path": "plugin",
  "ref": "v1.2.0",
  "homepage": "https://github.com/me/t-attention-bell",
  "author": "Me",
  "tags": ["bell", "hardware"]
}
```

`repo` is an `https://` or `git@host:path` URL, `path` and `ref` are optional (default: the root and the default branch); `name` and `kind` must match the manifest. Built-in plugins are listed with `"builtIn": true` and no `repo`.

**Developing**: `t-attention plugins link /path/to/folder` (or "Link local folder…" on the page) uses the folder in place; a linked notifier reloads when its files change. `t-attention plugins unlink <name>` ends it.

## Features of the market that have no folder

Some features with a page or a row in Settings are parts of T-Agent itself, with no folder here and no manifest: the Browser extension, T-Attention, English learning and **Mail**. They are listed in `scripts/h5-shell/plugin-catalog.mjs` (`FEATURES`) and their settings are drawn on their own page. Mail reads the person's QQ Mail, 163, Gmail and other IMAP mailboxes (an inbox page and `tcli mail`; read, mark read or unread and archive only); its code is `lib/mail-*.js`, `services/mail*.js`, `routes/mail.js` and `scripts/h5-shell/Mail*.jsx`, and its design is in `docs/design/mail.md`. It needs the npm packages `imapflow` and `mailparser` (pinned in `package.json`; run `npm install` after pulling).
