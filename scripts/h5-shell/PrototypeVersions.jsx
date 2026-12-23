import { useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import { api, named, t, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import TextField from './TextField.jsx';
import { TOUCH } from './theme.mjs';
import { agoText, screensText, tf } from './prototype-words.mjs';
import { compareDefaults, sessionName, versionRows } from './prototypes-model.mjs';

// The version history of a prototype ("Versions and comparison" in docs/design/prototypes.md): the panel (a side panel on a computer, the content of a bottom
// sheet on a phone) with one row per kept version, newest first, and the dialog that picks two versions to compare. The page behind it (Prototypes.jsx) shows
// a version, starts a comparison and restores one; nothing is stored here and nothing is kept in the browser.

const ABOVE_SHEET = 1500; // the menu and the dialog open from the history, which is a bottom sheet on a phone (zIndex 1400 in Prototypes.jsx)

// Who pushed a version, as words: the agent's session name, "Agent" or "You".
export function byText(row) {
  if (row.by === 'session') return sessionName(row.session) || t('Agent');
  return row.by === 'agent' ? t('Agent') : t('You');
}

export function VersionsPanel({ id, proto, sessions, shown, onShow, onCompareLatest, onCompare, onRestore, onClose = null, sheet = false }) {
  const [index, setIndex] = useState(null); // the answer of GET /versions: it adds the screen count that older entries lack
  const [menu, setMenu] = useState(null); // { anchor, row }
  const version = proto ? proto.version : 0;
  useEffect(() => {
    let alive = true;
    api('GET', `/api/prototypes/${encodeURIComponent(id)}/versions`).then(answer => { if (alive && answer && Array.isArray(answer.versions)) setIndex(answer.versions); }).catch(() => {});
    return () => { alive = false; };
  }, [id, version]);
  const source = index || (proto ? proto.versions : []) || [];
  const rows = useMemo(() => versionRows(source, version, sessions), [source, version, sessions]);
  const defaults = compareDefaults(source);
  return (
    <Box className="h5-proto-versions" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
      <Box data-sheet-grip={sheet ? '' : undefined} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, px: 2, pt: 1.5, pb: 1, flex: '0 0 auto' }}>
        <Typography variant="h6" component="h2" sx={{ flex: 1 }}>{t('Versions')}</Typography>
        <Button id="h5-proto-compare-open" size="small" disabled={!defaults} onClick={onCompare} startIcon={<Icon name="swap" size={18} />}>{t('Compare…')}</Button>
        {onClose ? <IconButton id="h5-proto-versions-close" edge="end" onClick={onClose} {...named(t('Close'))}><Icon name="close" size={20} /></IconButton> : null}
      </Box>
      <Box id="h5-proto-versions-list" sx={{ flex: '1 1 auto', overflowY: 'auto', minHeight: 0, borderTop: 1, borderColor: 'divider' }}>
        {!rows.length ? <Typography variant="body2" color="text.secondary" sx={{ p: 3, textAlign: 'center' }}>{t('No versions yet. The agent adds one with tcli proto push.')}</Typography> : (
          <List disablePadding>
            {rows.map(row => {
              const selected = shown === null ? row.latest : shown === row.n;
              return (
                <ListItem key={row.n} disablePadding className="h5-proto-version" data-version={row.n} data-latest={row.latest ? '' : undefined}
                  secondaryAction={row.latest ? null : (
                    <IconButton className="h5-proto-version-more" edge="end" aria-haspopup="menu" onClick={event => setMenu({ anchor: event.currentTarget, row })} {...named(tf('More for version {1}', row.n))}><Icon name="taskMore" size={20} /></IconButton>
                  )}>
                  <ListItemButton selected={selected} aria-current={selected ? 'true' : undefined} onClick={() => onShow(row.n)} sx={{ alignItems: 'flex-start', minHeight: 64, pr: row.latest ? 2 : 7, [TOUCH]: { minHeight: 64 } }}>
                    <ListItemText disableTypography
                      primary={(
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                          <Typography variant="subtitle2" component="span">{tf('Version {1}', row.n)}</Typography>
                          {row.latest ? <Chip className="h5-proto-version-latest" size="small" color="primary" label={t('Latest')} sx={{ height: 20 }} /> : null}
                        </Box>
                      )}
                      secondary={(
                        <>
                          <Typography className="h5-proto-version-message" variant="body2" component="span" sx={{ display: 'block', overflowWrap: 'anywhere' }}>{row.message === 'Edited in the page' ? t('Edited in the page') : row.message === 'Edited the code in the page' ? t('Edited the code in the page') : keep(row.message) || t('No message')}</Typography>
                          <Typography className="h5-proto-version-meta" variant="caption" color="text.secondary" component="span" sx={{ display: 'block' }}>
                            {[byText(row), agoText(row.at), row.screens === null ? '' : screensText(row.screens)].filter(Boolean).join(' · ')}
                          </Typography>
                        </>
                      )} />
                  </ListItemButton>
                </ListItem>
              );
            })}
          </List>
        )}
      </Box>
      <Menu id="h5-proto-version-menu" sx={{ zIndex: ABOVE_SHEET }} anchorEl={menu && menu.anchor} open={Boolean(menu)} onClose={() => setMenu(null)}>
        <MenuItem id="h5-proto-version-compare" onClick={() => { const row = menu.row; setMenu(null); onCompareLatest(row.n); }}>
          <ListItemIcon><Icon name="swap" size={20} /></ListItemIcon><ListItemText primary={t('Compare with latest')} />
        </MenuItem>
        <MenuItem id="h5-proto-version-restore" onClick={() => { const row = menu.row; setMenu(null); onRestore(row.n); }}>
          <ListItemIcon><Icon name="undo" size={20} /></ListItemIcon><ListItemText primary={t('Restore this version')} />
        </MenuItem>
      </Menu>
    </Box>
  );
}

// "Compare…": choose the two versions (an older and a newer one, or any two): they start as the one before the latest and the latest.
export function ComparePicker({ open, proto, onClose, onCompare }) {
  const source = proto ? proto.versions : [];
  const defaults = compareDefaults(source);
  const [a, setA] = useState(0);
  const [b, setB] = useState(0);
  const was = useRef(false);
  useEffect(() => {
    if (open && !was.current && defaults) { setA(defaults.a); setB(defaults.b); }
    was.current = open;
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- the choice starts once per opening
  const rows = versionRows(source, proto ? proto.version : 0, null);
  const options = rows.map(row => <option key={row.n} value={row.n}>{`${tf('Version {1}', row.n)}${row.message ? ` — ${keep(row.message.length > 40 ? `${row.message.slice(0, 40)}…` : row.message)}` : ''}`}</option>);
  return (
    <Dialog id="h5-proto-compare-dialog" sx={{ zIndex: ABOVE_SHEET }} open={open} onClose={onClose} fullWidth maxWidth="xs" aria-labelledby="h5-proto-compare-dialog-title">
      <DialogTitle id="h5-proto-compare-dialog-title">{t('Compare versions')}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: '8px !important' }}>
        <TextField id="h5-proto-compare-a" select size="small" fullWidth label={t('Version A')} value={a} onChange={event => setA(Number(event.target.value))}>{options}</TextField>
        <TextField id="h5-proto-compare-b" select size="small" fullWidth label={t('Version B')} value={b} onChange={event => setB(Number(event.target.value))}
          helperText={a === b ? t('Choose two different versions') : ''} error={a === b}>{options}</TextField>
      </DialogContent>
      <DialogActions>
        <Button id="h5-proto-compare-cancel" onClick={onClose}>{t('Cancel')}</Button>
        <Button id="h5-proto-compare-go" disabled={!a || !b || a === b} onClick={() => onCompare(a, b)}>{t('Compare')}</Button>
      </DialogActions>
    </Dialog>
  );
}
