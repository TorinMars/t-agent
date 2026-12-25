import { cloneElement, forwardRef, useLayoutEffect, useRef } from 'react';
import useForkRef from '@mui/utils/useForkRef';
import getReactElementRef from '@mui/utils/getReactElementRef';
import { panelHold, panelIn, panelOut, panelUnhold } from './motion.mjs';
import { isSwitching, panelOf } from './panels.mjs';

// The transition of a computer's panel (TopLayer.jsx; "The panel" in docs/design/page-navigation.md): MUI's Drawer draws its paper through this instead of its
// Slide. It comes down from the top and goes back up (motion.mjs `panelIn` / `panelOut`, transform only); a panel whose place another one takes stays still
// until that one has arrived. It also animates a drawer that is mounted already open, which is how every lazy screen mounts (MUI skips that). With reduce
// motion all of it is immediate. The Drawer's timing and direction props are not used.
const currentPanel = () => (window.H5UI ? panelOf(window.H5UI.get()) : null);

export const PanelDrop = forwardRef(function PanelDrop({ in: open, children, onEnter, onExited, appear, direction, timeout, easing, container, ownerState, style, ...rest }, ref) {
  const node = useRef(null);
  const shown = useRef(false);
  const panel = useRef(null); // the panel this one belongs to
  const gone = useRef(!open); // closed and out of view: a drawing during the way up must not hide it
  const exited = useRef(onExited);
  exited.current = onExited;
  useLayoutEffect(() => {
    const el = node.current;
    if (!el) return;
    if (open) {
      shown.current = true;
      gone.current = false;
      panel.current = currentPanel();
      el.style.visibility = '';
      if (onEnter) onEnter(el, true);
      // A replaced panel is held by its modal (below); one on its way up is turned round by `panelIn`.
      const root = el.closest('.MuiModal-root');
      const inPlace = panelUnhold(root || el);
      if (root) root.inert = false;
      panelIn(el, { switching: isSwitching(), inPlace });
      return;
    }
    if (!shown.current) return;
    shown.current = false;
    const done = () => { gone.current = true; el.style.visibility = 'hidden'; if (exited.current) exited.current(el); };
    const now = currentPanel();
    const root = el.closest('.MuiModal-root');
    if (now && now !== panel.current) { panelHold(root || el, done); return; }
    // On its way up it takes no press and no key; the session page under it does.
    if (root) root.inert = true;
    const animation = panelOut(el);
    if (animation) animation.onfinish = done;
    else done();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- the rest is read at the change
  const fork = useForkRef(node, getReactElementRef(children), ref);
  return cloneElement(children, { ...rest, ref: fork, style: { ...style, ...children.props.style, ...(!open && gone.current ? { visibility: 'hidden' } : null) } });
});
