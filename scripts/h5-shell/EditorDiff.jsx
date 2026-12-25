import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import Typography from '@mui/material/Typography';
import { api, errorText, named, t, tfill, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import { diffSides, STATUS_WORDS } from './editor-changes.mjs';
import { MergePane } from './EditorCompare.jsx';
import { baseName } from './editor-util.mjs';

const MESSAGES = { binary: 'This is not a plain text file', large: 'The file is larger than 5 MB', unreadable: 'The file cannot be read' };

// One changed file against HEAD, read only ("The changes panel" in docs/design/file-editor.md). Read again when the folder was written to.
export function EditorDiff({ ws, entry, phone, onOpen, onClose }) {
  const [sides, setSides] = useState(null);
  useEffect(() => { setSides(null); }, [entry.path]);
  // As the compare view: the focus goes into the view when it opens.
  const closeButton = useRef(null);
  useEffect(() => { closeButton.current?.focus(); }, []);
  useEffect(() => {
    let off = false;
    void diffSides(ws, api, entry).then(
      next => { if (!off) setSides(previous => (previous && previous.original === next.original && previous.modified === next.modified && previous.unsaved === next.unsaved && previous.message === next.message ? previous : { ...next, key: (previous?.key || 0) + 1 })); },
      error => { if (!off) setSides({ error: errorText(error) }); },
    );
    return () => { off = true; };
  }, [ws, entry.path, entry.status, ws.writes]);
  const label = entry.status === 'renamed' ? tfill('Renamed from {1}', keep(entry.old_path)) : t(STATUS_WORDS[entry.status] || 'Modified');
  return (
    <Box id="h5-editor-diff" data-path={entry.path} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }} sx={{ position: 'absolute', inset: 0, zIndex: 3, display: 'flex', flexDirection: 'column', bgcolor: 'background.default' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, pl: 1.5, pr: 0.5, minHeight: 36, borderBottom: 1, borderColor: 'divider' }}>
        <Typography variant="subtitle2" noWrap translate="no" title={entry.path} sx={{ flex: '0 1 auto', minWidth: 0 }}>{phone ? baseName(entry.path) : entry.path}</Typography>
        <Typography id="h5-editor-diff-status" variant="caption" color="text.secondary" noWrap sx={{ flex: '1 1 auto', minWidth: 0 }}>{label}{sides && sides.unsaved ? ` · ${t('with unsaved changes')}` : ''}</Typography>
        {entry.status === 'deleted' ? null : <Button id="h5-editor-diff-open" size="small" onClick={onOpen} sx={{ flex: '0 0 auto' }}>{t('Open file')}</Button>}
        <IconButton id="h5-editor-diff-close" ref={closeButton} {...named(t('Close'))} onClick={onClose}><Icon name="close" size={22} /></IconButton>
      </Box>
      {!sides ? <LinearProgress aria-label={t('Loading…')} /> : sides.message || sides.error ? (
        <Box role="status" sx={{ flex: '1 1 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', p: 3, textAlign: 'center', color: 'text.secondary' }}>{sides.error || t(MESSAGES[sides.message])}</Box>
      ) : <MergePane key={sides.key} original={sides.original} modified={sides.modified} path={entry.path} phone={phone} />}
    </Box>
  );
}
