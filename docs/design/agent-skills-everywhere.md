# Skills on every device

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** Choosing T-Agent's own skills (t-attention, tcli, browser) once, installed on every linked engine: the shared choice, how each engine applies it, the card on the Shared tab and the status on each device tab.

The person chooses once which of T-Agent's own skills are installed, and every linked engine applies that choice to itself (the user's request, 2026-12-05: one experience on every device, "One experience on every device and engine" in `AGENTS.md`). The skills are the ones T-Agent ships, `SKILLS` in `services/agent-skills.js`: `t-attention`, `tcli` and `browser`. How a copy is written and updated is in "Agent skills" in [attention-cli-and-listener.md](attention-cli-and-listener.md); where it goes is in [agent-homes.md](agent-homes.md); a folder that the former rules and skills sync copied (it carries its marker) is never touched here; the rules every device shares are "Shared rules" ([shared-rules.md](shared-rules.md)).

## The choice

- **Key**: `system_state` `agent_skills_wanted_v1` = `{ skills: { <name>: true | false } }`, scope shared ([server-state-keys.md](server-state-keys.md)). No row = nothing was ever chosen: nothing is installed or removed on its own (the manual Install and the automatic update of installed copies work as before). A name this version does not ship, kept from a newer engine, stays in the value and is ignored.
- **Sync**: settings sync group `agent-skills-wanted` (shared, and a core group: once a main engine is marked the choice is changed on the main and sent to every engine, "Main engine" in [settings-sync.md](settings-sync.md)), one small registry entry. The whole value is last-writer-wins, like the other groups, so two devices that change different skills at the same moment keep only the later save. Validation: a plain object `skills` of at most 32 names (`[a-z0-9-]`, 1 to 40 characters) with boolean values; anything else is `INVALID_SYNC_VALUE` and nothing is stored.
- **Code**: `services/agent-skills-wanted.js` (`createAgentSkillsWanted`: `view`, `save`, `apply`, `scheduleApply`; `exportForSync` / `importFromSync`).

## Applying it on each engine

An engine applies the stored choice to itself when it is saved here (`PUT /api/agent-skills/wanted`), when a value arrives from the sync (`importFromSync` schedules the apply with `setImmediate`, so it never runs inside the sync call) and once at server start (`server.js`, after the automatic update of installed skills, and never in a test run). It also runs on a company computer: skills are not personal data.

- **true**: `ensureSkill` of the installer. A missing copy is installed; an older one is brought up to date by the automatic update's rules (a copy edited by hand, or written by another install, is kept: `kept`); a current copy is left (`unchanged`).
- **false**: `removeSkill`. Only a copy T-Agent wrote and nobody changed is removed: its hash is the recorded one, or its text is exactly this install's rendering. Then `SKILL.md` goes, the folder only when it is empty, and the install record is dropped. A copy edited by hand (`kept`, `conflict: 'modified'`), the person's own skill with that name, a folder copied by the former rules and skills sync, a symlink and a file at that name (`refused`) are never removed. Other skill folders are never looked at.
- **Failures** are one `[agent-skills] <name> could not be applied for every device (<reason>) [<CODE>]: <message>` line and are kept in memory per skill (`last`), never thrown out of the save, the sync or the start. A failed skill does not stop the others.
- **Per skill result** (`last`, memory only, so it is not a state key): `{ at, action, code?, message?, conflict? }`, `action` = `installed | updated | unchanged | removed | absent | kept | refused | failed`.

## Routes (`routes/agent-skills.js`, mounted at `/api/agent-skills`)

- `GET /wanted` -> `{ configured, skills: { <name>: bool }, last: { <name>: {...} }, applied_at }`.
- `PUT /wanted { skills: { <name>: bool } }` -> the same answer, after the choice is stored (the names not in the body keep their value), `settingChanged('agent-skills-wanted')` is called and the choice is applied here. A body that is not a non-empty object of known skill names and booleans is 400 `AGENT_SKILLS_WANTED_INVALID`. Not in the device-settings allowlist: the choice is edited on this device and travels by the sync.
- `GET /` also carries `wanted` (the `GET /wanted` answer) and, per skill, `wanted` (true, false or null) and `last`, so a device tab shows the status of that device through `GET /api/device-settings/<id>/agent-skills`. An older engine answers without them and the page shows nothing extra. The state of an installed copy also has `version`: the T-Agent version that wrote it (`version` in its `agent_skills_v1` record), null for an older record or an edited copy.

## The page

- **Shared tab** ("Claude" group, `agent-skills-wanted` in `settings-tabs.mjs`, shared): the switches of "Skills on every device" (`#h5-sec-agent-skills-wanted`, `WantedSkills.jsx`, in the part "Rules and skills on every device"): a switch row per skill (`t-attention`, `tcli`, "Browser"; `#h5-wanted-skill-<name>`), the helper "Turned-on skills are installed on every linked device; turned-off ones are removed." A skill nobody chose yet shows off with the line "No choice yet: a copy that is installed stays as it is.", so "off" never reads as "will be removed". A switch saves that skill alone (`PUT /wanted { skills: { <name>: bool } }`). An engine without the route (404) shows no switches.
- **This device** ("Agent skills", `AgentSkillsSettings.jsx`): one line per skill and agent is the status of that device: the state (Installed / Not installed / Update available / Changed by hand / Copied by the former rules and skills sync); "Turned on / off for every device", "Installed with T-Agent <version>" and "Updated automatically <time>" in the row's details; and, under the line, from `last`, "The last automatic change failed: <message>" (error colour), "Not changed: this folder is managed elsewhere" or "Kept: this copy was changed by hand". The manual Install / Update button shows where there is something to do and acts on that device only.
- **Browser extension** part: the switch "Browser skill" (`#h5-browser-skill`) reads and writes the same choice as the Browser row (one small store in `WantedSkills.jsx`, so a change in one shows in the other at once).
- Chinese: `public/js/i18n-zh-ui.js` (the texts above) and `public/js/i18n-zh-server.js` (the two messages of the 400).

## Tests

`test/agent-skills-wanted.test.js` (the store and its validation, the sync adapter, the deferred apply, install / update / keep, remove only what T-Agent wrote, failures, the routes), `test/settings-sync.test.js` (the registry and the round trip), `test/h5-wanted-skills.test.js` (the model), `test/agent-skills.test.js`, `scripts/test-h5-agent-skills-browser.cjs` (the card, the device status, Chinese) and `scripts/test-h5-browser-ext-browser.cjs` (the Browser skill switch).
