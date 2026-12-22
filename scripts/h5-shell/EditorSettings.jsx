import { useEffect, useState } from 'react';
import { t } from './common.jsx';
import { Section, SwitchRow } from './Form.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';

// The settings of the Editor app, on its own page (`app:editor`): kept in the shared page state, so every device and engine sees one choice
// ("State kept on the server" in docs/design/file-editor.md). The same keys are in lib/settings-registry.js.
const read = () => {
  const state = window.TAPageState;
  return { autoSave: Boolean(state) && state.get('h5-editor-autosave') === true, wrap: Boolean(state) && state.get('h5-editor-wrap') === true };
};
export function EditorSettings() {
  const [values, setValues] = useState(read);
  useEffect(() => (window.TAPageState ? window.TAPageState.subscribe(() => setValues(read())) : undefined), []);
  const set = (name, value) => { if (window.TAPageState) window.TAPageState.set(name, value); setValues(read()); };
  return (
    <Section id="editor">
      <SwitchRow
        inputId="h5-editor-autosave" label={t('Save automatically')} secondary={t('One second after the last change, and when the editor loses the focus. Never while a conflict is open.')}
        checked={values.autoSave} onChange={on => set('h5-editor-autosave', on)} aside={<ScopeLabel id="editor" scope="shared" />}
      />
      <SwitchRow inputId="h5-editor-wrap-setting" label={t('Word wrap')} secondary={t('Long lines continue on the next line.')} checked={values.wrap} onChange={on => set('h5-editor-wrap', on)} />
    </Section>
  );
}
