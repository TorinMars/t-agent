// The model, the thinking effort, the permission mode and the context use of a Claude chat: small text chips in the session header ("The header" in
// docs/design/claude-chat-page.md). A computer has one chip each; on a phone one chip, named after the model, holds all the menus.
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
import { contextPercent, effortLabel, effortsOf, modeLabel, modelEntry, modelLabel, modesOf, shortModel } from './chat/chat-format.mjs';

const CHIP = theme => ({
  flex: '0 0 auto', height: 24, px: 0.75, gap: 0.5, borderRadius: 1, typography: 'caption', color: 'text.secondary', whiteSpace: 'nowrap', border: 1, borderColor: 'divider',
  [TOUCH]: { height: 44, minWidth: 44, justifyContent: 'center' }, '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } },
  '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 },
});
const ITEM = { minHeight: 32, typography: 'body2', [TOUCH]: { minHeight: 48 } };
const HEAD = { lineHeight: '28px', bgcolor: 'transparent' };
const NOTE = { lineHeight: '20px', bgcolor: 'transparent', typography: 'caption', color: 'text.disabled' };

export function ChatChips({ ui, chat, phone }) {
  const [menu, setMenu] = useState(null); // { anchor, part: 'model' | 'effort' | 'mode' | 'all' }
  const info = chat.info;
  if (!info) return null;
  const mode = info.permission_mode || 'default';
  const percent = contextPercent(info);
  const bypass = mode === 'bypassPermissions' ? { color: 'error.main', borderColor: 'error.main' } : {};
  const models = Array.isArray(info.models) ? info.models : [];
  const current = modelEntry(info);
  const { levels, reason } = effortsOf(info);
  const effort = levels.includes(info.effort) ? info.effort : null;
  const noModels = models.length ? null : t('This provider chooses its model itself');
  const noEffort = reason ? t(reason) : null;
  const choose = change => { setMenu(null); ui.actions.chatSettings(change); };
  const chip = (id, part, label, title, extra = {}, off = null) => (
    <ButtonBase id={id} className="h5-chat-chip" aria-haspopup="menu" aria-disabled={off ? 'true' : undefined} title={off || title} aria-label={`${title}: ${label}`}
      onClick={event => { if (!off) setMenu({ anchor: event.currentTarget, part }); }} sx={[CHIP, extra, off ? { opacity: 0.5, cursor: 'default' } : {}]}>
      <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</Box>
    </ButtonBase>
  );
  const context = percent === null ? null : (
    <Box component="span" id="h5-chat-context" title={tfill('{1} of the context used', `${percent}%`)} sx={{ typography: 'caption', color: percent >= 80 ? 'warning.light' : 'text.disabled', flex: '0 0 auto' }}>{`${percent}%`}</Box>
  );
  const all = menu && menu.part === 'all';
  const has = part => menu && (menu.part === part || all);
  const section = (part, title, off, items) => (has(part) ? [
    all && part !== 'model' ? <Divider key={`${part}-line`} /> : null,
    <ListSubheader key={part} sx={HEAD}>{t(title)}</ListSubheader>,
    off ? <ListSubheader key={`${part}-off`} sx={NOTE}>{off}</ListSubheader> : items(),
  ] : null);
  const next = menu && chat.running && menu.part !== 'mode';
  return (
    <>
      {phone ? chip('h5-chat-settings', 'all', shortModel(info) || t('Model'), t('Model'), { maxWidth: 72, overflow: 'hidden', ...bypass }) : (
        <>
          {chip('h5-chat-model', 'model', modelLabel(info) || t('Default'), t('Model'), {}, noModels)}
          {chip('h5-chat-effort', 'effort', effort ? t(effortLabel(effort)) : t('Default'), t('Effort'), {}, noEffort)}
          {chip('h5-chat-mode', 'mode', t(modeLabel(mode)), t('Permission mode'), bypass)}
          {context}
        </>
      )}
      <Menu anchorEl={menu && menu.anchor} open={Boolean(menu)} onClose={() => setMenu(null)} slotProps={{ list: { dense: !phone } }}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
        {all && percent !== null ? <ListSubheader sx={HEAD}>{tfill('{1} of the context used', `${percent}%`)}</ListSubheader> : null}
        {next ? <ListSubheader className="h5-chat-next" sx={NOTE}>{t('Applies from the next answer')}</ListSubheader> : null}
        {section('model', 'Model', noModels, () => models.map(item => <MenuItem key={item.id} data-model={item.id} selected={Boolean(current) && item.id === current.id} onClick={() => choose({ model: item.id })} sx={ITEM}><span translate="no">{item.name || item.id}</span></MenuItem>))}
        {section('effort', 'Effort', noEffort, () => [null, ...levels].map(level => <MenuItem key={level || 'default'} data-effort={level || 'default'} selected={level === effort} onClick={() => choose({ effort: level })} sx={ITEM}>{t(effortLabel(level))}</MenuItem>))}
        {section('mode', 'Permission mode', null, () => modesOf(info).map(([id, label]) => <MenuItem key={id} data-mode={id} selected={id === mode} onClick={() => choose({ permission_mode: id })} sx={[ITEM, id === 'bypassPermissions' && { color: 'error.main' }]}>{t(label)}</MenuItem>))}
      </Menu>
    </>
  );
}
