---
name: browser
description: Explore a website in the user's own browser with T-Agent's tcli browser command, learn how it works (its pages, actions and APIs), and build up a reusable site entry with tcli site. Use it when you need to drive the user's browser, read or act on a page, discover a site's requests, or remember how to do something on a site for next time.
---

# browser

`tcli browser` drives the user's own Chrome through the T-Agent extension, logged in to their accounts: what you do there, you do as the user. `tcli site` keeps the **site library**, one entry per website, shared across the user's devices. The loop: **explore with `tcli browser`, then write down what you learnt with `tcli site`.** Use the user's language.

This skill holds the rules to know before the first command. The detail of every command, option and error is in `tcli browser help <topic>`.

## The command

In this file `tcli` stands for this command. Use it exactly like this in every shell call, with the quotes:

```bash
${TA_TCLI:+node} "${TA_TCLI:-tcli}" browser help
```

- Inside a T-Agent terminal `TA_TCLI` is set. Outside one the call is refused (exit `2`): tell the user.
- Shell variables do not survive between tool calls: write the full command each time. `127`: command not found; say so once.

## Before the first command

1. **Is a browser connected?** Run `browser status`. Exit `4` with "No browser is connected": tell the user to pair Chrome in T-Agent (Settings → Tasks and files → Browser extension), or to open Chrome if it is paired but offline. Never start a browser yourself.
2. **Is there a site entry already?** `site list`, `site show <host>`, `site search "<what you need>"`. If an entry describes the action, follow its steps instead of exploring again.

## Rules you never break

**Tabs.** You may use only tabs T-Agent opened itself (`browser open`, in a Chrome tab group named "T-Agent", in T-Agent's own window behind the user's) and tabs the user handed over. Every other tab answers `TAB_NOT_ALLOWED`; `chrome://` and extension pages answer `TAB_NOT_SCRIPTABLE`. Never get around this: ask the user to hand the page over, or open the same address in a new tab. A tab the user clicks or types in becomes theirs. With several tabs pass `--tab T` (`TAB_AMBIGUOUS`); when stderr says `Using tab 12 · <url>`, check it is the page you meant.

**The user's focus.** Work on background tabs; do not `activate` a tab unless the user asked to see the page. Your tabs close by themselves 2 minutes after your turn ends; use `open --keep` when the user should find the page afterwards, and tell them.

**The side panel (extension 1.1.0).** The user can hand a page to ONE session and ONE site in the T-Agent side panel. They see your steps and can press Stop at any time.
- A page handed to another session answers `TAB_HANDED_TO_OTHER`: open a tab of your own or ask the user.
- A move to another site pauses the page: `SITE_NOT_ALLOWED`. Wait.
- Stop or Take back: `STOPPED_BY_USER`. Do nothing more in that tab until they resume.
- In each case stop, tell the user what you wanted to do, ask what next. **Never retry, loop, or look for another way in** (another tab, a script, a direct request).

**Secrets.** Cookies, tokens, passwords and API keys are shown as `<redacted:N>`; that is on purpose. Use `--raw` (on `net get` and `fetch`) only when the task cannot be done without the real value, and never repeat it to the user or write it into a file, note, code, commit or site entry. Never read the browser's saved passwords or send the user's data to another site; type passwords or payment details only when the user gave them for this exact step.

**Safe practice.** Reading needs no confirmation. **Ask before anything that changes something for the user**: sending, posting, buying, paying, booking, deleting, changing settings, accepting terms or a confirm dialog. Show what you will do; wait for a yes. A login, a CAPTCHA or a two-factor prompt goes to the user: ask them to complete it in Chrome, then open the page again in a new tab (the login is shared). Stay on the sites the task is about. `upload` only files the user named or you made.

## How to work on a page

1. `browser snapshot` (one line per element: `e12 button "Sign in"`), then act on refs: `click e12`, `type e7 'red shoes' --submit`.
2. After a change to the page, `snapshot` again (`--diff` shows what changed). `REF_NOT_FOUND`: the ref is stale, take a new snapshot.
3. When content loads late, `wait` (`--text`, `--selector`, `--idle 1000`) instead of sleeping.
4. Prefer `snapshot --text` or `--selector` over `--html` (large). `shot` when layout matters.
5. To learn a site's API, record the task done once, read the XHR / Fetch requests, then call them with `fetch` from the page (it carries the user's cookies). Read a recording in parts (`record requests`, `record items --kind ...`).

## Write it down: the site entry

When you have learnt how something works, write it with `tcli site`: `site save <host> --file entry.json` (the whole entry), `site edit <host> ...` (a part), `site schema` (every field and limit). The entry is what you verified, not a dump of the recording: `title`, `summary`, `pages`, `actions`, `apis`, `notes`, `sources` (the recording id). One host per entry (`github.com`). **Never store real secrets** in it: no tokens, cookies, session IDs, API keys, passwords or `Authorization` values; describe the auth (`"page cookies"`) and use placeholders such as `<TOKEN>`. The server refuses a value that looks like a token (`SITE_HAS_SECRET`): replace it. Ask before `site rm`. Detail: `help site`.

## Workflows: run again what was recorded

To remember a task or do a recorded one again, make a workflow (`workflow make <recording id> --name N`) and say what it does and what its inputs are. Before its first run use `workflow run <id> --dry-run`. A run is your own commands: the side panel, Stop and questions apply. When it stops, read what it printed: finish by hand only when sure, never look for another way after the user's No, tell the user what changed, offer to fix it (`workflow show <id> --json`, edit, `workflow save`). No secret in a workflow or a `--var`. No scheduled task for one unless asked. See `help workflow`.

## Help topics: `tcli browser help <topic>`

| Topic | Read it when |
|---|---|
| `tabs` | you open, close or switch tabs, or `--tab` gives trouble |
| `actions` | you click, type, press, select, fill, check, drag, upload, wait or meet a dialog; targets, refs |
| `read` | you snapshot, query, `eval`, take a `shot` or read the `console` |
| `network` | you capture requests (`net`), call `fetch`, or look for a site's API |
| `record` | you record a session (`--record`, `--frames`), read or export one |
| `downloads` | a click starts a download |
| `workflow` | you make or run a workflow, or a run stops |
| `panel` | pages handed over, Stop, Take back, a site question |
| `secrets` | you consider `--raw`, or a login or CAPTCHA appears |
| `errors` | a command fails: every code, its exit code and next step (follow the `hint:` line first) |
| `site` | you write or update a site entry |

## Commands at a glance

- `status`, `tabs`, `open`, `close`, `go`, `back`, `forward`, `reload`, `activate`: tabs.
- `snapshot`, `query`, `eval`, `shot`, `console`: read the page.
- `click`, `type`, `press`, `hover`, `scroll`, `select`, `fill`, `check`, `drag`, `upload`, `wait`, `dialog`: act on it.
- `net start|stop|list|get`, `fetch`: requests. `record start|stop|list|show|items|requests|export|rm`: recordings.
- `download wait|list|get`: downloaded files. `workflow list|show|make|save|rm|run|runs|schema`: recorded tasks. `tcli site list|show|save|edit|rm|search|schema`: the library.

A `<target>` is a ref (`e12`), `css:<selector>`, `text:<visible text>` or `x,y`. Every command takes `--tab T`, `--browser B`, `--timeout MS`, `--json`.

Exit codes: `0` done; `1` wrong usage or refused; `2` not in a T-Agent terminal, or the tab or site is not yours; `3` not found; `4` server or browser not reachable (`browser status`). Never read T-Agent's configuration or credentials; never start, stop or restart T-Agent.
