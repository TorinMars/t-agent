import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { errorText, t, keep } from './common.jsx';
import { Feedback, Hint, useFeedback } from './Form.jsx';
import { ListRow, RowState, SettingRow, SettingsPart } from './SettingRows.jsx';
import { dense } from './theme.mjs';
import { ScopeLabel } from './ScopeLabel.jsx';
import { useDeviceTarget } from './DeviceTarget.jsx';
import { deviceLines } from './wanted-skills.mjs';

// "Agent skills", a part of the Settings group "Claude" (`#h5-sec-agent-skills`), under "Skills on every device": the skills that come with T-Agent (t-attention, tcli;
// services/agent-skills.js) for Claude Code on the machine that runs this Client, from GET /api/agent-skills, read each time the group
// opens. Install / Update writes one skill (POST /api/agent-skills/<name>/install).
// Each row is also the status of this device for "Skills on every device" (WantedSkills.jsx): the chip (installed / not installed / update available ...), the T-Agent
// version that wrote the copy, whether the shared choice turns the skill on or off, and why the last automatic change did not work. The Install /
// Update button stays: it installs this one device by hand, whatever the choice says.
// Skill names, agent names and paths are not translated; a skill's description is the server's English text, translated by the dictionary.
// See "Agent skills" in docs/design/attention-cli-and-listener.md.
const BASE = '/api/agent-skills';
const AGENTS = [{ key: 'claude', name: 'Claude Code' }];

// One agent's state as a chip: { label, tone }.
export function skillChip(state) {
  if (!state) return { label: 'Unknown', tone: 'default' };
  // A folder with the marker of the removed rules and skills sync (services/agent-skills.js SYNC_MARKER): left alone, like the person's own.
  if (state.conflict === 'rule-sync') return { label: 'Copied by the former rules and skills sync', tone: 'warning' };
  if (state.conflict) return { label: 'Not a plain folder', tone: 'warning' };
  if (!state.installed) return { label: 'Not installed', tone: 'default' };
  if (state.modified && !state.current) return { label: 'Changed by hand', tone: 'warning' };
  if (!state.current) return { label: 'Update available', tone: 'warning' };
  return { label: 'Installed', tone: 'success' };
}

const ACTIONS = { installed: 'Installed', updated: 'Updated', unchanged: 'Already up to date', refused: 'Not changed: this folder is managed elsewhere' };

// The lines that say what an install did, per agent.
export function installLines(result) {
  return AGENTS.map(({ key, name }) => {
    const item = result && result.results && result.results[key];
    return item ? `${name}: ${t(ACTIONS[item.action] || item.action)}` : null;
  }).filter(Boolean);
}

// What the button of one skill says and whether it can be pressed: { label, disabled }.
export function skillButton(skill) {
  const states = skill ? AGENTS.map(agent => skill[agent.key]).filter(Boolean) : [];
  const writable = states.filter(state => !state.conflict);
  if (!skill || skill.error || !writable.length) return { label: 'Install', disabled: true };
  if (writable.every(state => state.installed && state.current)) return { label: 'Up to date', disabled: true };
  return { label: states.some(state => state.installed) ? 'Update' : 'Install', disabled: false };
}

const TONES = { success: 'success', warning: 'warning' };

// One skill and one agent, one line: the name, the agent and the path, the state, Install / Update when there is something to do. What is quiet (the
// description, the shared choice, the version, the last automatic update, the whole path) is in the row's details; what needs a look is under the line.
function SkillRow({ skill, agent, first, busy, onInstall }) {
  const state = skill[agent.key];
  const chip = skillChip(state);
  const button = skillButton(skill);
  const where = (state && state.path) || '';
  const problems = [];
  let shared = '';
  if (state && state.modified && !state.conflict && !state.current) problems.push({ key: 'modified', className: 'h5-skill-modified', text: t('This copy was changed by hand, so it is not updated automatically. Update replaces it with the version that comes with T-Agent.') });
  for (const line of first ? deviceLines(skill) : []) {
    const text = line.detail ? `${t(line.text)}: ${t(line.detail)}` : t(line.text);
    if (line.key === 'on' || line.key === 'off') shared = text;
    else problems.push({ key: line.key, className: `h5-skill-wanted h5-skill-wanted-${line.key}`, text, error: line.tone === 'error' });
  }
  const updated = state && state.auto_updated_at && state.current && !state.conflict && Number.isFinite(Date.parse(state.auto_updated_at));
  const details = [
    { key: 'description', text: skill.description ? t(skill.description) : '' },
    { key: 'shared', text: shared },
    { key: 'version', text: state && state.installed && !state.conflict && state.version ? `${t('Installed with T-Agent')} ${state.version}` : '' },
    { key: 'updated', text: updated ? `${t('Updated automatically')} ${new Date(state.auto_updated_at).toLocaleString()}` : '' },
    { key: 'path', text: where },
  ].filter(line => line.text);
  if (first && skill.error) problems.push({ key: 'error', className: 'h5-agent-skill-error', text: t(skill.error), error: true });
  return (
    <Box className="h5-skill-agent" data-agent={agent.key}>
      <ListRow
        title={skill.name} moreId={`h5-skill-more-${skill.name}-${agent.key}`}
        more={details.length ? details.map(line => <p key={line.key} className={`h5-skill-detail-${line.key}`}>{line.text}</p>) : null}
        detail={where ? `${agent.name} · ${where}` : agent.name} detailTitle={where || agent.name} detailClassName="h5-skill-path"
        state={<RowState tone={TONES[chip.tone]} className="h5-skill-chip" data-state={chip.label}>{t(chip.label)}</RowState>}
        action={first && !button.disabled ? (
          <Button id={`h5-agent-skill-install-${skill.name}`} className="h5-agent-skill-install" disabled={busy} onClick={onInstall} sx={{ whiteSpace: 'nowrap', ...dense({ minHeight: 28, paddingTop: 0, paddingBottom: 0 }) }}>{t(button.label)}</Button>
        ) : null}
      >
        {problems.length ? problems.map(line => (
          <Typography key={line.key} variant="caption" component="p" color={line.error ? 'error' : 'text.secondary'} className={line.className} data-state={line.key} sx={{ m: 0, overflowWrap: 'anywhere' }}>{line.text}</Typography>
        )) : null}
      </ListRow>
    </Box>
  );
}

// The skills of the device chosen in "Settings for" (DeviceTarget.jsx): this one, or a linked one through the link.
export function AgentSkillsSection(props) {
  const device = useDeviceTarget();
  return <AgentSkillsPart key={device.key} {...props} call={device.api} remote={device.remote} name={device.name} />;
}
function AgentSkillsPart({ opened, call, remote, name }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
  const load = async () => {
    try { setData(await call('GET', BASE)); } catch (error) { say(`${t('Failed')}: ${errorText(error)}`, true); }
  };
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read each time the group is opened
  const list = data && Array.isArray(data.skills) ? data.skills : [];
  const synced = list.some(skill => AGENTS.some(agent => skill[agent.key] && skill[agent.key].conflict === 'rule-sync'));
  const run = async skillName => {
    setBusy(true);
    try {
      const result = await call('POST', `${BASE}/${encodeURIComponent(skillName)}/install`);
      const lines = installLines(result).map(line => `${skillName} · ${line}`);
      const next = result.status || null;
      if (next) setData(next); else await load();
      say(lines.join('\n'), !result.ok);
    } catch (error) { say(`${t('Failed')}: ${errorText(error)}`, true); }
    finally { setBusy(false); }
  };
  return (
    <SettingsPart
      sec="agent-skills" title="Agent skills" aside={<ScopeLabel />}
      hint={(
        <>
          <Hint id="h5-agent-skills-status-help">
            {remote ? t(`Skills teach Claude Code to use T-Agent’s commands. They are installed on ${keep(name)}.`) : t('Skills teach Claude Code to use T-Agent’s commands. They are installed on the machine that runs this Client.')}
            {' '}{t('The state of each skill on this device. Install and Update here act on this device only.')}
          </Hint>
          {synced ? <Hint id="h5-skill-sync-note">{t('A skill folder that the former rules and skills sync copied is never overwritten here. Delete the folder to install T-Agent’s own copy.')}</Hint> : null}
          <Feedback id="h5-agent-skills-feedback" feedback={feedback} />
        </>
      )}
    >
      <Box id="h5-agent-skills" aria-busy={data ? 'false' : 'true'}>
        {data ? list.map(skill => (
          <Box component="article" key={skill.name} className="h5-agent-skill" data-skill={skill.name}>
            {AGENTS.map((agent, index) => <SkillRow key={agent.key} skill={skill} agent={agent} first={index === 0} busy={busy} onInstall={() => void run(skill.name)} />)}
          </Box>
        )) : <SettingRow id="h5-agent-skills-loading" title={t('Loading…')} />}
      </Box>
    </SettingsPart>
  );
}
