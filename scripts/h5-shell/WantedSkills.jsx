import { useEffect, useSyncExternalStore } from 'react';
import { api, errorText, t } from './common.jsx';
import { Feedback, Hint, Section, SwitchRow, useFeedback } from './Form.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { WANTED_SKILLS, isWanted, wantedNote } from './wanted-skills.mjs';

// "Skills on every device" (`#h5-sec-agent-skills-wanted`), a shared part of the Settings group "Tasks and files": which of T-Agent's own skills (t-attention,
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

// One shared hook: reads when `opened` changes, saves one name. `save(name, on)` resolves true when the choice was stored.
function useWantedChoice(opened) {
  const state = useWanted();
  const [feedback, say] = useFeedback();
  const [synced, track, clearSync] = useSyncAfterSave('agent-skills-wanted');
  useEffect(() => { if (opened) void refresh(); }, [opened]);
  const save = async (name, on) => {
    say('');
    clearSync();
    try {
      const data = await api('PUT', URL, { skills: { [name]: on } });
      emit({ loaded: true, supported: true, skills: (data && data.skills) || {}, configured: Boolean(data && data.configured) });
      void track();
      return true;
    } catch (error) { say(`${t('Failed')}: ${errorText(error)}`, true); return false; }
  };
  return { state, feedback, synced, save };
}

export function SkillsEverywhereSection({ opened }) {
  const { state, feedback, synced, save } = useWantedChoice(opened);
  if (!state.supported) return <span id="h5-agent-skills-wanted" hidden />; // an older engine: no shared choice
  return (
    <Section id="agent-skills-wanted" title="Skills on every device" aside={<ScopeLabel id="agent-skills-wanted" scope="shared" />}>
      <div id="h5-agent-skills-wanted" aria-busy={state.loaded ? 'false' : 'true'}>
        {WANTED_SKILLS.map(skill => (
          <SwitchRow
            key={skill.name} className="h5-wanted-skill" data-skill={skill.name} inputId={`h5-wanted-skill-${skill.name}`}
            label={skill.translate ? t(skill.label) : <span translate="no">{skill.label}</span>} inputLabel={skill.label}
            checked={isWanted(state, skill.name)} disabled={!state.loaded} onChange={on => void save(skill.name, on)}
            secondary={wantedNote(state, skill.name) ? t(wantedNote(state, skill.name)) : null}
          />
        ))}
      </div>
      <Hint id="h5-agent-skills-wanted-help">{t('Turned-on skills are installed on every linked device; turned-off ones are removed.')}</Hint>
      <Feedback id="h5-agent-skills-wanted-feedback" feedback={feedback} />
      <SyncNote id="h5-agent-skills-wanted-sync" note={synced} />
    </Section>
  );
}

// The browser skill's switch in the Browser extension part: the same choice as the "Browser" row above.
export function BrowserSkillSwitch({ opened }) {
  const { state, feedback, synced, save } = useWantedChoice(opened);
  if (!state.supported) return null;
  return (
    <>
      <SwitchRow
        id="h5-browser-skill-row" inputId="h5-browser-skill" label={t('Browser skill')} checked={isWanted(state, 'browser')} disabled={!state.loaded}
        onChange={on => void save('browser', on)}
        secondary={t('Teaches Claude Code to use tcli browser. Turn it on to install it on every linked device; the same switch as in Skills on every device.')}
        aside={<ScopeLabel id="agent-skills-wanted" scope="shared" />}
      />
      <Feedback id="h5-browser-skill-feedback" feedback={feedback} />
      <SyncNote id="h5-browser-skill-sync" note={synced} />
    </>
  );
}
