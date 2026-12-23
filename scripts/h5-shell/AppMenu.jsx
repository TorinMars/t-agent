import { useEffect, useMemo, useRef } from 'react';
import Divider from '@mui/material/Divider';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { api, errorText, t } from './common.jsx';
import { menuItems } from './all-apps-model.mjs';
import { createAppActions } from './apps-actions.mjs';
import { appsQuery } from './android-apps.mjs';
import { TOUCH } from './theme.mjs';

// An app's menu ("The search and command bar" and "Built in step 5" in docs/design/apps-built-steps-1-5.md): Open, Pin to bar or rail (Unpin when it is pinned), the app's settings
// and Turn off, from `menuItems` of all-apps-model.mjs. The same menu opens from a tile of All apps (AllApps.jsx) and from a result row of the search and command bar
// (CommandBar.jsx): by touch and hold, a right click, the ⋯ button, and Cmd or Ctrl+P on the selected row. `onPick(id)` gets the item's id (open, pin, unpin, settings, off, on).
export function AppMenu({ anchorEl, open, app, wide, onClose, onPick }) {
  const items = app ? menuItems(app, { wide }) : [];
  return (
    <Menu
      id="h5-app-menu" anchorEl={anchorEl} open={open && Boolean(app)} onClose={onClose} data-app={app ? app.id : undefined}
      slotProps={{ list: { 'aria-label': app ? `${t(app.title)}: ${t('Actions')}` : t('Actions'), dense: false } }}
    >
      {items.map((item, index) => [
        item.id === 'off' && index > 0 ? <Divider key={`${item.id}-line`} component="li" /> : null,
        <MenuItem key={item.id} className="h5-app-menu-item" data-item={item.id} onClick={() => onPick(item.id)} sx={{ [TOUCH]: { minHeight: 44 } }}>
          <ListItemText>{t(item.label)}</ListItemText>
        </MenuItem>,
      ])}
    </Menu>
  );
}

const LONG_PRESS_MS = 500;
const LIFT_OPEN_MS = 400; // a long press without a following click (some browsers send none) opens the menu this long after the lift

// Touch and hold and right click on an element, as the terminal width button does it (Header.jsx `WidthButton`): a long press is only marked while the finger is down and the
// menu opens from the click that follows the lift (it lands on the element, before the menu's backdrop exists; opening on the lift let that click close the menu at once). A
// browser that sends no click after a long press opens it LIFT_OPEN_MS after the lift. A right click opens it at once; a touch long press, which also fires `contextmenu` on
// Android, waits for the lift. Returns { props, clicked }: spread `props` on the element, and call `clicked(event)` first in its onClick: it returns true when the click was the end of a
// long press (the menu is opening and the tap must not open the app). `open(element)` opens the menu for the element.
export function usePressMenu(open) {
  const press = useRef({ timer: 0, long: false, touch: false, lift: 0, element: null });
  const latest = useRef(open);
  latest.current = open;
  const stop = () => { clearTimeout(press.current.timer); press.current.timer = 0; };
  useEffect(() => () => { clearTimeout(press.current.timer); clearTimeout(press.current.lift); }, []);
  const props = {
    onPointerDown: event => {
      press.current.touch = event.pointerType !== 'mouse';
      press.current.element = event.currentTarget;
      if (event.button) return;
      stop();
      press.current.long = false;
      press.current.timer = setTimeout(() => { press.current.timer = 0; press.current.long = true; }, LONG_PRESS_MS);
    },
    onPointerUp: () => {
      stop();
      if (!press.current.long) return;
      clearTimeout(press.current.lift);
      press.current.lift = setTimeout(() => { press.current.lift = 0; if (press.current.long) { press.current.long = false; latest.current(press.current.element); } }, LIFT_OPEN_MS);
    },
    onPointerLeave: stop,
    onPointerCancel: () => { stop(); press.current.long = false; },
    onContextMenu: event => {
      event.preventDefault();
      press.current.element = event.currentTarget;
      if (press.current.touch) { stop(); press.current.long = true; } else latest.current(event.currentTarget);
    },
  };
  const clicked = () => {
    if (!press.current.long) return false;
    press.current.long = false;
    clearTimeout(press.current.lift);
    press.current.lift = 0;
    latest.current(press.current.element);
    return true;
  };
  return { props, clicked };
}

// The pin, unpin, turn on and turn off of an app with their capsules (apps-actions.mjs) for this page: `onData(answer)` keeps the latest answer of GET /api/apps. Learn's switch is
// followed at once (`ui.actions.setLearnEnabled`: Learn is one choice in two rows). The layout is read when an action runs.
export function useAppActions(ui, onData) {
  const latest = useRef(onData);
  latest.current = onData;
  return useMemo(() => createAppActions({
    query: appsQuery(), api, notify: ui.notify, translate: t, describe: errorText, wide: () => Boolean(ui.get().wide), onData: answer => { if (ui.actions.setAppsData) ui.actions.setAppsData(answer); latest.current(answer); }, // the bar and the rail follow a pin or an unpin at once (apps-nav.mjs)
    setLearn: on => { if (ui.actions.setLearnEnabled) ui.actions.setLearnEnabled(on); },
  }), [ui]);
}
