import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import { api, confirmAsk, errorText, t } from './common.jsx';
import { Actions, Feedback, Field, Hint, MinorHeading, Section, SwitchRow, useFeedback } from './Form.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';

// "Skip splash ads and pop-ups: rules", the rule card of the Android app part of Settings → Info (`#h5-sec-skip-rules`; "Rule files" in docs/design/android-app.md).
// The rules are shared by every linked engine (scope "shared"), kept on the engine of this page and fetched by the Android app, which keeps a copy.
//   GET    /api/android-app/skip-rules?summary=1      the sets, the built-in switch, the apps where skipping is off
//   POST   /api/android-app/skip-rules/import         { content, file_name } | { url } | { content, converted: { url, summary } }
//   POST   /api/android-app/skip-rules/convert        { content, file_name } | { url } -> { rules, summary }; stores nothing
//   PATCH  /sets/:id, DELETE /sets/:id, POST /sets/:id/refresh, GET /sets/:id/export, PATCH /builtin, PATCH /off-apps
// A rule file's own text (names, addresses, file names, package names) is shown as it is; the headings and the messages are translated.
const BASE = '/api/android-app/skip-rules';
const FILE_LIMIT = 1024 * 1024;

// Why a rule of a LiTiaotiao file was not converted (the codes of lib/skip-rules-litiaotiao.js).
const REASONS = {
  BAD_RULE: 'not a rule',
  EMPTY_TRIGGER: 'no trigger text',
  TOO_MANY_TRIGGERS: 'too many triggers',
  EMPTY_ACTION: 'no action',
  TEXT_TOO_LONG: 'a text is too long',
  BROKEN_VALUE: 'the entry of the app could not be read',
  BAD_HASH: 'the app number is not valid',
};
export const reasonText = code => t(REASONS[code] || 'not valid');

// The lines of the summary of a LiTiaotiao conversion: what was converted, skipped (with the app, the number and the reason), repaired and ignored.
export function summaryLines(summary) {
  if (!summary || typeof summary !== 'object') return [];
  const lines = [t(`Apps: ${summary.apps || 0}`), t(`Rules converted: ${summary.rules_converted || 0}`)];
  const skipped = Number(summary.skipped_total) || 0;
  if (skipped) lines.push(t(`Rules skipped: ${skipped}`));
  for (const item of Array.isArray(summary.rules_skipped) ? summary.rules_skipped : []) lines.push(`  ${t('app')} #${item.app_hash}, ${t('rule')} ${Number(item.index) + 1}: ${reasonText(item.reason)}`);
  if (skipped > (Array.isArray(summary.rules_skipped) ? summary.rules_skipped.length : 0)) lines.push(`  ${t('and more')}`);
  for (const item of Array.isArray(summary.apps_skipped) ? summary.apps_skipped : []) lines.push(`${t('App skipped')}: #${item.app_hash}: ${reasonText(item.reason)}`);
  if (Number(summary.repaired)) lines.push(t(`Entries repaired: ${summary.repaired}`));
  const flags = summary.ignored_flags && typeof summary.ignored_flags === 'object' ? Object.entries(summary.ignored_flags) : [];
  if (flags.length) lines.push(`${t('Settings that were ignored')}: ${flags.map(([name, count]) => `${name} (${count})`).join(', ')}`);
  if (Number(summary.ignored_rule_keys)) lines.push(t(`Other rule fields ignored: ${summary.ignored_rule_keys}`));
  return lines;
}

function Summary({ id, summary }) {
  const lines = summaryLines(summary);
  if (!lines.length) return null;
  return <Typography id={id} component="pre" variant="body2" className="h5-skip-summary" sx={{ m: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: 'inherit' }}>{lines.join('\n')}</Typography>;
}

// One error of a refused file: "Rule 3, window_s: This value is out of range" (the server's English message names the rule and the field). The parts are
// translated one by one, since a whole sentence would meet the dictionary's general templates ("{1} is out of range").
export function errorLine(error) {
  const message = String((error && error.message) || '');
  const match = /^Rule (\d+)(?:, ([^:]+))?: (.*)$/s.exec(message);
  if (!match) return t(message);
  return `${t(`Rule ${match[1]}`)}${match[2] ? `, ${match[2]}` : ''}: ${t(match[3])}`;
}

// The errors of a refused file, one per line, with the number of the rule (the server's message names it).
function ErrorList({ errors }) {
  if (!errors.length) return null;
  return (
    <Box id="h5-skip-rules-errors" role="alert" sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
      {errors.map((error, index) => <Typography key={index} className="h5-skip-rules-error" variant="body2" color="error" sx={{ overflowWrap: 'anywhere' }}>{errorLine(error)}</Typography>)}
    </Box>
  );
}

const sourceText = source => {
  if (!source) return '';
  if (source.type === 'url') return source.url || '';
  return source.file_name || t('A file');
};

const whenText = ms => {
  const at = Number(ms);
  if (!at) return '';
  try { return new Date(at).toLocaleString(); } catch { return ''; }
};

function readFile(file) {
  if (file.size > FILE_LIMIT) return Promise.reject(Object.assign(new Error('TOO_LARGE'), { data: { message: 'The rule file is larger than 1 MB' } }));
  return file.text();
}

// A file or an address: the one box of the import dialog and of the Convert dialog.
function SourceDialog({ id, title, hint, action, busy, errors, feedback, onClose, onChoose, onAddress }) {
  const [address, setAddress] = useState('');
  const input = useRef(null);
  return (
    <Dialog open fullWidth maxWidth="sm" onClose={busy ? undefined : onClose} aria-labelledby={`${id}-title`}>
      <DialogTitle id={`${id}-title`}>{t(title)}</DialogTitle>
      <DialogContent>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 0.5 }}>
          <Hint>{t(hint)}</Hint>
          <Box>
            <Button id={`${id}-file`} variant="outlined" disabled={busy} onClick={() => input.current && input.current.click()}>{t('Choose a file')}</Button>
            <input
              ref={input} id={`${id}-file-input`} type="file" accept=".json,application/json,text/plain" hidden
              onChange={event => { const file = event.target.files && event.target.files[0]; event.target.value = ''; if (file) onChoose(file); }}
            />
          </Box>
          <Field id={`${id}-url`} label="Or an https address" value={address} onChange={event => setAddress(event.target.value)} disabled={busy} htmlInput={{ inputMode: 'url' }} />
          <ErrorList errors={errors} />
          <Feedback id={`${id}-feedback`} feedback={feedback} />
        </Box>
      </DialogContent>
      <DialogActions>
        <Button id={`${id}-cancel`} onClick={onClose} disabled={busy}>{t('Cancel')}</Button>
        <Button id={`${id}-go`} variant="contained" disabled={busy || !address.trim()} onClick={() => onAddress(address.trim())}>{t(action)}</Button>
      </DialogActions>
    </Dialog>
  );
}

// The answer of the converter: its summary and the three ways on.
function ConvertedDialog({ result, busy, onClose, onDownload, onImport }) {
  return (
    <Dialog open fullWidth maxWidth="sm" onClose={busy ? undefined : onClose} aria-labelledby="h5-skip-converted-title">
      <DialogTitle id="h5-skip-converted-title">{t('Converted rules')}</DialogTitle>
      <DialogContent dividers>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          <Typography variant="body2" translate="no" sx={{ overflowWrap: 'anywhere' }}>{result.name}</Typography>
          <Summary id="h5-skip-converted-summary" summary={result.summary} />
        </Box>
      </DialogContent>
      <DialogActions>
        <Button id="h5-skip-converted-cancel" onClick={onClose} disabled={busy}>{t('Cancel')}</Button>
        <Button id="h5-skip-converted-download" onClick={onDownload} disabled={busy}>{t('Download')}</Button>
        <Button id="h5-skip-converted-import" variant="contained" onClick={onImport} disabled={busy}>{t('Import these rules')}</Button>
      </DialogActions>
    </Dialog>
  );
}

function SetRow({ item, busy, onToggle, onUpdate, onDelete }) {
  const url = item.source && item.source.type === 'url';
  return (
    <Box className="h5-skip-set" data-set={item.id} sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }}>
      <SwitchRow
        className="h5-skip-set-switch" inputClassName="h5-skip-set-enabled" inputLabel={`${item.name}`} checked={item.enabled} disabled={busy}
        label={<Box component="span" translate="no">{item.name}</Box>}
        secondary={t(`${item.rule_count} rules (${item.kinds ? item.kinds.splash : 0} splash, ${item.kinds ? item.kinds.popup : 0} pop-up)`)}
        onChange={checked => onToggle(item, checked)}
      />
      <Typography variant="caption" color="text.secondary" className="h5-skip-set-source" translate="no" sx={{ overflowWrap: 'anywhere' }}>{sourceText(item.source)}</Typography>
      {item.last_update ? <Typography variant="caption" color="text.secondary">{t('Updated')}: {whenText(item.last_update)}</Typography> : null}
      {item.last_error ? <Typography variant="caption" color="error" className="h5-skip-set-error" sx={{ overflowWrap: 'anywhere' }}>{t('Last update failed')}: {t(item.last_error)}</Typography> : null}
      {item.source && item.source.format === 'litiaotiao' ? <Summary id={`h5-skip-set-summary-${item.id}`} summary={item.summary} /> : null}
      <Actions sx={{ justifyContent: 'flex-start' }}>
        {url ? <Button className="h5-skip-set-update" size="small" disabled={busy} onClick={() => onUpdate(item)}>{t('Update')}</Button> : null}
        <Button className="h5-skip-set-export" size="small" component="a" href={`${BASE}/sets/${encodeURIComponent(item.id)}/export`} download="t-agent-skip-rules.json">{t('Export')}</Button>
        <Button className="h5-skip-set-delete" size="small" color="error" disabled={busy} onClick={() => onDelete(item)}>{t('Delete')}</Button>
      </Actions>
    </Box>
  );
}

export function SkipRulesSection({ opened }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState([]);
  const [dialog, setDialog] = useState(null); // 'import' | 'convert' | null
  const [converted, setConverted] = useState(null); // { rules, summary, name, url, fileName }
  const [summary, setSummary] = useState(null); // the summary of the last import that converted a LiTiaotiao file
  const [offApp, setOffApp] = useState('');
  const [feedback, say] = useFeedback();
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const load = async () => {
    try { const answer = await api('GET', `${BASE}?summary=1`); if (live.current) setData(answer); }
    catch (error) { if (live.current) say(`${t('Failed')}: ${errorText(error)}`, true); }
  };
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- read each time the group is opened

  // One request: busy while it runs; a refused file lists its errors; anything else is a line of feedback.
  const run = async work => {
    setBusy(true);
    setErrors([]);
    say('');
    try { return await work(); } catch (error) {
      if (error && error.data && Array.isArray(error.data.errors) && error.data.errors.length) setErrors(error.data.errors);
      say(`${t('Failed')}: ${errorText(error)}`, true);
      return null;
    } finally { if (live.current) setBusy(false); }
  };

  const afterImport = answer => {
    const set = answer && answer.set;
    setDialog(null);
    setConverted(null);
    setSummary(set && set.source && set.source.format === 'litiaotiao' ? set.summary : null);
    say(set ? `${t('Imported')}: ${set.name}` : '');
    void load();
  };
  const importFile = file => run(async () => afterImport(await api('POST', `${BASE}/import`, { content: await readFile(file), file_name: file.name })));
  const importUrl = address => run(async () => afterImport(await api('POST', `${BASE}/import`, { url: address })));
  const convertFile = file => run(async () => {
    const answer = await api('POST', `${BASE}/convert`, { content: await readFile(file), file_name: file.name });
    setDialog(null);
    setConverted({ rules: answer.rules, summary: answer.summary, name: (answer.rules && answer.rules.name) || file.name, url: '', fileName: file.name });
  });
  const convertUrl = address => run(async () => {
    const answer = await api('POST', `${BASE}/convert`, { url: address });
    setDialog(null);
    setConverted({ rules: answer.rules, summary: answer.summary, name: (answer.rules && answer.rules.name) || address, url: address, fileName: '' });
  });
  const downloadConverted = () => {
    const blob = new Blob([`${JSON.stringify(converted.rules, null, 2)}\n`], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 't-agent-skip-rules.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  const importConverted = () => run(async () => afterImport(await api('POST', `${BASE}/import`, {
    content: JSON.stringify(converted.rules), file_name: converted.fileName, converted: { url: converted.url, summary: converted.summary },
  })));

  const toggle = (item, enabled) => run(async () => { await api('PATCH', `${BASE}/sets/${encodeURIComponent(item.id)}`, { enabled }); await load(); });
  const update = item => run(async () => { await api('POST', `${BASE}/sets/${encodeURIComponent(item.id)}/refresh`); say('Updated'); await load(); });
  const updateAll = () => run(async () => {
    const urls = sets.filter(item => item.source && item.source.type === 'url');
    let failed = 0;
    for (const item of urls) { try { await api('POST', `${BASE}/sets/${encodeURIComponent(item.id)}/refresh`); } catch { failed += 1; } }
    await load();
    if (failed) throw Object.assign(new Error('REFRESH_FAILED'), { data: { message: `${failed} of the rule sets could not be updated. See the sets for the reason.` } });
    say(urls.length ? 'Updated' : 'No rule set comes from an address.');
  });
  const remove = async item => {
    if (!await confirmAsk({ title: t('Delete this rule set on every device?'), body: [{ raw: item.name }, t('The rules of this set stop working on every linked device.')], confirmLabel: t('Delete'), destructive: true })) return;
    await run(async () => { await api('DELETE', `${BASE}/sets/${encodeURIComponent(item.id)}`); say('Deleted'); await load(); });
  };
  const builtin = enabled => run(async () => { await api('PATCH', `${BASE}/builtin`, { enabled }); await load(); });
  const changeOff = body => run(async () => { await api('PATCH', `${BASE}/off-apps`, body); await load(); });
  const addOff = () => {
    const name = offApp.trim();
    if (!name) return;
    setOffApp('');
    void changeOff({ add: [name] });
  };

  const sets = data && Array.isArray(data.sets) ? data.sets : [];
  const off = data && Array.isArray(data.off_apps) ? data.off_apps : [];
  return (
    <Section id="skip-rules" title="Skip ads: rules" aside={<ScopeLabel id="android-skip-rules" scope="shared" />}>
      <Hint>{t('Rules that tell the Android app which Skip buttons and pop-ups to tap. The built-in rules know the usual Skip words. Import a rule file or a web address to add more. A rule file made for the LiTiaotiao app can be imported too: it is converted. Shared by your linked devices; each phone keeps its own counts.')}</Hint>
      <Box id="h5-skip-rules" aria-busy={data ? 'false' : 'true'} sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {!data ? <Hint id="h5-skip-rules-loading">{t('Loading…')}</Hint> : (
          <>
            <SwitchRow
              id="h5-skip-builtin" inputId="h5-skip-builtin-enabled" checked={Boolean(data.builtin && data.builtin.enabled)} disabled={busy}
              label={t('Built-in rules')} secondary={t('Taps Skip on the opening ad of an app, in the first seconds after it opens.')} onChange={builtin}
            />
            {sets.length ? sets.map(item => <SetRow key={item.id} item={item} busy={busy} onToggle={toggle} onUpdate={update} onDelete={remove} />) : <Hint id="h5-skip-rules-empty">{t('No rule files imported yet.')}</Hint>}
          </>
        )}
      </Box>
      <Actions sx={{ justifyContent: 'flex-start' }}>
        <Button id="h5-skip-import" variant="outlined" disabled={busy || !data} onClick={() => setDialog('import')}>{t('Import')}</Button>
        <Button id="h5-skip-convert" variant="outlined" disabled={busy || !data} onClick={() => setDialog('convert')}>{t('Convert a LiTiaotiao file')}</Button>
        <Button id="h5-skip-update-all" disabled={busy || !sets.some(item => item.source && item.source.type === 'url')} onClick={() => void updateAll()}>{t('Update now')}</Button>
      </Actions>
      {dialog ? null : <ErrorList errors={errors} />}
      {summary ? (
        <Box id="h5-skip-import-summary" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          <MinorHeading>{t('Converted from a LiTiaotiao file')}</MinorHeading>
          <Summary id="h5-skip-import-summary-lines" summary={summary} />
        </Box>
      ) : null}
      {dialog ? <p id="h5-skip-rules-feedback" hidden /> : <Feedback id="h5-skip-rules-feedback" feedback={feedback} />}
      <MinorHeading id="h5-skip-off-title">{t('Apps where skipping is off')}</MinorHeading>
      <Hint>{t('The package names of apps the Android app never acts in. The app list on the phone has a switch for each app it acted in.')}</Hint>
      <Box id="h5-skip-off" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
        {off.length ? off.map(name => (
          <Box key={name} className="h5-skip-off-app" data-app={name} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, minWidth: 0 }}>
            <Typography variant="body2" translate="no" sx={{ overflowWrap: 'anywhere', fontFamily: 'monospace' }}>{name}</Typography>
            <Button className="h5-skip-off-remove" size="small" disabled={busy} onClick={() => void changeOff({ remove: [name] })} aria-label={`${t('Remove')} ${name}`}>{t('Remove')}</Button>
          </Box>
        )) : (data ? <Hint id="h5-skip-off-empty">{t('Skipping is on in every app.')}</Hint> : null)}
      </Box>
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
        <Field id="h5-skip-off-add" label="Package name, for example com.example.app" value={offApp} onChange={event => setOffApp(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') addOff(); }} />
        <Button id="h5-skip-off-add-button" variant="outlined" disabled={busy || !offApp.trim()} onClick={addOff} sx={{ flexShrink: 0, mt: 0.25 }}>{t('Add')}</Button>
      </Box>
      {dialog === 'import' ? (
        <SourceDialog
          id="h5-skip-import-dialog" title="Import rules" action="Import" busy={busy} errors={errors} feedback={feedback} onClose={() => { setDialog(null); setErrors([]); }}
          hint="Choose a rule file, or give the address of one. Our own format and the LiTiaotiao format both work. The file may be 1 MB at most."
          onChoose={file => void importFile(file)} onAddress={address => void importUrl(address)}
        />
      ) : null}
      {dialog === 'convert' ? (
        <SourceDialog
          id="h5-skip-convert-dialog" title="Convert a LiTiaotiao file" action="Convert" busy={busy} errors={errors} feedback={feedback} onClose={() => { setDialog(null); setErrors([]); }}
          hint="Choose a LiTiaotiao rule file, or give the address of its raw JSON. Nothing is imported yet: you see what was converted and choose what to do with it."
          onChoose={file => void convertFile(file)} onAddress={address => void convertUrl(address)}
        />
      ) : null}
      {converted ? <ConvertedDialog result={converted} busy={busy} onClose={() => setConverted(null)} onDownload={downloadConverted} onImport={() => void importConverted()} /> : null}
    </Section>
  );
}
