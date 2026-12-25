import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { api, confirmAsk, t } from './common.jsx';
import { Feedback, Hint, failure, useFeedback } from './Form.jsx';
import { AddRow, NoteRow, RowAnchor, SubHead, ThingRow } from './SettingRows.jsx';
import { dense } from './theme.mjs';

// "Let other clients connect to this one", rows of "One-way connections" in Settings → Connection details (Engines.jsx):
// this machine's connect address, the pairing codes (POST /api/remote-tokens/pairing, valid for 10 minutes, single use) and the engine tokens made
// with them (GET /api/remote-tokens, revoke with DELETE /api/remote-tokens/:id). It is one-way: the other client sees this one, not the other way round.
// The list is read each time the group opens (`opened` goes up).
export function RemoteAccessSection({ opened }) {
  const [tokens, setTokens] = useState([]);
  const [code, setCode] = useState('');
  const [copyLabel, setCopyLabel] = useState('Copy');
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
  const codeNode = useRef(null);
  const load = async () => {
    try { setTokens(await api('GET', '/api/remote-tokens')); say(''); }
    catch (error) { say(failure(error), true); }
  };
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  const revoke = async token => {
    if (!await confirmAsk({ title: t('Revoke this pairing?'), body: [{ raw: token.name }, t('Once revoked, remote connections using it stop working immediately.')], confirmLabel: t('Revoke'), destructive: true })) return;
    try { await api('DELETE', `/api/remote-tokens/${token.id}`); await load(); }
    catch (error) { say(failure(error), true); }
  };
  const create = async () => {
    setBusy(true);
    try {
      const created = await api('POST', '/api/remote-tokens/pairing', {});
      setCode(created.code);
      setCopyLabel('Copy');
      say('Pairing code created. Valid for 10 minutes, single use.');
    } catch (error) { say(failure(error), true); }
    finally { setBusy(false); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setCopyLabel('Copied'); }
    catch {
      const range = document.createRange();
      range.selectNodeContents(codeNode.current);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      setCopyLabel('Press and hold to copy');
    }
  };
  return (
    <RowAnchor sec="remote">
      <SubHead id="h5-sec-remote-title">{t('Let other clients connect to this one')}</SubHead>
      <NoteRow>
        <Hint>{t('Another client can add this one as a remote engine and reach its tasks, files and terminals: there, open Settings → Connection details → “Connect a remote engine” and enter this address and a pairing code.')}</Hint>
        <Hint>{t('Connect address:')} <code id="h5-remote-origin">{location.origin}</code></Hint>
      </NoteRow>
      <Box id="h5-token-list" className="h5-token-list" role="list">
        {tokens.length ? tokens.map(token => (
          <ThingRow
            key={token.id} role="listitem" className="h5-token-row" name={token.name} desc={`${token.token_prefix}… · ${token.scopes}`} descProps={{ translate: 'no' }}
            actions={<Button className="h5-token-revoke" color="error" onClick={() => void revoke(token)} sx={dense({ minHeight: 28, paddingTop: 0, paddingBottom: 0 })}>{t('Revoke')}</Button>}
          />
        )) : <NoteRow><Hint>{t('No tokens created yet')}</Hint></NoteRow>}
      </Box>
      <AddRow id="h5-token-create" title={t('Generate pairing code')} desc={t('Valid for 10 minutes, single use.')} disabled={busy} onClick={() => void create()} />
      {code ? (
        <NoteRow>
          <Box id="h5-token-created" className="h5-token-created" sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
            <Typography component="code" variant="h6" id="h5-token-code" ref={codeNode} sx={{ fontFamily: 'monospace', letterSpacing: 1, overflowWrap: 'anywhere', userSelect: 'all', minWidth: 0 }}>{code}</Typography>
            <Button id="h5-token-copy" onClick={() => void copy()} sx={{ flexShrink: 0, ...dense({ minHeight: 28, paddingTop: 0, paddingBottom: 0 }) }}>{t(copyLabel)}</Button>
          </Box>
        </NoteRow>
      ) : <span id="h5-token-created" hidden />}
      {feedback.message ? <NoteRow><Feedback id="h5-remote-feedback" feedback={feedback} /></NoteRow> : null}
    </RowAnchor>
  );
}
