// The start command line of the New session dialog ("The New session dialog" in docs/design/terminal-initial-command.md): under the Terminal row while it is
// highlighted, one monospace field (at most COMMAND_MAX characters; it grows with more lines) and, when there are any, a Recent menu of the last commands that
// started a terminal (start-commands.mjs, the same on every device and engine; a pick fills the field). Enter makes the terminal (`run`), Shift+Enter is a new
// line; in touch input mode Enter is a new line (the Terminal row makes the terminal). Cmd/Ctrl+Enter makes it everywhere. A chunk of its own (lazy-screens.jsx
// `StartCommand`, so the first screen does not grow), drawn by TaskDrawer.jsx `NewSessionDialog`. An Engine without `terminal:start-command` (support.on false)
// has the field disabled, with its note under it. It also gives h5.js `ui.actions.startCommandUsed`, which remembers a command that made a terminal for Recent.
//
// shell-core.mjs is imported only to keep the first screen's modules in one shared chunk (see there).
import './shell-core.mjs';
import React, { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import TextField from './TextField.jsx';
import { api, DialogError, errorText, t, useShared } from './common.jsx';
import { Held } from './held-dialog.jsx';
import { Icon } from './Icons.jsx';
import { TOUCH } from './theme.mjs';
import { COMMAND_MAX, START_COMMANDS_KEY, commandPreview, recentCommands, recordCommand } from './start-commands.mjs';

const composing = event => Boolean(event.nativeEvent && event.nativeEvent.isComposing) || event.keyCode === 229;

export function StartCommand({ ui, value, change, support, busy, run, touch, wanted }) {
  useEffect(() => { ui.actions.startCommandUsed = text => recordCommand(text); }, [ui]); // h5.js `startSession`, once New Terminal was made with one
  const stored = useShared(START_COMMANDS_KEY);
  const recent = recentCommands({ getItem: () => stored });
  const [anchor, setAnchor] = useState(null);
  const field = useRef(null);
  const off = busy || !support.on;
  const focus = () => setTimeout(() => { if (field.current) field.current.focus(); }, 0);
  useEffect(() => { // "+ Command" was pressed: the cursor goes into the field once it can take it
    if (!wanted.current || off) return;
    wanted.current = false;
    focus();
  });
  const pick = entry => {
    setAnchor(null);
    change(entry.command.slice(0, COMMAND_MAX));
    focus();
  };
  const key = event => {
    if (event.key === 'Enter' && !composing(event) && (event.metaKey || event.ctrlKey || (!touch && !event.shiftKey))) { event.preventDefault(); event.stopPropagation(); run(); return; }
    if (event.key === 'Enter' || event.key === 'ArrowUp' || event.key === 'ArrowDown') event.stopPropagation(); // a new line, or the cursor moves in the field
  };
  return (
    <Box id="h5-start-command" sx={{ pl: '44px', pr: 2, py: 0.5 }}>
      <Box id="h5-start-command-body">
        <CommandField
          id="h5-start-command-input" disabled={off} value={value} minRows={1} placeholder={t('Start command (optional)')}
          title={t('Typed into the shell every time this session starts, then Enter. The terminal stays open.')}
          inputRef={field} onChange={event => change(event.target.value)} onKeyDown={key}
          sx={INLINE_FIELD_SX}
          slotProps={{
            htmlInput: { maxLength: COMMAND_MAX, autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false, 'aria-label': t('Start command (optional)') },
            input: recent.length ? {
              endAdornment: (
                <Button
                  id="h5-start-command-recent" size="small" disabled={off} onClick={event => setAnchor(event.currentTarget)}
                  aria-haspopup="menu" aria-expanded={anchor ? 'true' : 'false'} aria-controls={anchor ? 'h5-start-command-menu' : undefined}
                  sx={{ flex: '0 0 auto', minHeight: 28, py: 0, typography: 'caption', color: 'text.secondary', [TOUCH]: { minHeight: 44 } }}
                >
                  {t('Recent')}
                </Button>
              ),
            } : {},
          }}
        />
      </Box>
      {support.note ? <Typography id="h5-start-command-note" variant="caption" component="p" color="text.secondary">{support.note}</Typography> : null}
      <Menu id="h5-start-command-menu" anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} slotProps={{ paper: { sx: { maxWidth: 'min(360px, calc(100vw - 32px))' } } }}>
        {recent.map(entry => (
          <MenuItem key={entry.command} onClick={() => pick(entry)} title={entry.command} sx={{ fontFamily: 'monospace', typography: 'body2', [TOUCH]: { minHeight: 44 } }}>
            <span translate="no" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{commandPreview(entry.command)}</span>
          </MenuItem>
        ))}
      </Menu>
    </Box>
  );
}

// The field of the New session dialog: 32px (44px in touch input mode), a faint fill with a line under it, monospace.
const INLINE_FIELD_SX = theme => ({
  '& .MuiOutlinedInput-root': { minHeight: 32, py: '6px', px: 1, borderRadius: '4px 4px 0 0', bgcolor: alpha(theme.palette.common.black, 0.24), fontSize: 12, lineHeight: '20px', fontFamily: 'monospace', [TOUCH]: { minHeight: 44 } },
  '& .MuiOutlinedInput-input': { p: 0 },
  '& .MuiInputAdornment-root, & .MuiOutlinedInput-root > button': { alignSelf: 'center', my: '-6px' },
  '& .MuiOutlinedInput-notchedOutline, & .MuiOutlinedInput-root:hover .MuiOutlinedInput-notchedOutline': { border: 0, borderBottom: `1px solid ${theme.palette.divider}` },
  '& .MuiOutlinedInput-root.Mui-focused .MuiOutlinedInput-notchedOutline': { borderWidth: '0 0 1px', borderColor: theme.palette.primary.main },
});

function CommandField({ helper, ...props }) {
  return (
    <TextField
      name="command" size="small" fullWidth multiline minRows={2} maxRows={6}
      placeholder={t('Command')} helperText={helper ? t(helper) : undefined}
      slotProps={{ htmlInput: { maxLength: COMMAND_MAX, autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false, 'aria-label': t('Command to run when it starts') } }}
      sx={{ '& textarea': { fontFamily: 'monospace' }, mt: 1 }}
      {...props}
    />
  );
}

export function StartCommandDialog({ state, ui }) {
  const url = state.startCommandDialog;
  const close = () => ui.set({ startCommandDialog: null });
  return <Held value={url}>{(shown, held) => <EditStartCommand key={shown} url={shown} close={close} held={held} />}</Held>;
}

function EditStartCommand({ url, close, held }) {
  const [stored, setStored] = useState(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = useRef(null);
  useEffect(() => {
    let active = true;
    api('GET', `${url}/start-command`).then(({ command }) => {
      if (!active) return;
      setStored(command);
      setValue(command);
    }).catch(failure => { if (active) setError(errorText(failure)); });
    return () => { active = false; };
  }, [url]);
  useEffect(() => { if (stored !== null) field.current?.focus(); }, [stored]);

  const save = async command => {
    if (stored === null || busy) return;
    setBusy(true);
    setError('');
    try {
      await api('PATCH', url, { start_command: command });
      close();
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  };
  const dismiss = () => { if (!busy) close(); };
  return (
    <Dialog id="h5-edit-start-command" {...held} onClose={dismiss} fullWidth maxWidth="xs" aria-labelledby="h5-edit-start-command-title"
      sx={{ bottom: 'auto', height: 'var(--h5-height, 100%)' }}
      slotProps={{ ...held.slotProps, paper: { component: 'form', onSubmit: event => { event.preventDefault(); void save(value); } } }}>
      <DialogTitle id="h5-edit-start-command-title">{t('Start command')}</DialogTitle>
      <DialogContent>
        <CommandField id="h5-edit-start-command-input" inputRef={field} disabled={stored === null || busy} value={value}
          onChange={event => setValue(event.target.value)}
          helper="Typed into the shell every time this session starts, then Enter." />
        {error ? <DialogError>{error}</DialogError> : null}
      </DialogContent>
      <DialogActions>
        {stored ? <Button type="button" color="error" disabled={busy} onClick={() => save('')} sx={{ minHeight: 44, mr: 'auto' }}>{t('Remove')}</Button> : null}
        <Button type="button" disabled={busy} onClick={dismiss} sx={{ minHeight: 44 }}>{t('Cancel')}</Button>
        <Button type="submit" variant="contained" disabled={stored === null || busy} sx={{ minHeight: 44 }}>{t('Save')}</Button>
      </DialogActions>
    </Dialog>
  );
}
