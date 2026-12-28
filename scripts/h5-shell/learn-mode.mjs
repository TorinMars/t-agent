// The switch "English learning mode" for the page: the person's on every device and engine (the shared page state), off by default, and off
// while Learn is not there. "English learning mode" in docs/design/claude-chat-page.md.
import { useEffect, useState } from 'react';
import { onShared, readShared, writeShared } from './shared-store.mjs';
import { LEARN_MODE_KEY, learnAvailable, modeValue } from './chat/learn-mode-model.mjs';

export const learnModeOn = ui => learnAvailable(ui.get()) && modeValue(readShared(LEARN_MODE_KEY));
export const setLearnMode = on => writeShared(LEARN_MODE_KEY, on ? '1' : '0');

// { available, on }: follows a change on this page, in another frame and on another device.
export function useLearnMode(ui) {
  const read = () => ({ available: learnAvailable(ui.get()), on: learnModeOn(ui) });
  const [value, setValue] = useState(read);
  useEffect(() => {
    const update = () => setValue(was => { const now = read(); return now.on === was.on && now.available === was.available ? was : now; });
    update();
    const stops = [onShared(update), ui.subscribe(update)];
    return () => { for (const stop of stops) stop(); };
  }, [ui]); // eslint-disable-line react-hooks/exhaustive-deps -- `read` follows `ui`
  return value;
}
