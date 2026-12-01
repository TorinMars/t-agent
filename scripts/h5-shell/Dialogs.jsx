// The dialogs of the terminal: the copy view, the upload progress, the Paste sheet and the uploaded link. They are a chunk of their own
// (screen-dialogs.jsx, lazy-screens.jsx), loaded the first time one opens, or earlier when the pointer, a finger or the focus reaches what opens them;
// the floating notice is in Notice.jsx, drawn at start.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import TextField from './TextField.jsx';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import CloseIcon from '@mui/icons-material/Close';
import { Pill, t } from './common.jsx';
import { copyText } from './copy-text.mjs';
import { TOUCH } from './theme.mjs';

// The terminal text as plain text, so the browser's own selection handles work on it.
export function CopyDialog({ state, ui }) {
  const text = state.copyText;
  const stick = useRef(true); // the view was at the bottom: follow new output
  const box = useRef(null);
  const [query, setQuery] = useState('');
  const attach = useCallback(node => { // the latest output first, when the view opens
    box.current = node;
    if (node) { node.scrollTop = node.scrollHeight; stick.current = true; }
  }, []);
  useLayoutEffect(() => { // a refresh keeps the scroll position, unless the view sat at the bottom
    const node = box.current;
    if (node && stick.current) node.scrollTop = node.scrollHeight;
  }, [text]);
  useEffect(() => { if (text === null) setQuery(''); }, [text === null]);
  const onScroll = event => { const node = event.currentTarget; stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24; };
  const search = event => { event.preventDefault(); ui.actions.copySearch(query); };
  return (
    <Dialog id="h5-copy" fullScreen open={text !== null} onClose={() => ui.actions.copyClose()} aria-labelledby="h5-copy-title">
      <AppBar position="static" color="default" enableColorOnDark elevation={0} sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Toolbar variant="dense" sx={{ gap: 1 }}>
          <Typography id="h5-copy-title" variant="h6" component="h2" sx={{ flex: '1 1 auto' }}>{t('Copy text')}</Typography>
          <Button id="h5-copy-all" color="inherit" onClick={() => ui.actions.copyAll()}>{t('Copy all')}</Button>
          <IconButton id="h5-copy-close" aria-label={t('Close')} edge="end" onClick={() => ui.actions.copyClose()}><CloseIcon /></IconButton>
        </Toolbar>
        <Box component="form" role="search" onSubmit={search} sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 2, pb: 1 }}>
          <TextField
            id="h5-copy-search" type="search" size="small" fullWidth value={query} onChange={event => { setQuery(event.target.value); if (!event.target.value) ui.actions.copySearch(''); }}
            placeholder={t('Search')} inputProps={{ 'aria-label': t('Search in the text'), enterKeyHint: 'search', autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false }}
          />
          <Button id="h5-copy-next" type="submit" variant="outlined" color="inherit" disabled={!query} sx={{ flex: '0 0 auto' }}>{t('Next match')}</Button>
        </Box>
        {/* Fit mode on a narrow screen: programs such as Claude Code wrap their own lines at the PTY width, which the copy view cannot join. */}
        {state.terminalWidth && state.terminalWidth.mode !== 'wide' && state.terminalWidth.current > 0 && state.terminalWidth.current < 100 ? (
          <Box id="h5-copy-wrap-hint" sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 2, pb: 1, typography: 'body2', color: 'text.secondary' }}>
            <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0 }}>{t(`Lines are wrapped at ${state.terminalWidth.current} columns`)}</Box>
            <Button id="h5-copy-widen" size="small" sx={{ flex: '0 0 auto', minHeight: 36 }} onClick={() => ui.actions.setTerminalWidth({ mode: 'wide' })}>{t('Widen terminal')}</Button>
          </Box>
        ) : null}
        {state.copyStale ? (
          <Box sx={{ px: 2, pb: 1 }}>
            <Pill id="h5-copy-stale" tone="primary" filled label={t('New output')} onClick={() => ui.actions.copyRefresh()} sx={{ [TOUCH]: { height: 32, px: 1.5, position: 'relative', '&::after': { content: '""', position: 'absolute', inset: '-6px 0' } } }} />
          </Box>
        ) : null}
      </AppBar>
      <div className="h5-copy-text" id="h5-copy-text" ref={attach} onScroll={onScroll} tabIndex={0}>{text}</div>
    </Dialog>
  );
}

// While images or files go up the page is locked and says how far it is: the status and progress of the file going up, and with several files
// which one it is ("File 2 of 3", `upload.count`).
export function UploadDialog({ state }) {
  const upload = state.upload;
  const count = upload && upload.count;
  return (
    <Dialog className="h5-upload-overlay" open={Boolean(upload)} aria-label={t('Uploading file')} disableEscapeKeyDown transitionDuration={0}>
      {upload ? (
        <DialogContent sx={{ minWidth: 260 }}>
          {count && count.total > 1 ? <DialogContentText id="h5-upload-count" sx={{ mb: 0.5 }}>{t(`File ${count.index} of ${count.total}`)}</DialogContentText> : null}
          <DialogContentText role="status" sx={{ mb: 2 }}>{t(upload.status)}</DialogContentText>
          <LinearProgress aria-label={t('Upload progress')} variant={upload.progress === null ? 'indeterminate' : 'determinate'} value={upload.progress === null ? undefined : upload.progress} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

// The Paste sheet: the browser refused to read the clipboard (iOS asks for each read, and a dismissed "Paste" callout is a refusal), so the user pastes
// with the system's own paste into this box. A paste of text into the empty box is sent at once; text typed or pasted next to other text waits for Send.
// Pasted images or files go to the upload, all of them in order. It sits at the top of the screen, so the on-screen keyboard does not cover it; h5.js returns the focus on close.
// A form: Send submits (a text button: it sends, it does not create or save), Cancel and Escape close; Enter in the box is a new line.
export function PasteDialog({ state, ui }) {
  const open = Boolean(state.pasteSheet && state.pasteSheet.open);
  const [text, setText] = useState('');
  useEffect(() => { if (!open) setText(''); }, [open]);
  const onPaste = event => {
    const data = event.clipboardData;
    const files = [...((data && data.items) || [])].filter(entry => entry.kind === 'file');
    if (files.length) {
      event.preventDefault();
      ui.actions.pasteSheetFile(files.map(entry => entry.getAsFile()));
      return;
    }
    const pasted = data ? data.getData('text/plain') : '';
    if (pasted && !event.currentTarget.value) { event.preventDefault(); ui.actions.pasteSheetSend(pasted); }
  };
  return (
    <Dialog
      id="h5-paste" open={open} onClose={() => ui.actions.pasteSheetClose()} aria-labelledby="h5-paste-title" fullWidth maxWidth="sm" transitionDuration={0}
      sx={{ '& .MuiDialog-container': { alignItems: 'flex-start' } }}
      slotProps={{ paper: { component: 'form', onSubmit: event => { event.preventDefault(); if (text) ui.actions.pasteSheetSend(text); }, sx: { mt: 'max(16px, env(safe-area-inset-top))' } } }}
    >
      <DialogTitle id="h5-paste-title">{t('Paste')}</DialogTitle>
      <DialogContent>
        <TextField
          id="h5-paste-text" fullWidth multiline minRows={3} maxRows={8} autoFocus value={text} onChange={event => setText(event.target.value)}
          placeholder={t('Long-press here and choose Paste')}
          slotProps={{ htmlInput: { 'aria-label': t('Long-press here and choose Paste'), onPaste, autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false, translate: 'no' } }}
          sx={{ '& textarea': { typography: 'body1', fontFamily: 'ui-monospace, Menlo, monospace' } }}
        />
        <DialogContentText id="h5-paste-hint" variant="body2" sx={{ mt: 1 }}>{t('The browser did not let the page read the clipboard. Long-press the box and choose Paste.')}</DialogContentText>
      </DialogContent>
      <DialogActions>
        <Button id="h5-paste-cancel" onClick={() => ui.actions.pasteSheetClose()}>{t('Cancel')}</Button>
        <Button id="h5-paste-send" type="submit" disabled={!text}>{t('Send')}</Button>
      </DialogActions>
    </Dialog>
  );
}

// The link of an image or file that was uploaded when its terminal was already gone; several uploaded files give their links joined with spaces,
// shown in a box that wraps so every link can be seen. A short title, the reason as the body text, Close.
export function RetainDialog({ state, ui }) {
  const url = state.retainUrl;
  const several = Boolean(url && url.includes(' '));
  return (
    <Dialog className="h5-upload-overlay" open={url !== null} onClose={() => ui.actions.retainClose()} fullWidth maxWidth="xs" transitionDuration={0} aria-labelledby="h5-retain-title" aria-describedby="h5-retain-text">
      <DialogTitle id="h5-retain-title">{t(several ? 'Uploaded links' : 'Uploaded link')}</DialogTitle>
      <DialogContent>
        <DialogContentText id="h5-retain-text" variant="body2" sx={{ mb: 2 }}>{t(several ? 'Uploaded; the original terminal was switched or disconnected. Copy the links manually:' : 'Uploaded; the original terminal was switched or disconnected. Copy the link manually:')}</DialogContentText>
        <TextField fullWidth size="small" multiline={several} maxRows={several ? 6 : undefined} value={url || ''} slotProps={{ htmlInput: { readOnly: true, 'aria-label': t(several ? 'Uploaded links' : 'Uploaded link'), onClick: event => event.target.select() } }} />
      </DialogContent>
      <DialogActions>
        <Button onClick={() => ui.actions.retainClose()}>{t('Close')}</Button>
        <Button id="h5-retain-copy" onClick={async () => { const ok = await copyText(url || ''); ui.notify(t(ok ? 'Copied' : 'Could not copy. Select the text and copy it by hand'), ok ? 'success' : 'error'); }}>{t('Copy')}</Button>
      </DialogActions>
    </Dialog>
  );
}
