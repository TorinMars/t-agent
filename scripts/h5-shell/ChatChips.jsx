// The model, the permission mode and the context use of a Claude chat, as small text chips in the session header ("The header" in
// docs/design/claude-chat-page.md); a chip opens a menu. On a phone one chip holds both menus.
// A lazy part (lazy-screens.jsx `ChatChipsScreen`). shell-core.mjs is imported only to keep the first screen's modules in one shared chunk.
import './shell-core.mjs';
import { useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Divider from '@mui/material/Divider';
import ListSubheader from '@mui/material/ListSubheader';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { t, tfill } from './common.jsx';
import { TOUCH } from './theme.mjs';
import { contextPercent, modeLabel, modelLabel, modesOf } from './chat/chat-format.mjs';

const CHIP = theme => ({
  flex: '0 0 auto', height: 24, px: 0.75, gap: 0.5, borderRadius: 1, typography: 'caption', color: 'text.secondary', whiteSpace: 'nowrap', border: 1, borderColor: 'divider',
  [TOUCH]: { height: 44, minWidth: 44, justifyContent: 'center' }, '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } },
  '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 },
});
const ITEM = { minHeight: 32, typography: 'body2', [TOUCH]: { minHeight: 48 } };
const HEAD = { lineHeight: '28px', bgcolor: 'transparent' };

export function ChatChips({ ui, chat, phone }) {
  const [menu, setMenu] = useState(null); // { anchor, part: 'model' | 'mode' | 'all' }
  const info = chat.info;
  if (!info) return null;
  const model = modelLabel(info);
  const mode = info.permission_mode || 'default';
  const percent = contextPercent(info);
  const bypass = mode === 'bypassPermissions';
  const models = Array.isArray(info.models) ? info.models : [];
  const open = part => event => setMenu({ anchor: event.currentTarget, part });
  const choose = change => { setMenu(null); ui.actions.chatSettings(change); };
  const chip = (id, part, label, extra = {}) => (
    <ButtonBase id={id} className="h5-chat-chip" aria-haspopup="menu" onClick={open(part)} sx={[CHIP, extra]}>{label}</ButtonBase>
  );
  const context = percent === null ? null : (
    <Box component="span" id="h5-chat-context" title={tfill('{1} of the context used', `${percent}%`)} sx={{ typography: 'caption', color: percent >= 80 ? 'warning.light' : 'text.disabled', flex: '0 0 auto' }}>{`${percent}%`}</Box>
  );
  const phoneLabel = mode !== 'default' ? t(modeLabel(mode)) : percent === null ? model || t(modeLabel(mode)) : `${percent}%`;
  return (
    <>
      {phone ? chip('h5-chat-settings', 'all', phoneLabel, { maxWidth: 104, overflow: 'hidden', ...(bypass ? { color: 'error.main', borderColor: 'error.main' } : {}) }) : (
        <>
          {model ? chip('h5-chat-model', 'model', <span translate="no">{model}</span>) : null}
          {chip('h5-chat-mode', 'mode', t(modeLabel(mode)), bypass ? { color: 'error.main', borderColor: 'error.main' } : {})}
          {context}
        </>
      )}
      <Menu anchorEl={menu && menu.anchor} open={Boolean(menu)} onClose={() => setMenu(null)} slotProps={{ list: { dense: !phone } }}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
        {menu && menu.part === 'all' && percent !== null ? <ListSubheader sx={HEAD}>{tfill('{1} of the context used', `${percent}%`)}</ListSubheader> : null}
        {menu && menu.part !== 'mode' && models.length ? [
          <ListSubheader key="model" sx={HEAD}>{t('Model')}</ListSubheader>,
          ...models.map(item => <MenuItem key={item.id} data-model={item.id} selected={item.id === info.model} onClick={() => choose({ model: item.id })} sx={ITEM}><span translate="no">{item.name || item.id}</span></MenuItem>),
        ] : null}
        {menu && menu.part === 'all' && models.length ? <Divider /> : null}
        {menu && menu.part !== 'model' ? [
          <ListSubheader key="mode" sx={HEAD}>{t('Permission mode')}</ListSubheader>,
          ...modesOf(info).map(([id, label]) => <MenuItem key={id} data-mode={id} selected={id === mode} onClick={() => choose({ permission_mode: id })} sx={[ITEM, id === 'bypassPermissions' && { color: 'error.main' }]}>{t(label)}</MenuItem>),
        ] : null}
      </Menu>
    </>
  );
}
