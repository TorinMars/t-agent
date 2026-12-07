---
name: tcli
description: The tcli command of T-Agent. Use it to manage files in the user's object storage (OSS bucket): upload, download, list, copy, move, delete, share a file by link, put an image or a build on the web; to drive the user's own Chrome through the T-Agent browser extension (read pages, click, type, screenshots, network, their logged-in sessions; load the browser skill first); to read and edit the user's mind maps; and to message the user on Telegram or email.
---

# tcli

`tcli` is the command line of T-Agent, the service that runs this terminal. Its command groups:

- `oss`: files in the object storage bucket that the user set up in T-Agent (Settings → Alibaba Cloud).
- `browser`: the user's Chrome, through the T-Agent browser extension. Load the `browser` skill before you use it. See "Browser" below.
- `mindmap`: the user's mind maps. See "Mind maps" below.
- `notify`: a short message to the user on the notifiers they set up in T-Attention. See "Notify the user" below.
- `attention`: the user's T-Attention task list (the `t-attention` command). Follow the t-attention skill.

The bucket and its access key belong to T-Agent: the server does the work, so you never see or need the secret. Do not look for it. Talk to the user in their language.

## The command

In this file `tcli` stands for this command. Use it exactly like this in every shell call, with the quotes:

```bash
${TA_TCLI:+node} "${TA_TCLI:-tcli}" help
```

- Inside a T-Agent terminal `TA_TCLI` is set to the script of this install and the command works with no setup.
- Elsewhere the part after `:-` is the path written at install (or `tcli` on PATH). Outside a T-Agent terminal the call is refused with exit `2`: tell the user that tcli only works in a T-Agent terminal.
- Shell variables do not survive between tool calls: write the full command each time. Exit `127`: the command was not found; say so once, do not guess paths.

## Keys and commands

A key is the name of an object, relative to the root of the bucket, with `/` between folder names: `agent/2026-11-12/report.pdf`. No leading `/`. A "folder" is only a key prefix that ends with `/`. tcli keys do not add the "Object path prefix" of the upload settings: write the full key.

```bash
${TA_TCLI:+node} "${TA_TCLI:-tcli}" oss ls agent/ --recursive --max 50 --json   # one level; --all goes past the first page
${TA_TCLI:+node} "${TA_TCLI:-tcli}" oss stat agent/2026-11-12/report.pdf          # exit 3: no such object
${TA_TCLI:+node} "${TA_TCLI:-tcli}" oss get agent/2026-11-12/report.pdf -o ./report.pdf   # `-o -` prints the content
${TA_TCLI:+node} "${TA_TCLI:-tcli}" oss put ./chart.png agent/2026-11-12/chart.png        # or --prefix P, --content-type T
${TA_TCLI:+node} "${TA_TCLI:-tcli}" oss cp agent/2026-11-12/chart.png shared/chart.png   # or oss mv <from> <to>
${TA_TCLI:+node} "${TA_TCLI:-tcli}" oss rm agent/2026-11-12/old.png --yes
${TA_TCLI:+node} "${TA_TCLI:-tcli}" oss url agent/2026-11-12/report.pdf --expires 604800   # signed link; 60 to 604800 seconds
```

- `oss ls`: `--all` only when you need every entry; `--json` for scripts.
- `oss get`: always give `-o <file>` or `-o -`; print only small text files. An existing local file is not overwritten unless you add `--force`: use it only for a file you made yourself in this conversation, or when the user said so.
- `oss put` prints the key and a URL: give the user both. Without a key the file name is used. An existing key is replaced.
- `oss cp` and `oss mv` work inside the bucket and replace an existing target; `oss mv` removes the source.
- `oss rm` takes one or more keys. Without `--yes` nothing is deleted, and a deleted object cannot be brought back.

## Which link to give

- The URL that `oss put` prints works at once. With a "Public HTTPS address" in the upload settings it is a plain public address; otherwise it is a signed link (`Expires` and `Signature` in it) that expires.
- Use `oss url` for a link that works for a set time, for a private bucket, or when a link has expired. Say when it expires. Never build links from the bucket name or region.
- Anyone with a link can open the file: ask before you share links to private files outside this conversation.

## Safe practice

"Confirmation" means the user said yes in this conversation to this exact change, after you showed them the keys.

1. **Never delete without confirmation.** List the keys and ask, then run `oss rm` with exactly those keys and `--yes`. Never delete a whole prefix because it "looks like" old files.
2. **Never overwrite without confirmation.** Before `oss put`, `oss cp` or `oss mv` to a key, check it with `oss stat`: exit `3` means it is free. If it exists, ask, or choose a new key.
3. **Never move without confirmation.** A move breaks old links. Copying to a free key is safe.
4. **New uploads go to a new, dated key** unless the user named a key: `agent/<YYYY-MM-DD>/<file name>` (date from `date +%F`), with simple file names: letters, digits, `-`, `_`, `.`.
5. `ls`, `stat`, `get` and `url` change nothing.
6. **Never try to read T-Agent's configuration or credentials**: not its data folder, database, the server's environment variables or the OSS console. If a command fails, report the error; do not work around it with other tools or another access key.
7. Do not upload secrets, keys, `.env` files or private data unless the user asked for that exact file.

## Large files

Transfers go through the T-Agent server and can be slow: tell the user before a file over about 100 MB, one big transfer at a time. For a folder, pack it first (`tar -czf site.tar.gz site/`) or upload the files into one dated prefix. Never print a large or binary file.

## Notify the user

`tcli notify` sends the user a short message on the notifiers they set up in T-Attention (Telegram, email, `widget`: a bubble on their Mac, `android`: a phone notification). T-Agent adds the task and terminal it came from.

```bash
${TA_TCLI:+node} "${TA_TCLI:-tcli}" notify "The release build finished: 412 tests pass."
${TA_TCLI:+node} "${TA_TCLI:-tcli}" notify --title "Decision needed" "Keep the old API or remove it? I stopped until you answer."
${TA_TCLI:+node} "${TA_TCLI:-tcli}" notify --via telegram --file ./summary.md   # also: notify status
```

- When: a long task finished or failed while the user may be away, or you need a decision and cannot go on. Not for every step; at most a few messages per task.
- Keep it short (at most 3000 characters, title at most 200): what happened and what you need. `--link URL` adds a link, `-` reads standard input, `--via` takes `telegram`, `email`, `widget`, `android`.
- Never put secrets or private data in a message.
- Quiet hours, the hourly limit and the switch "Let agent sessions send messages (tcli notify)" are the user's choice. When a message is skipped, do not try again, reword it or use another way to get around them; tell the user in the conversation instead.
- Exit codes: `0` sent on at least one notifier; `1` skipped by the user's rules (quiet hours, the same message within a minute, the hourly limit), nothing set up (`NOTIFY_NOT_CONFIGURED`: tell the user to set up Telegram or email in Settings → Plugin market → T-Attention), or wrong usage; `2` not in a T-Agent terminal, or agent messages are off (`NOTIFY_AGENT_ACCESS_OFF`: do not ask them to turn it on); `4` the server, the network or every notifier failed (retry once at most).

## Mind maps

`tcli mindmap` makes, reads and edits the user's mind maps (the Mind maps page); an open page shows a change within 10 seconds.

```bash
${TA_TCLI:+node} "${TA_TCLI:-tcli}" mindmap show "Q1 plan"      # the tree, with topic ids; also: list
${TA_TCLI:+node} "${TA_TCLI:-tcli}" mindmap create "Reading" --from ./outline.md   # Markdown or outline text; without --from a blank map
${TA_TCLI:+node} "${TA_TCLI:-tcli}" mindmap topic add "Q1 plan" root "New idea" --note "why"   # prints the topic id
${TA_TCLI:+node} "${TA_TCLI:-tcli}" mindmap help                 # topic edit, mv, rm, rename, export ...
```

A map is an id or an exact title, a topic an id, `root` or a unique topic text (several matches: exit `1` with the ids). Ask the user before `rm` or `topic rm`; they need `--yes`.

## Browser

`tcli browser` drives the user's own Chrome, logged in to their accounts: what you do there, you do as the user. **Load the `browser` skill before the first `tcli browser` command**: it holds the rules (tabs, the side panel, secrets, asking first). The detail of every command is in the command:

```bash
${TA_TCLI:+node} "${TA_TCLI:-tcli}" browser help            # the commands and the list of help topics
${TA_TCLI:+node} "${TA_TCLI:-tcli}" browser help actions    # one topic
```

## Exit codes and what to tell the user

| Code | Meaning | What to do |
|---|---|---|
| `0` | Done | Report the key and URL, or the result. |
| `1` | Wrong usage, or the server refused the request (a bad key, a file too large) | Read the message; fix the command once, then tell the user the message. |
| `2` | Not in a T-Agent terminal, or the user turned agent access off | See below. |
| `3` | Not found (an object, a map) | For `stat` before an upload this is the good answer. Otherwise tell the user what was not found. |
| `4` | The server or the network failed | Try once more. Then tell the user that T-Agent or the storage could not be reached. |

- **`OSS_NOT_CONFIGURED`** (409): image and file upload is not set up. Tell the user: "Set it up in T-Agent: Settings → Alibaba Cloud (OSS) or Tencent Cloud (COS)." Do not ask them for keys.
- **`OSS_AGENT_ACCESS_OFF`** (403, exit `2`): the user turned agent access off. Tell the user: "Turn on 'Let agent sessions manage OSS files (tcli)' in Settings → Alibaba Cloud." Do not try another way.
- Exit `2` without that message: not in a T-Agent terminal. Ask the user to run the session in one.

Never start, stop or restart T-Agent yourself.
