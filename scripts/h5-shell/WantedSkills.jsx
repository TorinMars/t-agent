import { useEffect, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import { api, errorText, t } from './common.jsx';
import { Feedback, Hint, SwitchRow, useFeedback } from './Form.jsx';
import { RowAnchor, RowNotes, SwitchSettingRow } from './SettingRows.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { WANTED_SKILLS, isWanted, wantedNote } from './wanted-skills.mjs';

// "Skills on every device" (`#h5-sec-agent-skills-wanted`), a shared part of the Settings group "Claude": which of T-Agent's own skills (t-attention,
// tcli, browser) are installed on every linked device. One choice, kept on the server (GET and PUT /api/agent-skills/wanted, settings sync group
// agent-skills-wanted); every engine applies it to itself, so the device tabs only show the result (AgentSkillsSettings.jsx). The browser skill has a second
// switch in the Browser extension part (`BrowserSkillSwitch`) that reads and writes the same choice. See "Skills on every device" in
// docs/design/agent-skills-everywhere.md.
const URL = '/api/agent-skills/wanted';

// One small store for both places that show the choice, so a change in one is in the other at once. `supported` is false on an older engine (404).
let snapshot = { loaded: false, supported: true, skills: {}, configured: false };
const listeners = new Set();
const emit = next => { snapshot = next; for (const listener of listeners) listener(); };
const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
const useWanted = () => useSyncExternalStore(subscribe, () => snapshot);
let reading = null;

function refresh() {
  if (reading) return reading;
  reading = (async () => {
    try {
      const data = await api('GET', URL);
      emit({ loaded: true, supported: true, skills: (data && data.skills) || {}, configured: Boolean(data && data.configured) });
    } catch (error) { emit({ ...snapshot, loaded: true, supported: error.status === 404 ? false : snapshot.supported }); }
    finally { reading = null; }
  })();
  return reading;
}

// One shared hook: reads when `opened` changes, saves one name. `save(name, on)` rejects when the choice could not be stored.
function useWantedChoice(opened) {
  const state = useWanted();
  const [synced, track, clearSync] = useSyncAfterSave('agent-skills-wanted');
  useEffect(() => { if (opened) void refresh(); }, [opened]);
  const save = async (name, on) => {
    clearSync();
    const data = await api('PUT', URL, { skills: { [name]: on } });
    emit({ loaded: true, supported: true, skills: (data && data.skills) || {}, configured: Boolean(data && data.configured) });
    void track();
  };
  return { state, synced, save };
}

// The hint under the surface of "Rules and skills on every device".
export function SkillsEverywhereHint() {
  const state = useWanted();
  if (!state.supported) return null;
  return <Hint id="h5-agent-skills-wanted-help">{t('Turned-on skills are installed on every linked device; turned-off ones are removed.')}</Hint>;
}

export function SkillsEverywhereSection({ opened }) {
  const { state, synced, save } = useWantedChoice(opened);
  if (!state.supported) return <span id="h5-agent-skills-wanted" hidden />; // an older engine: no shared choice
  return (
    <RowAnchor sec="agent-skills-wanted">
      <Box id="h5-agent-skills-wanted" role="group" aria-label={t('Skills on every device')} aria-busy={state.loaded ? 'false' : 'true'}>
        {WANTED_SKILLS.map(skill => (
          <SwitchSettingRow
            key={skill.name} className="h5-wanted-skill" data-skill={skill.name} inputId={`h5-wanted-skill-${skill.name}`}
            title={skill.translate ? t(skill.label) : <span translate="no">{skill.label}</span>} inputLabel={skill.label}
            checked={isWanted(state, skill.name)} disabled={!state.loaded} save={on => save(skill.name, on)}
            desc={wantedNote(state, skill.name) ? t(wantedNote(state, skill.name)) : null}
          />
        ))}
      </Box>
      <RowNotes><SyncNote id="h5-agent-skills-wanted-sync" note={synced} /></RowNotes>
    </RowAnchor>
  );
}

// The browser skill's switch in the Browser extension part: the same choice as the "Browser" row above.
export function BrowserSkillSwitch({ opened }) {
  const { state, synced, save } = useWantedChoice(opened);
  const [feedback, say] = useFeedback();
  if (!state.supported) return null;
  return (
    <>
      <SwitchRow
        id="h5-browser-skill-row" inputId="h5-browser-skill" label={t('Browser skill')} checked={isWanted(state, 'browser')} disabled={!state.loaded}
        onChange={on => { say(''); save('browser', on).catch(error => say(`${t('Failed')}: ${errorText(error)}`, true)); }}
        secondary={t('Teaches Claude Code to use tcli browser. Turn it on to install it on every linked device; the same switch as in Skills on every device.')}
        aside={<ScopeLabel id="agent-skills-wanted" scope="shared" />}
      />
      <Feedback id="h5-browser-skill-feedback" feedback={feedback} />
      <SyncNote id="h5-browser-skill-sync" note={synced} />
    </>
  );
}
