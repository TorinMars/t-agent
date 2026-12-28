// Rewind (docs/design/claude-chat-history.md): the list of the person's messages, and the question for one of them: what
// goes back (the conversation, the files, or both), with the files that will change before it is done.
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import { t, tfill, keep } from '../common.jsx';
import { TOUCH } from '../theme.mjs';
import { clockTime, relativePath } from './chat-format.mjs';
import { ChatAsk, NOTE, RadioRow } from './ChatAsk.jsx';
import { countOf, countsFrom, messagesToRewind } from './history-model.mjs';

const ELLIPSIS = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const lang = () => (window.I18n && window.I18n.get() === 'zh' ? 'zh' : 'en');
const filesNote = count => (count === 1 ? t('1 file') : count ? tfill('{1} files', count) : t('no edits'));

export function RewindPicker({ chat, sheet, more, onPick, onClose }) {
  const list = messagesToRewind(chat);
  return (
    <ChatAsk sheet={sheet} className="h5-chat-rewind-pick" title={t('Rewind')} onClose={onClose} actions={<Button onClick={onClose}>{t('Cancel')}</Button>}>
      <Box sx={NOTE}>{t('Go back to just before one of your messages.')}</Box>
      <Box sx={{ mx: -2 }}>
        {list.map(message => (
          <ButtonBase key={message.id} className="h5-chat-pick" data-id={message.id} onClick={() => onPick(message.id)}
            sx={{ display: 'flex', gap: 1.5, alignItems: 'center', width: '100%', minHeight: 32, px: 2, textAlign: 'left', typography: 'body2', [TOUCH]: { minHeight: 44 } }}>
            <Box component="span" translate="no" sx={{ fontSize: 11, color: 'text.disabled', flex: '0 0 auto' }}>{clockTime(message.at, lang())}</Box>
            <Box component="span" translate="no" sx={{ flex: '1 1 auto', ...ELLIPSIS }}>{message.text || t('(an image)')}</Box>
            <Box component="span" sx={{ fontSize: 11, color: 'text.disabled', flex: '0 0 auto' }}>{filesNote(message.files)}</Box>
          </ButtonBase>
        ))}
        {!list.length ? <Box sx={{ ...NOTE, px: 2 }}>{t('There is no message to go back to yet.')}</Box> : null}
        {more ? <Button size="small" onClick={more} sx={{ mx: 1 }}>{t('Earlier messages')}</Button> : null}
      </Box>
    </ChatAsk>
  );
}

// `preview(id)`: what a rewind would do. `run(mode, text)` rewinds; `fork(id, text)` copies instead.
export function RewindDialog({ chat, message, sheet, cwd, preview, run, fork, onClose }) {
  const [found, setFound] = useState(null);
  const [failed, setFailed] = useState('');
  const [mode, setMode] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    preview(message.id).then(answer => { if (alive) setFound(answer); }, error => { if (alive) setFailed(error.message); });
    return () => { alive = false; };
  }, [message.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const files = found && found.files;
  const talk = Boolean(found && found.conversation.ok);
  const has = Boolean(files && files.ok && files.total);
  // "Conversation and files" when Claude changed files, else what can be done.
  const chosen = !found ? '' : mode || (talk ? (has ? 'both' : 'conversation') : has ? 'files' : '');
  const counts = countsFrom(chat, message.id);
  const act = async () => {
    setBusy(true);
    try { await run(chosen, message); onClose(); } catch { setBusy(false); }
  };
  const option = (value, label, note, off) => <RadioRow value={value} checked={chosen === value} disabled={!found || off} label={t(label)} note={note} onChange={() => setMode(value)} />;
  return (
    <ChatAsk sheet={sheet} className="h5-chat-rewind" title={t('Rewind to before this message')} onClose={onClose}
      actions={(
        <>
          {fork && talk ? <Button className="h5-chat-fork-instead" disabled={busy} onClick={() => { onClose(); fork(message); }} sx={{ mr: 'auto' }}>{t('Fork instead')}</Button> : null}
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button className="h5-chat-rewind-go" variant="contained" color={chosen === 'conversation' ? 'primary' : 'error'} disabled={!chosen || busy} onClick={() => { void act(); }}>{t('Rewind')}</Button>
        </>
      )}>
      <Box translate="no" sx={{ borderLeft: 2, borderColor: 'divider', pl: 1.25, mb: 1, color: 'text.secondary', typography: 'body2', ...ELLIPSIS }}>{message.text || t('(an image)')}</Box>
      {option('both', 'Conversation and files', null, !(talk && has))}
      {option('conversation', 'Conversation only', null, !talk)}
      {option('files', 'Files only', has ? filesNote(files.total) : null, !has)}
      {!found && !failed ? <Box role="status" sx={NOTE}>{t('Loading…')}</Box> : null}
      {failed ? <Box role="alert" sx={{ ...NOTE, color: 'error.main' }}>{t(failed)}</Box> : null}
      {found && !talk ? <Box sx={{ ...NOTE, color: 'warning.main' }}>{t(found.conversation.message)}</Box> : null}
      {found && (chosen === 'both' || chosen === 'files') ? (
        <>
          <Box className="h5-chat-rewind-files" translate="no" sx={{ borderTop: 1, borderColor: 'divider', mt: 1, pt: 0.75, mb: 0.5, typography: 'chatMono' }}>
            {files.list.map(path => {
              const count = countOf(counts, path);
              return (
                <Box key={path} sx={{ display: 'flex', gap: 1, minHeight: 20 }}>
                  <Box component="span" title={keep(path)} sx={{ flex: '1 1 auto', ...ELLIPSIS }}>{relativePath(path, cwd)}</Box>
                  {/* What Claude added goes, what it removed comes back. */}
                  {count && count.plus ? <Box component="span" sx={{ color: 'error.main' }}>{`\u2212${count.plus}`}</Box> : null}
                  {count && count.minus ? <Box component="span" sx={{ color: 'success.main' }}>{`+${count.minus}`}</Box> : null}
                </Box>
              );
            })}
            {files.total > files.list.length ? <Box sx={{ color: 'text.disabled' }}>{tfill('{1} more files', files.total - files.list.length)}</Box> : null}
          </Box>
          <Box sx={{ ...NOTE, color: 'warning.main' }}>{t('These files go back as they were, also changes you made in them since. This cannot be undone.')}</Box>
          <Box sx={NOTE}>{t('Changes made by commands (for example npm install) stay.')}</Box>
        </>
      ) : null}
      {found && chosen === 'conversation' ? (
        <>
          <Box sx={NOTE}>{t(!files.ok ? 'No file history for this message: it was sent before file history was on.' : !files.total ? 'Claude edited no files after this message.' : 'Files stay as they are now.')}</Box>
          <Box sx={NOTE}>{t('The message goes back into the input box.')}</Box>
        </>
      ) : null}
    </ChatAsk>
  );
}
