// The pure part of "Skills on every device" (WantedSkills.jsx): the skills the choice covers, what a switch shows, and the lines of a device's status.
// See "Skills on every device" in docs/design/agent-skills-everywhere.md.

// The skills T-Agent ships, in the order of the installer (services/agent-skills.js SKILLS). `label` is the switch text; the names of commands are
// not translated, "Browser" is.
export const WANTED_SKILLS = [
  { name: 't-attention', label: 't-attention', translate: false },
  { name: 'tcli', label: 'tcli', translate: false },
  { name: 'browser', label: 'Browser', translate: true },
];

// Whether the choice turns the skill on. No choice for a name shows as off.
export const isWanted = (state, name) => Boolean(state && state.skills && state.skills[name] === true);

// The line under a switch while nothing was chosen for that skill (so "off" does not read as "will be removed").
export function wantedNote(state, name) {
  if (!state || !state.loaded) return null;
  return state.skills && typeof state.skills[name] === 'boolean' ? null : 'No choice yet: a copy that is installed stays as it is.';
}

// What a device shows under one skill, from the skill of GET /api/agent-skills (`wanted`: true | false | null; `last`: what the latest apply did):
// [{ key, text, tone }], `text` an English line for t(). Nothing when there is no shared choice for the skill and nothing went wrong.
export function deviceLines(skill) {
  const lines = [];
  if (!skill) return lines;
  if (skill.wanted === true) lines.push({ key: 'on', text: 'Turned on for every device', tone: 'default' });
  else if (skill.wanted === false) lines.push({ key: 'off', text: 'Turned off for every device', tone: 'default' });
  const last = skill.last;
  if (last && last.action === 'failed') lines.push({ key: 'failed', text: 'The last automatic change failed', detail: last.message || last.code || '', tone: 'error' });
  else if (last && last.action === 'refused') lines.push({ key: 'refused', text: 'Not changed: this folder is managed elsewhere', tone: 'default' });
  else if (last && last.action === 'kept') lines.push({ key: 'kept', text: last.conflict === 'modified' ? 'Kept: this copy was changed by hand' : 'Kept: this copy was not written by this T-Agent', tone: 'default' });
  return lines;
}
