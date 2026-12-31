// The row of favourite "model + effort" combinations over the model menu's rows, and its edit dialog ("Favourite combinations" in
// docs/design/claude-chat-page.md). The rules are in chat-favourites.mjs.
import { useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import { t } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import TextField from '../TextField.jsx';
import { TOUCH } from '../theme.mjs';
import { effortLabel, modelName } from './chat-format.mjs';
import { FAVOURITE_KEYS, favouriteChanges, favouriteKey, favouriteRow, favouritesOf, favouriteView, rowLevels, withModel } from './chat-favourites.mjs';

const follow = listener => globalThis.TAPageState?.subscribe?.(listener) || (() => {});
// A text, so that React draws again only when a slot changed.
const snapshot = () => JSON.stringify(FAVOURITE_KEYS.map((_, i) => globalThis.TAPageState?.store.getItem(favouriteKey(i)) ?? null));
export const useFavourites = () => favouritesOf(JSON.parse(useSyncExternalStore(follow, snapshot)));

export function FavouriteRow({ info, onApply, onEdit, onMouseEnter }) {
  const slots = useFavourites();
  return (
    <Box className="h5-chat-favourites" role="group" aria-label={t('Favourite combinations')} onMouseEnter={onMouseEnter}
      sx={theme => ({ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: `${theme.chat.favourites.gap}px`, px: 1, py: 1, borderBottom: 1, borderColor: 'divider' })}>
      {slots.map((combo, i) => {
        const view = favouriteView(info, combo);
        const level = view && view.level ? t(effortLabel(view.level)) : '';
        const words = view ? [view.name, level].filter(Boolean).join(' · ') : '';
        const off = view && !view.entry ? t('This session does not list this model') : '';
        const full = view ? [view.full, level].filter(Boolean).join(' · ') : t('Add a favourite combination');
        const title = off ? `${full}: ${off}` : full;
        return (
          // A disabled button takes no pointer, so the reason is the title of the cell around it.
          <Box key={FAVOURITE_KEYS[i]} title={title} sx={{ display: 'flex', minWidth: 0 }}>
            <Button
              variant="outlined" color={view && view.current ? 'primary' : 'inherit'} fullWidth disabled={Boolean(off)} aria-label={title} data-favourite={i + 1}
              {...(view ? { 'aria-pressed': view.current } : {})}
              onClick={() => (view ? onApply({ model: view.entry.id, ...(view.effort ? { effort: view.effort } : {}) }) : onEdit())}
              sx={theme => ({
                minWidth: 0, height: theme.chat.favourites.height, minHeight: 0, px: 0.5, py: 0, fontSize: theme.chat.favourites.text, fontWeight: 400,
                borderColor: view && view.current ? 'primary.main' : 'divider', [TOUCH]: { height: theme.chat.favourites.heightTouch },
              })}
            >
              {view
                ? <Box component="span" translate="no" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{words}</Box>
                : <Icon name="add" size={16} />}
            </Button>
          </Box>
        );
      })}
    </Box>
  );
}

// Three rows of a model and an effort. Mounted while open, so it starts from what the slots hold then; Save writes the changed rows alone.
export function FavouritesDialog({ info, onClose }) {
  const slots = useFavourites();
  const [before] = useState(() => slots.map(combo => favouriteRow(info, combo)));
  const [rows, setRows] = useState(before);
  const changes = favouriteChanges(before, rows);
  const models = (Array.isArray(info.models) ? info.models : []).filter(model => model && model.id);
  const set = (i, row) => setRows(was => was.map((old, at) => (at === i ? row : old)));
  const save = event => {
    event.preventDefault();
    for (const { slot, text } of changes) globalThis.TAPageState?.store.setItem(favouriteKey(slot), text);
    onClose();
  };
  // A press outside does not throw changes away; Cancel and Escape close.
  const requestClose = (event, reason) => { if (!(changes.length && reason === 'backdropClick')) onClose(); };
  return (
    <Dialog open onClose={requestClose} maxWidth="xs" fullWidth slotProps={{ paper: { id: 'h5-chat-favourites-dialog', 'aria-labelledby': 'h5-chat-favourites-title' } }}>
      <Box component="form" onSubmit={save} sx={{ display: 'contents' }}>
        <DialogTitle id="h5-chat-favourites-title">{t('Favourite combinations')}</DialogTitle>
        <DialogContent>
          {rows.map((row, i) => {
            const levels = rowLevels(info, row.model);
            const listed = models.some(model => model.id === row.model);
            const kept = before[i].model && !models.some(model => model.id === before[i].model) ? before[i].model : '';
            return (
              <Box key={FAVOURITE_KEYS[i]} data-favourite-row={i + 1} sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 3fr) minmax(0, 2fr)', gap: 1, pt: i ? 2 : 1 }}>
                <TextField
                  select fullWidth size="small" id={`h5-chat-favourite-model-${i + 1}`} label={t('Model')} value={row.model}
                  onChange={event => set(i, withModel(info, row, event.target.value))} slotProps={{ inputLabel: { shrink: true } }}
                >
                  <option value="">{t('Empty')}</option>
                  {models.map(model => <option key={model.id} value={model.id} translate="no">{modelName(model)}</option>)}
                  {kept || (row.model && !listed) ? <option value={kept || row.model} translate="no">{kept || row.model}</option> : null}
                </TextField>
                <TextField
                  select fullWidth size="small" id={`h5-chat-favourite-effort-${i + 1}`} label={t('Effort')} value={levels.includes(row.effort) ? row.effort : ''} disabled={!levels.length}
                  onChange={event => set(i, { ...row, effort: event.target.value })} slotProps={{ inputLabel: { shrink: true } }}
                >
                  <option value="">{t('Default')}</option>
                  {levels.map(level => <option key={level} value={level}>{t(effortLabel(level))}</option>)}
                </TextField>
              </Box>
            );
          })}
        </DialogContent>
        <DialogActions>
          <Button id="h5-chat-favourites-cancel" onClick={onClose}>{t('Cancel')}</Button>
          <Button id="h5-chat-favourites-save" type="submit" variant="contained" disabled={!changes.length}>{t('Save')}</Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
