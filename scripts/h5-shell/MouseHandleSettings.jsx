import { useEffect, useState } from 'react';
import { t } from './common.jsx';
import { SettingsPart, SwitchSettingRow } from './SettingRows.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { OPTIONS_EVENT, fadeIdle, fanOn, handleShown, programOn, setFadeIdle, setFanOn, setHandleShown, setProgramOn } from './handle-options.mjs';

// Settings → Touch, sound and vibration, "Mouse handle" ("Handle options" in docs/design/page-terminal-mouse-ball.md): the four choices of this device about the
// terminal's mouse handle, kept in this browser (handle-options.mjs), each taking effect at once. Drawn by SoundGroup (SettingsGroups.jsx).
const ROWS = [
  ['h5-mouse-ball-program', 'Mouse ball sends the mouse to programs', 'Off: the page selects. On: a program with mouse reporting, such as Claude Code in full screen, selects by itself.', programOn, setProgramOn],
  ['h5-mouse-handle-shown', 'Show the mouse handle', 'Off: the handle is hidden. Turn it on to bring it back.', handleShown, setHandleShown],
  ['h5-handle-fan-switch', 'Long press shows all actions', 'Off: a long press on the handle picks it up to move it.', fanOn, setFanOn],
  ['h5-handle-fade-switch', 'Fade when idle', 'Off: the handle stays fully visible. On: it fades after 3 seconds untouched.', fadeIdle, setFadeIdle],
];
const read = () => ROWS.map(row => row[3]());

export function MouseHandleSection() {
  const [values, setValues] = useState(read);
  // The fan's "Hide the handle" and its Undo change an option while this is open.
  useEffect(() => {
    const again = () => setValues(read());
    window.addEventListener(OPTIONS_EVENT, again);
    return () => window.removeEventListener(OPTIONS_EVENT, again);
  }, []);
  return (
    <SettingsPart sec="mouse-handle" title="Mouse handle" aside={<ScopeLabel scope="device" follow={false} />}>
      {ROWS.map(([id, label, hint, , write], index) => (
        <SwitchSettingRow key={id} id={id} inputId={`${id}-input`} title={t(label)} desc={t(hint)} checked={values[index]} save={on => { write(on); setValues(read()); }} />
      ))}
    </SettingsPart>
  );
}
