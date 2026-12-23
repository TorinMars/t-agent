import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Typography from '@mui/material/Typography';
import ButtonBase from '@mui/material/ButtonBase';
import { named, t, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import { TOUCH } from './theme.mjs';
import { baseName, parentOf } from './editor-util.mjs';

const RELOADED_MS = 4000;

// What a tab and its row in the phone's list say about the file, after its name.
export function tabState(ws, path, now = Date.now()) {
  const doc = ws.doc(path);
  if (doc && doc.disk === 'deleted') return { mark: 'deleted', text: 'Deleted on disk' };
  if (doc && doc.disk === 'changed') return { mark: 'changed', text: 'Changed on disk' };
  if (ws.isDirty(path)) return { mark: 'dirty', text: 'Unsaved changes' };
  if (doc && doc.reloadedAt && now - doc.reloadedAt < RELOADED_MS) return { mark: 'reloaded', text: 'Reloaded' };
  return null;
}
// Two open files of one name are told apart by their folders.
export const tabHint = (paths, path) => (paths.filter(other => baseName(other) === baseName(path)).length > 1 ? parentOf(path) || '/' : '');

function Mark({ state }) {
  if (!state) return null;
  if (state.mark === 'reloaded') return <Typography component="span" variant="caption" color="primary.light" className="h5-editor-reloaded">{t('Reloaded')}</Typography>;
  if (state.mark === 'dirty') return <Box component="span" className="h5-editor-dirty" role="img" aria-label={t(state.text)} title={t(state.text)} sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: 'primary.main', flex: '0 0 auto' }} />;
  return <Box component="span" className="h5-editor-warn" role="img" aria-label={t(state.text)} title={t(state.text)} sx={{ display: 'inline-flex', color: 'warning.main' }}><Icon name="warning" size={14} /></Box>;
}
export { Mark as TabMark };

// The strip of open files: scrolls when full; a middle click or the close button closes; a right click (or the context menu key) has the tab's actions.
export function EditorTabs({ ws, onActivate, onClose, onMenu }) {
  const [menu, setMenu] = useState(null); // { path, x, y }
  const strip = useRef(null);
  const paths = ws.model.tabs.map(tab => tab.path);
  const [, tick] = useState(0);
  const reloaded = paths.some(path => { const state = tabState(ws, path); return state && state.mark === 'reloaded'; });
  useEffect(() => {
    if (!reloaded) return undefined;
    const timer = setTimeout(() => tick(value => value + 1), RELOADED_MS);
    return () => clearTimeout(timer);
  });
  useEffect(() => {
    const node = strip.current && strip.current.querySelector('[aria-selected="true"]');
    if (node) node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [ws.model.active, paths.length]);
  const run = name => { const at = menu; setMenu(null); if (at) onMenu(name, at.path); };
  return (
    <Box ref={strip} id="h5-editor-tabs" role="tablist" aria-label={t('Open files')} sx={{ flex: '0 0 auto', display: 'flex', overflowX: 'auto', overflowY: 'hidden', borderBottom: 1, borderColor: 'divider', bgcolor: 'background.paper', scrollbarWidth: 'thin' }}>
      {ws.model.tabs.map(tab => {
        const selected = tab.path === ws.model.active;
        const state = tabState(ws, tab.path);
        const hint = tabHint(paths, tab.path);
        return (
          <Box
            key={tab.path} className="h5-editor-tab" data-path={tab.path} data-mark={state ? state.mark : undefined} data-preview={tab.preview || undefined}
            onContextMenu={event => { event.preventDefault(); setMenu({ path: tab.path, x: event.clientX, y: event.clientY }); }}
            onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
            onAuxClick={event => { if (event.button === 1) onClose(tab.path); }}
            sx={{ display: 'flex', alignItems: 'center', flex: '0 0 auto', maxWidth: 280, borderRight: 1, borderColor: 'divider', borderBottom: 2, borderBottomColor: selected ? 'primary.main' : 'transparent', bgcolor: selected ? 'background.default' : 'transparent' }}
          >
            <ButtonBase role="tab" aria-selected={selected} onClick={() => onActivate(tab.path)} title={keep(tab.path)} sx={{ gap: 0.75, pl: 1.5, pr: 0.5, height: 36, minWidth: 0, color: selected ? 'text.primary' : 'text.secondary', [TOUCH]: { height: 44 } }}>
              <Typography component="span" variant="body2" noWrap translate="no" sx={{ fontStyle: tab.preview ? 'italic' : 'normal', minWidth: 0 }}>{baseName(tab.path)}</Typography>
              {hint ? <Typography component="span" variant="caption" color="text.disabled" noWrap translate="no" sx={{ maxWidth: 90 }}>{hint}</Typography> : null}
              <Mark state={state} />
            </ButtonBase>
            <IconButton className="h5-editor-tab-close" size="small" tabIndex={-1} onClick={() => onClose(tab.path)} {...named(t('Close file'))} sx={{ mr: 0.5 }}><Icon name="close" size={14} /></IconButton>
          </Box>
        );
      })}
      <Menu id="h5-editor-tab-menu" open={Boolean(menu)} onClose={() => setMenu(null)} anchorReference="anchorPosition" anchorPosition={menu ? { top: menu.y, left: menu.x } : undefined} slotProps={{ list: { 'aria-label': t('File actions'), dense: true } }}>
        <MenuItem data-action="close" onClick={() => run('close')}>{t('Close file')}</MenuItem>
        <MenuItem data-action="others" onClick={() => run('others')}>{t('Close others')}</MenuItem>
        <MenuItem data-action="saved" onClick={() => run('saved')}>{t('Close saved')}</MenuItem>
        <MenuItem data-action="copy" onClick={() => run('copy')}>{t('Copy path')}</MenuItem>
        <MenuItem data-action="insert" onClick={() => run('insert')}>{t('Insert path into terminal')}</MenuItem>
      </Menu>
    </Box>
  );
}
