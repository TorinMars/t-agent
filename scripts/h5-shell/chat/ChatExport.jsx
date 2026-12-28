// Export of a chat (docs/design/claude-chat-history.md): Markdown or JSON from the server, copied, downloaded, or on a
// phone shared as a file.
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Switch from '@mui/material/Switch';
import { t } from '../common.jsx';
import { TOUCH } from '../theme.mjs';
import { ChatAsk, NOTE, RadioRow } from './ChatAsk.jsx';

// A download of what was fetched.
function save(file) {
  const url = URL.createObjectURL(file);
  const link = Object.assign(document.createElement('a'), { href: url, download: file.name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function ChatExport({ sheet, phone, load, copy, onClose }) {
  const [format, setFormat] = useState('md');
  const [thinking, setThinking] = useState(false);
  // Fetched as soon as the choice stands: a share and a copy have to run inside the tap.
  const [file, setFile] = useState(null);
  const [failed, setFailed] = useState('');
  useEffect(() => {
    let alive = true;
    setFile(null);
    setFailed('');
    load(format, thinking).then(made => { if (alive) setFile(made); }, error => { if (alive) setFailed(error.message); });
    return () => { alive = false; };
  }, [format, thinking]); // eslint-disable-line react-hooks/exhaustive-deps
  const shares = phone && typeof navigator.share === 'function' && Boolean(file) && Boolean(navigator.canShare && navigator.canShare({ files: [file] }));
  const send = () => {
    if (shares) navigator.share({ files: [file] }).catch(error => { if (error.name !== 'AbortError') save(file); });
    else save(file);
    onClose();
  };
  return (
    <ChatAsk sheet={sheet} className="h5-chat-export" title={t('Export chat')} onClose={onClose}
      actions={(
        <>
          <Button className="h5-chat-export-copy" disabled={!file} onClick={() => { void file.text().then(copy); onClose(); }} sx={{ mr: 'auto' }}>{t('Copy')}</Button>
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button className="h5-chat-export-go" variant="contained" disabled={!file} onClick={send}>{t(shares ? 'Share file' : 'Download')}</Button>
        </>
      )}>
      <RadioRow value="md" checked={format === 'md'} label={t('Markdown')} note={t('to read and share')} onChange={() => setFormat('md')} />
      <RadioRow value="json" checked={format === 'json'} label="JSON" note={t('every message, for tools')} onChange={() => setFormat('json')} />
      <ButtonBase className="h5-chat-export-thinking" role="switch" aria-checked={thinking} onClick={() => setThinking(on => !on)}
        sx={{ display: 'flex', width: '100%', justifyContent: 'space-between', minHeight: 40, typography: 'body2', textAlign: 'left', borderRadius: 1, [TOUCH]: { minHeight: 48 } }}>
        <span>{t('Include thinking')}</span>
        <Switch checked={thinking} edge="end" sx={{ pointerEvents: 'none' }} slotProps={{ input: { tabIndex: -1, 'aria-hidden': true } }} />
      </ButtonBase>
      <Box sx={NOTE}>{t('The whole chat. Secrets are masked; attached images and documents are left out. File paths stay.')}</Box>
      {failed ? <Box role="alert" sx={{ ...NOTE, color: 'error.main' }}>{t(failed)}</Box> : null}
    </ChatAsk>
  );
}
