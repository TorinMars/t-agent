'use strict';
// "Skills on every device" ("Skills on every device" in docs/design/agent-skills-everywhere.md): the person chooses once which of T-Agent's own skills
// (t-attention, tcli, browser: services/agent-skills.js) are installed, and every linked engine applies the choice to itself.
//   Stored   in the system_state key agent_skills_wanted_v1 as { skills: { <name>: true | false } } (shared; settings sync group agent-skills-wanted,
//            carried whole, the newest save wins). No row = nothing was ever chosen: nothing is installed or removed automatically (the manual Install
//            of "Agent skills" and the automatic update of installed copies work as they always did). A name this version does not ship (a newer engine's
//            skill) is kept in the value and ignored here, so the sync does not lose it.
//   Applied  by this engine to itself when the value is saved here, when a value comes in from the sync, and once at server start:
//              true   a missing copy is installed, an older one is brought up to date (the rules of the automatic update: a copy edited by hand or written
//                     by another install is kept)
//              false  a copy that T-Agent wrote and nobody changed is removed; the person's own skills, edited copies, the folders of the rules and skills
//                     sync, symlinks and files at that name are never touched
//            It also runs on a company computer: skills are not personal data. A failure is one `[agent-skills]` log line with its code, is kept in memory
//            per skill (`last`, shown on the device's Agent skills part), and is never thrown out of the save, the sync or the start.
const { readState, writeState, isPlainObject, settingChanged } = require('./settings-sync-store');

const KEY = 'agent_skills_wanted_v1';
const GROUP = 'agent-skills-wanted';
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_NAMES = 32;

const invalid = message => Object.assign(new Error(message), { statusCode: 400, code: 'AGENT_SKILLS_WANTED_INVALID' });

// The choice as it travels: { skills: { <name>: boolean } } with 1 to 32 well-formed names, or an error.
function validValue(value) {
  if (!isPlainObject(value) || !isPlainObject(value.skills)) return null;
  const entries = Object.entries(value.skills);
  if (entries.length > MAX_NAMES) return null;
  const skills = {};
  for (const [name, on] of entries.sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!NAME.test(name) || typeof on !== 'boolean') return null;
    skills[name] = on;
  }
  return { skills };
}

// The stored value, or null (no row, or one that cannot be read).
function readChoice(db) {
  const stored = readState(db, KEY);
  return validValue(stored);
}

// The settings sync group agent-skills-wanted (services/settings-sync.js): the value, or null while nothing was chosen. A value received from the sync is
// applied to this machine right after it is stored (never inside the sync's own call).
function exportForSync({ db }) {
  return readChoice(db);
}
function importFromSync({ db }, owner, value) {
  if (value !== null && validValue(value) === null) throw Object.assign(new Error('INVALID_SYNC_VALUE'), { statusCode: 400 });
  writeState(db, KEY, value && validValue(value));
  if (shared) shared.scheduleApply('sync');
}

// options: db, getSkills() -> the installer of services/agent-skills.js, names (the skills this version ships), log { info, warn }, schedule(fn) (default:
// setImmediate), now() -> ms.
function createAgentSkillsWanted({ db, getSkills = () => require('./agent-skills').getAgentSkills(), names = require('./agent-skills').SKILL_NAMES, log = console, schedule = setImmediate, now = Date.now } = {}) {
  const last = {}; // { <name>: { at, action, code?, message? } }: what the latest apply did per skill, in memory only
  let appliedAt = null;

  function view() {
    const stored = readChoice(db);
    const skills = {};
    for (const name of names) if (stored && typeof stored.skills[name] === 'boolean') skills[name] = stored.skills[name];
    return { configured: Boolean(stored), skills, last: { ...last }, applied_at: appliedAt };
  }

  // Saves the choice of the names in `input` (a map of name to boolean; the other names keep their value) and applies it. Throws a 400 for a bad input.
  function save(input) {
    if (!isPlainObject(input)) throw invalid('skills must be an object of skill names and true or false.');
    const entries = Object.entries(input);
    if (!entries.length) throw invalid('Choose at least one skill.');
    for (const [name, on] of entries) {
      if (!names.includes(name)) throw invalid(`No such agent skill: ${name}`);
      if (typeof on !== 'boolean') throw invalid(`${name} must be true or false.`);
    }
    const stored = readChoice(db);
    const merged = validValue({ skills: { ...(stored ? stored.skills : {}), ...input } });
    writeState(db, KEY, merged);
    settingChanged(GROUP);
    apply('save');
    return view();
  }

  function record(name, result) { last[name] = { at: new Date(now()).toISOString(), ...result }; }

  // Applies the stored choice to this machine, one skill at a time (all synchronous, so two runs never overlap); every outcome is kept in `last`. Returns { skipped } or { results }.
  function apply(reason = 'manual') {
    const stored = readChoice(db);
    if (!stored) return { skipped: 'no-choice' };
    const results = {};
    let installer;
    try { installer = getSkills(); } catch (error) { log.warn(`[agent-skills] the skills of every device could not be applied (${reason}): ${error && error.message}`); return { skipped: 'no-installer' }; }
    for (const name of names) {
      const on = stored.skills[name];
      if (typeof on !== 'boolean') continue;
      try {
        const answer = on ? installer.ensureSkill(name) : installer.removeSkill(name);
        const action = Object.values(answer.results)[0].action;
        const bad = Object.values(answer.results).find(item => item.action === 'refused' || item.action === 'kept');
        results[name] = { action, ok: answer.ok, ...(bad ? { conflict: bad.conflict || (bad.modified ? 'modified' : 'not-ours') } : {}) };
        record(name, { action, ...(bad ? { code: bad.action === 'refused' ? 'AGENT_SKILL_REFUSED' : 'AGENT_SKILL_KEPT', conflict: results[name].conflict } : {}) });
        if (action === 'installed' || action === 'updated' || action === 'removed') log.info(`[agent-skills] ${action} ${name} (${reason}: every device)`);
      } catch (error) {
        const code = (error && error.code) || 'AGENT_SKILL_FAILED';
        results[name] = { action: 'failed', ok: false, code };
        record(name, { action: 'failed', code: String(code), message: (error && error.message) || 'The skill could not be applied' });
        log.warn(`[agent-skills] ${name} could not be applied for every device (${reason}) [${code}]: ${error && error.message}`);
      }
    }
    appliedAt = new Date(now()).toISOString();
    return { results };
  }

  // After a change the sync stored, or at the start: later, outside the caller, never thrown.
  function scheduleApply(reason) {
    schedule(() => { try { apply(reason); } catch (error) { log.warn(`[agent-skills] applying the skills of every device failed: ${error && error.message}`); } });
  }

  return { view, save, apply, scheduleApply };
}

let shared = null;
function getAgentSkillsWanted() {
  if (!shared) shared = createAgentSkillsWanted({ db: require('../db') });
  return shared;
}
const setAgentSkillsWanted = service => { shared = service; };

module.exports = { createAgentSkillsWanted, getAgentSkillsWanted, setAgentSkillsWanted, exportForSync, importFromSync, validValue, KEY, GROUP };
