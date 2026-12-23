import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { Pill, errorText, t, keep } from './common.jsx';
import { Feedback, Hint, Section, useFeedback } from './Form.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { useDeviceTarget } from './DeviceTarget.jsx';
import { deviceLines } from './wanted-skills.mjs';

// "Agent skills", a part of the Settings group "Claude" (`#h5-sec-agent-skills`), under "Skills on every device": the skills that come with T-Agent (t-attention, tcli;
// services/agent-skills.js) for Claude Code on the machine that runs this Client, from GET /api/agent-skills, read each time the group
// opens. Install / Update writes one skill (POST /api/agent-skills/<name>/install).
// Each card is also the status of this device for "Skills on every device" (WantedSkills.jsx): the chip (installed / not installed / update available ...), the T-Agent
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

function AgentRow({ agent, state }) {
  const chip = skillChip(state);
  return (
    <Box className="h5-skill-agent" data-agent={agent.key} sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
        <Box component="span" translate="no" sx={{ typography: 'body2', fontWeight: 500 }}>{agent.name}</Box>
        <Pill className="h5-skill-chip" data-state={chip.label} label={t(chip.label)} tone={chip.tone} sx={{ whiteSpace: 'normal', height: 'auto', minHeight: 24, py: 0.25, textAlign: 'center' }} />
      </Box>
      {state && state.path ? <Typography variant="caption" color="text.secondary" className="h5-skill-path" translate="no" sx={{ overflowWrap: 'anywhere' }}>{state.path}</Typography> : null}
      {state && state.installed && !state.conflict && state.version ? (
        <Typography variant="caption" color="text.secondary" className="h5-skill-version" sx={{ overflowWrap: 'anywhere' }}>{`${t('Installed with T-Agent')} ${state.version}`}</Typography>
      ) : null}
      {state && state.modified && !state.conflict && !state.current ? (
        <Typography variant="caption" color="text.secondary" className="h5-skill-modified" sx={{ overflowWrap: 'anywhere' }}>{t('This copy was changed by hand, so it is not updated automatically. Update replaces it with the version that comes with T-Agent.')}</Typography>
      ) : null}
      {state && state.auto_updated_at && state.current && !state.conflict && Number.isFinite(Date.parse(state.auto_updated_at)) ? (
        <Typography variant="caption" color="text.secondary" className="h5-skill-auto" sx={{ overflowWrap: 'anywhere' }}>{`${t('Updated automatically')} ${new Date(state.auto_updated_at).toLocaleString()}`}</Typography>
      ) : null}
    </Box>
  );
}

function SkillCard({ skill, busy, onInstall }) {
  const button = skillButton(skill);
  return (
    <Box
      component="article" className="h5-agent-skill" data-skill={skill.name} aria-labelledby={`h5-agent-skill-${skill.name}-name`}
      sx={{ display: 'flex', flexDirection: 'column', gap: 1.25, p: 1.5, borderRadius: 1, border: 1, borderColor: 'divider', minWidth: 0 }}
    >
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
        <Typography id={`h5-agent-skill-${skill.name}-name`} component="h4" variant="body1" translate="no" sx={{ fontWeight: 500, fontFamily: 'monospace' }}>{skill.name}</Typography>
        <Typography variant="body2" color="text.secondary" className="h5-agent-skill-description" sx={{ overflowWrap: 'anywhere' }}>{t(skill.description || '')}</Typography>
      </Box>
      {AGENTS.map(agent => <AgentRow key={agent.key} agent={agent} state={skill[agent.key]} />)}
      {deviceLines(skill).map(line => (
        <Typography key={line.key} variant="body2" color={line.tone === 'error' ? 'error' : 'text.secondary'} className={`h5-skill-wanted h5-skill-wanted-${line.key}`} data-state={line.key} sx={{ overflowWrap: 'anywhere' }}>
          {line.detail ? `${t(line.text)}: ${t(line.detail)}` : t(line.text)}
        </Typography>
      ))}
      {skill.error ? <Typography variant="body2" color="error" className="h5-agent-skill-error" sx={{ overflowWrap: 'anywhere' }}>{t(skill.error)}</Typography> : null}
      {/* A card's button is outlined, like the buttons of a device row (Actions in Form.jsx): the part has two cards, so neither is the part's main action. */}
      <Box>
        <Button id={`h5-agent-skill-install-${skill.name}`} className="h5-agent-skill-install" disabled={busy || button.disabled} onClick={onInstall}>
          {t(button.label)}
        </Button>
      </Box>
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
    <Section id="agent-skills" title="Agent skills" aside={<ScopeLabel />}>
      <Hint>{remote ? t(`Skills teach Claude Code to use T-Agent’s commands. They are installed on ${keep(name)}.`) : t('Skills teach Claude Code to use T-Agent’s commands. They are installed on the machine that runs this Client.')}</Hint>
      <Hint id="h5-agent-skills-status-help">{t('The state of each skill on this device. Install and Update here act on this device only.')}</Hint>
      <Box id="h5-agent-skills" aria-busy={data ? 'false' : 'true'} sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {data ? list.map(skill => <SkillCard key={skill.name} skill={skill} busy={busy} onInstall={() => void run(skill.name)} />) : <Hint id="h5-agent-skills-loading">{t('Loading…')}</Hint>}
      </Box>
      {synced ? <Hint id="h5-skill-sync-note">{t('A skill folder that the former rules and skills sync copied is never overwritten here. Delete the folder to install T-Agent’s own copy.')}</Hint> : null}
      <Feedback id="h5-agent-skills-feedback" feedback={feedback} />
    </Section>
  );
}
