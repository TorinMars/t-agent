import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import ListItemButton from '@mui/material/ListItemButton';
import Typography from '@mui/material/Typography';
import { api, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { listUrl } from './file-tree.mjs';
import { baseName, isInside, parentOf } from './editor-util.mjs';

// A save that met a newer file on disk ("Saving and conflicts" in docs/design/file-editor.md).
export function ConflictDialog({ path, onCancel, onReload, onCompare, onOverwrite }) {
  return (
    <Dialog id="h5-editor-conflict" open={Boolean(path)} onClose={onCancel} fullWidth maxWidth="xs" aria-labelledby="h5-editor-conflict-title">
      <DialogTitle id="h5-editor-conflict-title">{t('This file changed on disk')}</DialogTitle>
      <DialogContent>
        <DialogContentText variant="body2" translate="no" sx={{ overflowWrap: 'anywhere', mb: 1 }}>{path}</DialogContentText>
        <DialogContentText variant="body2">{t('It was changed after you opened it. Saving now would write over that change.')}</DialogContentText>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 0.5 }}>
        <Button id="h5-editor-conflict-cancel" onClick={onCancel}>{t('Cancel')}</Button>
        <Button id="h5-editor-conflict-reload" onClick={onReload}>{t('Reload from disk')}</Button>
        <Button id="h5-editor-conflict-compare" autoFocus onClick={onCompare}>{t('Compare')}</Button>
        <Button id="h5-editor-conflict-overwrite" color="error" onClick={onOverwrite}>{t('Overwrite')}</Button>
      </DialogActions>
    </Dialog>
  );
}

// The folders of the working directory, opened one level at a time, to choose where to move `path`.
function Folder({ ws, folder, level, chosen, onChoose, moving }) {
  const [open, setOpen] = useState(level === 0);
  const [children, setChildren] = useState(null);
  useEffect(() => {
    if (!open || children) return;
    api('GET', listUrl(ws.base, folder || '/', 0, ws.files.hidden))
      .then(answer => setChildren((answer.entries || []).filter(entry => entry.type === 'directory')), () => setChildren([]));
  }, [open, children, ws, folder]);
  const blocked = isInside(folder, moving);
  return (
    <>
      <ListItemButton className="h5-editor-folder" data-path={folder} selected={chosen === folder} disabled={blocked} onClick={() => { onChoose(folder); setOpen(value => !value || chosen !== folder); }} sx={{ pl: 1 + level * 2, gap: 1, minHeight: 36 }}>
        <Icon name={open ? 'folderOpen' : 'folder'} size={18} />
        <Typography variant="body2" translate="no" noWrap>{folder ? baseName(folder) : t('Top folder')}</Typography>
      </ListItemButton>
      {open && !blocked && children ? children.map(entry => <Folder key={entry.path} ws={ws} folder={entry.path} level={level + 1} chosen={chosen} onChoose={onChoose} moving={moving} />) : null}
    </>
  );
}
export function MoveDialog({ ws, path, onClose, onMove }) {
  const [chosen, setChosen] = useState(null);
  useEffect(() => { setChosen(null); }, [path]);
  return (
    <Dialog id="h5-editor-move" open={Boolean(path)} onClose={onClose} fullWidth maxWidth="xs" aria-labelledby="h5-editor-move-title">
      <DialogTitle id="h5-editor-move-title">{t('Move to…')}</DialogTitle>
      <DialogContent sx={{ maxHeight: '50vh' }}>
        {path ? <Box><Folder ws={ws} folder="" level={0} chosen={chosen} onChoose={setChosen} moving={path} /></Box> : null}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('Cancel')}</Button>
        <Button id="h5-editor-move-confirm" disabled={chosen === null || (path && chosen === parentOf(path))} onClick={() => onMove(chosen)}>{t('Move')}</Button>
      </DialogActions>
    </Dialog>
  );
}
