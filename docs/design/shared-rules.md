# Shared rules

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** The Claude rules shared by every linked engine: a shared setting edited in Settings → Claude, written into each engine's shared rules file; replaced the rules and skills sync.

One text of Claude rules for every linked engine, edited in Settings → Claude (the Shared tab) and carried by the settings sync like the other shared settings ([settings-sync.md](settings-sync.md)). Each engine writes the text into its own shared rules file, which its `CLAUDE.md` imports. Code: `services/shared-rules.js` (store, apply, carry-over, sync adapter), `routes/shared-rules.js` (`/api/shared-rules`), `scripts/h5-shell/SharedRules.jsx` (the card and the editor). Tests: `test/shared-rules.test.js`, `scripts/test-h5-shared-rules-browser.cjs`.

**Why it replaced the rules and skills sync** (the user's decision, 2026-12-05). The old sync was a per-device part of Settings → Connection: one linked service was the "source" of a shared rules file, chosen skills and chosen Claude settings (status line, model, effort, permission mode ...), and pushed them to "receive only" services. That set Claude up per device beside the Shared tab's "Claude" group (the defaults of a new session: model, effort, approval level), so two places decided the same things. It is removed: the shared rules are now one shared setting; the session defaults stay the one place for the model, effort and approval level; skills are T-Agent's own and installed by "Skills on every device" ([agent-skills-everywhere.md](agent-skills-everywhere.md)). The person's own skills and the other Claude settings are no longer shared by T-Agent.

## The setting

- **Key**: `system_state` `shared_rules_v1` = `{ content }`, scope shared ([server-state-keys.md](server-state-keys.md)). No row = nothing was ever saved: the engine leaves its files alone.
- **Sync**: settings sync group `shared-rules`, a **core** group: once a main engine is marked, the text is changed on the main and sent to every engine ("Main engine" in [settings-sync.md](settings-sync.md)); both routes are in `lib/main-settings-routes.js` and its page mirror `CORE_ROUTES` of `scripts/h5-shell/main-engine.mjs`, the part `shared-rules` is in `CORE_PARTS`, and `server.js` mounts the router in the main engine's second copy of the page routers. The whole text is last-writer-wins.
- **Checks** (on save and on a value from a peer): a string, well-formed (no lone surrogate), no NUL, at most 256 KiB in UTF-8. A peer value that fails is `INVALID_SYNC_VALUE` and nothing is stored.

## Applying it on each engine

When the text is saved here, when a value arrives from the sync (`importFromSync` stores it and schedules the apply with `setImmediate`, never inside the sync's call) and once at server start (`getSharedRules().start()` in `server.js`), the engine writes to the managed Claude home of its sessions (`<claude>`, [agent-homes.md](agent-homes.md)); also on a company computer:

- `<claude>/shared/CLAUDE.shared.md`: one comment line, a blank line, then the text. The comment: `<!-- Shared by T-Agent with every linked device. Edit it in the T-Agent page (Settings > Claude > Shared rules); changes made here are replaced. -->`. Written only when the file differs. A text in the file that differs from the new one (an edit by hand, or the previous shared text) is first kept in `<data>/shared-rules/replaced/<time>-CLAUDE.shared.md` (folder 0700, file 0600, the 20 newest). So a hand edit is put back at the next change or start, never lost. There is no file watcher: a hand edit stays until then.
- `<claude>/CLAUDE.md`: one import line at the top under a managed comment, `@~/.claude/shared/CLAUDE.shared.md` when `<claude>` is `~/.claude`, else `@<absolute path>`. Added only when missing; a missing `CLAUDE.md` is created; nothing else in the file changes. The comment of the old sync above the same line is replaced with the new one.
- Writes are atomic (a temporary file and a rename), keep the file's mode, and go through a symlink (a dotfiles setup keeps its link). A link that points nowhere, or a folder at the name, is refused (`SHARED_RULES_FILE_UNSAFE`).
- A failure is one `[shared-rules] ... [<CODE>]` log line and `last: { at, action: 'failed', code, message }` in memory, shown on the card; it never fails the save, the sync or the start. The text is stored all the same, so the other engines get it.
- Running Claude sessions read rules when they start, so they see a change after a restart.

## Carried over from the old sync

Once, at the start of the first version with this feature (`carryOver`): when the row `rule_sync_v1` of the old sync exists and its role was `source`, and no shared text is stored yet, the text of this engine's shared rules file (without a notice line) is saved as the shared text, with `settingChanged`, so it reaches every engine. Then the `rule_sync_v1` row is deleted on every engine, whatever its role. A former receiver keeps its copy until the shared text arrives and replaces it (the copy is kept under `replaced/` first). Nothing else of the old sync is touched: skills it copied keep their `.t-agent-sync.json` marker and stay (the Agent skills installer still leaves them alone, its chip says "Copied by the former rules and skills sync"), `<claude>/shared/claude-settings.json` and `<claude>/shared/statusline/` of a receiver stay but are no longer added to sessions, and `<data>/rule-sync/` stays. The old routes (`/api/rule-sync`, `/v1/rule-sync/*`, the device-settings entries) and the capabilities `rule-sync:receive`, `rule-sync:edit`, `rule-sync:claude-settings` are gone; an older engine that is still a source finds this one "unsupported" and pushes nothing. `ui.actions.openSettings('rule-sync')` opens the new card.

## Routes (`routes/shared-rules.js`, mounted at `/api/shared-rules`, normal login and the same-origin gate)

- `GET /` → `{ configured, content, content_revision, size, max_bytes, path, claude_md_path, import_line, import_line_present, last }`. Before anything is saved, `content` is this engine's shared rules file without its notice (or ""), so the first save does not lose a text the person already had. `content_revision` is the SHA-256 of `content`.
- `PUT / { content, base_revision }` → the same answer, after the text is stored, `settingChanged('shared-rules')` is called and the text is written here. `base_revision` must be the revision the editor read, else `409 SHARED_RULES_CHANGED` with `current: { content, content_revision }`. A bad body is `400 SHARED_RULES_INVALID` (`field`, `reason`), over 256 KiB `413 SHARED_RULES_TOO_LARGE` (`max_bytes`); the router's own JSON parser takes 2 MB.
- Not in the device-settings allowlist: the text is one for all engines, edited on any page through the main engine.

## The page

- **New sessions, "Rules and skills on every device"** (part `shared-rules`; `#h5-sec-shared-rules`): one row with the shared label, its dim line the state ("N lines", "Empty" or "Not shared yet") and who it is for, and the text button "Edit shared rules"; a failed write on this engine in the error colour and the sync note under it; "Running Claude sessions read the new rules when they start again." in the hint under the surface. The editor says how the rules reach CLAUDE.md and, before the first save, that it starts from this device's shared rules file. An engine without the route (404) shows no row ([settings-rows.md](settings-rows.md)).
- **Editor** (`#h5-shared-rules-editor`): full screen on a phone, a large dialog on a wide screen, a monospace multiline field (no editor library), "Saved for every linked device", Cancel / Close and a contained Save (enabled only with a change). Ctrl+S / Cmd+S saves. Closing with unsaved text asks the settings cards' question ("Discard changes?", `discardQuestion` of `unsaved-cards.mjs`). On a 409 a panel says the rules were changed on another device and offers "Load the latest" (replaces the text) or "Overwrite" (sends again with the new `base_revision`). After a save: "Saved. Every linked device gets it within a few seconds. Running Claude sessions read it after a restart."
- With the core lock of the main engine (the main offline, not linked, too old) the card is locked like the other core parts.
- Chinese: `public/js/i18n-zh-ui.js`.

## Limits

One text for every engine: a company computer's own rules belong in its `CLAUDE.md` outside the import line, which is never touched. No merge of two edits made at the same time (last writer wins; the editor's 409 covers edits made through the page while it was open). A hand edit of the shared file is replaced at the next change or start (a copy is kept). Not checked on a real phone.
