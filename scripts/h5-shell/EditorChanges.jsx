import { useEffect } from 'react';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import Typography from '@mui/material/Typography';
import { api, errorText, named, t, tfill, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import { TOUCH } from './theme.mjs';
import { changesOf, loadChanges, STATUS_LETTERS, STATUS_WORDS } from './editor-changes.mjs';
import { baseName, parentOf } from './editor-util.mjs';

const COLORS = { modified: 'warning.main', added: 'success.main', untracked: 'success.main', deleted: 'error.light', renamed: 'primary.light', conflicted: 'error.main' };
const ERRORS = { GIT_UNAVAILABLE: 'Git is not installed on this computer', GIT_TIMEOUT: 'Git took too long to answer', FILE_FORBIDDEN: 'Git does not allow this repository to be read' };
const Note = ({ children, id }) => <Typography id={id} variant="body2" color="text.secondary" sx={{ px: 1.5, py: 1 }}>{children}</Typography>;

// The files git reports as changed; choosing one shows its diff ("The changes panel" in docs/design/file-editor.md).
export function EditorChanges({ editor, workspace: ws }) {
  const state = changesOf(ws);
  const data = state.data;
  useEffect(() => { void loadChanges(ws, api); }, [ws]);
  if (!ws.caps.git) return <Note id="h5-editor-changes-note">{t('This engine is older and cannot do this')}</Note>;
  return (
    <Box id="h5-editor-changes" sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <Box sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 0.5, pl: 1.5, pr: 0.5 }}>
        <Typography id="h5-editor-branch" variant="caption" color="text.secondary" noWrap sx={{ flex: '1 1 auto', minWidth: 0 }}>
          {data && data.repo ? (data.detached ? tfill('Detached at {1}', keep(data.branch || '')) : data.branch) : ''}
        </Typography>
        <IconButton id="h5-editor-changes-reload" size="small" {...named(t('Reload'))} onClick={() => void loadChanges(ws, api)}><Icon name="reload" size={18} /></IconButton>
      </Box>
      <LinearProgress aria-label={t('Loading…')} sx={{ flex: '0 0 auto', height: 2, visibility: state.busy && !data ? 'visible' : 'hidden' }} />
      {state.error ? <Note id="h5-editor-changes-note">{ERRORS[state.error] ? t(ERRORS[state.error]) : errorText({ message: state.error })}</Note> : null}
      {data && !data.repo ? <Note id="h5-editor-changes-note">{t('This folder is not in a git repository')}</Note> : null}
      {data && data.repo && !data.files.length ? <Note id="h5-editor-changes-note">{t('No changes')}</Note> : null}
      {data && data.truncated ? <Note>{tfill('Only the first {1} changed files are listed', data.files.length)}</Note> : null}
      <List id="h5-editor-changes-list" dense disablePadding sx={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', overscrollBehavior: 'contain', pb: 2 }}>
        {(data ? data.files : []).map(file => (
          <ListItemButton
            key={file.path} className="h5-editor-change" data-path={file.path} data-status={file.status} selected={editor.diffPath === file.path}
            title={`${t(STATUS_WORDS[file.status])}: ${file.old_path ? `${keep(file.old_path)} → ` : ''}${keep(file.path)}`} onClick={() => editor.openDiff(file)}
            sx={{ minHeight: 24, py: 0, pl: 1.5, pr: 1, gap: 0.75, [TOUCH]: { minHeight: 44 } }}
          >
            <Typography component="span" variant="body2" translate="no" noWrap sx={{ flex: '0 1 auto', minWidth: 0, fontSize: 13, textDecoration: file.status === 'deleted' ? 'line-through' : 'none' }}>{baseName(file.path)}</Typography>
            <Typography component="span" variant="caption" color="text.secondary" translate="no" noWrap sx={{ flex: '1 1 0', minWidth: 0 }}>{parentOf(file.path)}</Typography>
            <Typography component="span" variant="caption" aria-label={t(STATUS_WORDS[file.status])} sx={{ flex: '0 0 auto', fontWeight: 700, color: COLORS[file.status] }}>{STATUS_LETTERS[file.status]}</Typography>
          </ListItemButton>
        ))}
      </List>
    </Box>
  );
}
