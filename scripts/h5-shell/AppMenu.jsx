import { useEffect, useMemo, useRef } from 'react';
import { usePressMenu } from './use-press-menu.mjs';

export { usePressMenu };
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
export function AppMenu({ anchorEl, open, app, onClose, onPick }) {
  const items = app ? menuItems(app) : [];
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


// The pin, unpin, turn on and turn off of an app with their capsules (apps-actions.mjs) for this page: `onData(answer)` keeps the latest answer of GET /api/apps. Learn's switch is
// followed at once (`ui.actions.setLearnEnabled`: Learn is one choice in two rows). The layout is read when an action runs.
export function useAppActions(ui, onData) {
  const latest = useRef(onData);
  latest.current = onData;
  return useMemo(() => createAppActions({
    query: appsQuery(), api, notify: ui.notify, translate: t, describe: errorText, onData: answer => { if (ui.actions.setAppsData) ui.actions.setAppsData(answer); latest.current(answer); }, // the rail follows a pin or an unpin at once (apps-nav.mjs)
    setLearn: on => { if (ui.actions.setLearnEnabled) ui.actions.setLearnEnabled(on); },
  }), [ui]);
}
