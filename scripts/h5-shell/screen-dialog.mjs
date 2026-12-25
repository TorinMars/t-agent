// The one way a MUI Dialog fills the screen ("Dialogs that fill the screen" in docs/design/page-motion.md): it comes down from the top and goes back up,
// like the layers (TopLayer.jsx). Every Dialog that may be full screen spreads `screenDialog` instead of naming `fullScreen` (test/screen-dialog.test.js).
import { useCallback, useRef, useState } from 'react';
import { TopSlide } from './theme.mjs';

// The props of the Dialog. `full`: whether it fills the screen here (often a phone only). `otherwise`: the slots of the same dialog where it does not.
// TopSlide is MUI's Slide (only transform, MD2's 225ms in and 195ms out); the reduced-motion theme ends it at once.
export function screenDialog(full, otherwise) {
  if (full) return { fullScreen: true, slots: { transition: TopSlide } };
  return { fullScreen: false, ...(otherwise ? { slots: otherwise } : {}) };
}

// For a dialog that its owner draws only while it is open: `leave(then)` closes it first, and `then` (the owner's removal) runs once it has gone up
// (`onExited`, on the Dialog's transition slot). Where the dialog does not fill the screen, `then` runs at once, as before.
export function useLeave(full = true) {
  const [open, setOpen] = useState(true);
  const after = useRef(null);
  const leave = useCallback(then => {
    if (!full) { then(); return; }
    after.current = then;
    setOpen(false);
  }, [full]);
  const onExited = useCallback(() => {
    const then = after.current;
    after.current = null;
    if (then) then();
  }, []);
  return { open, leave, onExited };
}
