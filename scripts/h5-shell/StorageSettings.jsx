import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { api, confirmAsk, t, tfill } from './common.jsx';
import { Icon } from './Icons.jsx';
import { TEST_SUCCESS, probeCors, stepText } from './oss-test.mjs';
import { Feedback, Field, Hint, SharedFrom, SwitchRow, failure, removedText, useFeedback, useOnOpen, useUnsavedGuard } from './Form.jsx';
import { ScopeLabel, SyncNote, useSyncAfterSave } from './ScopeLabel.jsx';
import { SharedLock, useSettingsTab } from './DeviceTarget.jsx';
import { FieldGrid, FormActions, FormColumn, HowItWorks, RowAnchor, RowNotes, RowState, SettingRow, SwitchSettingRow } from './SettingRows.jsx';
import { storageState, storageSummary } from './keys-rows.mjs';

// The cloud storage of the Settings page ("Two services side by side" in docs/design/upload-oss.md): the rows Tencent Cloud COS and Alibaba Cloud OSS,
// each of which opens its form, and the tcli switch, in "Keys and storage". Both rows read `GET /api/oss/config` (both services and the upload choice)
// through one store, so the switch "Use for image and file upload" of one form turns the other's off at once.
// The two storage services of "Image and file upload", each with its own row: Alibaba Cloud OSS and Tencent Cloud COS, both kept side by side, one of
// them (or none) used for upload ("Two services side by side" in docs/design/upload-oss.md). The fields are the same; their labels follow the service.
// `accessKeyId` holds a COS SecretId, `accessKeySecret` a SecretKey. The ids of the OSS card are `h5-oss-*`, those of the COS card `h5-cos-*`.
const OSS_SERVICES = {
  oss: {
    title: 'Alibaba Cloud OSS', prefix: 'oss',
    examples: { region: 'oss-cn-hangzhou', bucket: 'images' },
    labels: { region: 'Region', bucket: 'Bucket', accessKeyId: 'AccessKey ID', accessKeySecret: 'AccessKey Secret' },
    hint: 'Links are private and valid for 24 hours; the public address is only for buckets that allow public reads. Images up to 10 MiB open in the browser; other files up to 100 MiB download under their own name. Files go from the browser straight to OSS, so the bucket needs a CORS rule that allows POST from this page’s address. If the bucket has hotlink protection (a Referer whitelist), add this page’s address to it as well.',
  },
  cos: {
    title: 'Tencent Cloud COS', prefix: 'cos',
    examples: { region: 'ap-guangzhou', bucket: 'images-1250000000' },
    labels: { region: 'Region', bucket: 'Bucket (name-APPID)', accessKeyId: 'SecretId', accessKeySecret: 'SecretKey' },
    hint: 'Links are private and valid for 24 hours; the public address is only for buckets that allow public reads. Images up to 10 MiB open in the browser; other files up to 100 MiB download under their own name. Files go from the browser straight to COS, so the bucket needs a CORS rule that allows POST, with all headers, from this page’s address. If the bucket has hotlink protection (a Referer whitelist), add this page’s address to it as well. Use the SecretId and SecretKey of a sub-account that may read, write and delete objects in this bucket.',
  },
};
const OSS_FIELDS = [
  ['region'], ['bucket'], ['accessKeyId'], ['accessKeySecret'], ['prefix', 'Object path prefix'], ['publicBaseUrl', 'Public HTTPS address (optional)'],
];
// Every label stays raised over its field, as the labels of the other key cards do; an example of what to type is the placeholder, not the label.
const RAISED = { inputLabel: { shrink: true, style: { pointerEvents: 'none' } } }; // a tap where a long raised label lies over the field reaches the field
const EXAMPLES = { prefix: 'terminal-images/', publicBaseUrl: 'https://files.example.com' };
const EMPTY_OSS_FORM = { region: '', bucket: '', accessKeyId: '', accessKeySecret: '', prefix: '', publicBaseUrl: '' };
// What GET /api/oss/config says about both services. A server of an older version answers one service in flat fields; that is the setting of its provider.
function ossServices(config) {
  const empty = { ...EMPTY_OSS_FORM, hasAccessKeySecret: false };
  if (config && config.providers) return { oss: { ...empty, ...config.providers.oss }, cos: { ...empty, ...config.providers.cos } };
  const provider = config && config.provider === 'cos' ? 'cos' : 'oss';
  return { oss: { ...empty }, cos: { ...empty }, ...(config ? { [provider]: { ...empty, ...config } } : {}) };
}
// 'oss', 'cos', 'engine' (a computer keeps the files) or ''.
const ossUploadProvider = config => (config && config.providers ? config.uploadProvider || '' : (config && config.enabled ? (config.provider === 'cos' ? 'cos' : 'oss') : ''));
const ossComplete = service => Boolean(service.region && service.bucket && service.accessKeyId && service.hasAccessKeySecret);
const ossLoadedForm = service => Object.fromEntries(OSS_FIELDS.map(([key]) => [key, key === 'accessKeySecret' ? '' : service[key] || '']));

// What GET /api/oss/config said, shared by the two cards. `load` is asked by each group when it opens and answers once for both.
let ossState = { config: null, shared: null, loadError: '' };
const ossListeners = new Set();
const emitOss = patch => { ossState = { ...ossState, ...patch }; for (const listener of ossListeners) listener(); };
const useOssState = () => useSyncExternalStore(listener => { ossListeners.add(listener); return () => ossListeners.delete(listener); }, () => ossState);
let ossReading = null;
function loadOss() {
  if (ossReading) return ossReading;
  ossReading = (async () => {
    try {
      const answer = await api('GET', '/api/oss/config');
      emitOss({ config: answer, shared: answer.shared_from || null, loadError: '' });
    } catch (error) { emitOss({ loadError: failure(error) }); }
  })().finally(() => { ossReading = null; });
  return ossReading;
}
// After a save, a delete or a switch: the answer is shown at once and the settings are read again (a linked service that provides the upload may now be needed).
const ossChanged = async answer => { emitOss({ config: answer }); await loadOss(); };

function StorageCard({ provider }) {
  const { config, shared, loadError } = useOssState();
  return <OssServiceCard provider={provider} config={config} shared={shared} loadError={loadError} onConfig={ossChanged} />;
}

const sizeOf = bytes => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : bytes < 1024 ** 3 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(1)} GB`);
const BACKUP_POLL_MS = 3000;

// "My own computer" (`#h5-sec-engine-store`, the ids `h5-engine-*`): a computer keeps the uploaded files itself and backs them up to the bucket
// ("Files on a computer" in docs/design/upload-local.md). What it keeps comes from GET /api/files/status; a server without the route draws nothing.
function EngineStoreCard({ opened }) {
  const { config } = useOssState();
  const [status, setStatus] = useState(null);
  const [supported, setSupported] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, say] = useFeedback();
  const [synced, track] = useSyncAfterSave('oss');
  const load = async () => {
    try { setStatus(await api('GET', '/api/files/status')); }
    catch (error) {
      if (error.status === 404) setSupported(false);
      else say(failure(error), true);
    }
  };
  useOnOpen(opened, load);
  const running = Boolean(status && status.backup && status.backup.running);
  useEffect(() => {
    if (!running) return undefined;
    const timer = setTimeout(() => void load(), BACKUP_POLL_MS);
    return () => clearTimeout(timer);
  }, [status]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  const upload = ossUploadProvider(config);
  const chosen = Boolean(config && config.engine);
  const used = upload === 'engine';
  const holder = status && status.holder ? status.holder.name : config && config.engine ? config.engine.name : '';
  const backup = status && status.backup;
  const change = async (run) => {
    setBusy(true);
    say('');
    try { await run(); say('Saved'); void track(); }
    catch (error) { say(failure(error), true); }
    finally { setBusy(false); }
  };
  const choose = on => change(async () => {
    await ossChanged(await api('PUT', '/api/oss/upload-provider', { uploadProvider: on ? 'engine' : '' }));
    await load();
  });
  const setBackup = enabled => change(async () => {
    await api('PUT', '/api/oss/upload-backup', { enabled });
    await loadOss();
    await load();
  });
  const backupNow = async () => {
    setBusy(true);
    say('');
    try { setStatus(await api('POST', '/api/files/backup')); }
    catch (error) { say(failure(error), true); }
    finally { setBusy(false); }
  };
  if (!supported) return null;
  const summary = chosen && status && !status.unreachable ? tfill('{1} · {2} files · {3}', holder, status.files, sizeOf(status.bytes)) : chosen ? holder : null;
  const rowState = used ? { tone: 'success', text: 'Used for uploads' } : chosen ? { tone: 'default', text: 'Not used' } : null;
  const form = (
    <SharedLock part="cos">
      <FormColumn>
        <SwitchRow
          inputId="h5-engine-enabled" label={t('Use for image and file upload')} checked={used} disabled={!config || busy}
          onChange={on => void choose(on)}
          secondary={chosen ? tfill('Files are kept on {1}. They open for signed-in people, and for anyone with a link for 24 hours.', holder) : t('Files stay on the computer that saves this setting. They open for signed-in people, and for anyone with a link for 24 hours.')}
        />
        {status && status.unreachable ? <Hint id="h5-engine-unreachable">{t(status.error)}</Hint> : null}
        {chosen && backup && backup.available ? (
          <>
            <SwitchRow
              inputId="h5-engine-backup" label={t('Back up to the cloud bucket every day')} checked={Boolean(config.engine.backup)} disabled={busy}
              onChange={on => void setBackup(on)} secondary={t('Only new files are copied, each one private. Nothing in the backup is deleted.')}
            />
            <Box id="h5-engine-backup-status">
              <Typography variant="body2" color="text.secondary">{tfill('Last backup: {1}', backup.lastSuccessAt ? new Date(backup.lastSuccessAt).toLocaleString() : t('never'))}</Typography>
              <Typography variant="body2" color="text.secondary">{tfill('Waiting for backup: {1}', backup.pending)}</Typography>
              {backup.lastError ? <Typography variant="body2" color="error">{tfill('Last error: {1}', backup.lastError)}</Typography> : null}
            </Box>
            <FormActions><Button id="h5-engine-backup-now" disabled={busy || running} onClick={() => void backupNow()}>{t(running ? 'Backing up…' : 'Back up now')}</Button></FormActions>
          </>
        ) : null}
        {chosen && backup && !backup.available && used ? <Hint id="h5-engine-no-cloud">{t('Set up a cloud storage service below to back up these files.')}</Hint> : null}
        <Feedback id="h5-engine-feedback" feedback={feedback} />
        <SyncNote id="h5-engine-sync" note={synced} />
      </FormColumn>
    </SharedLock>
  );
  return (
    <RowAnchor sec="engine-store">
      <SettingRow
        rowKey="engine-store" title={t('My own computer')} titleId="h5-sec-engine-store-title" side={<ScopeLabel id="oss" scope="shared" />}
        desc={summary} state={rowState ? <RowState tone={rowState.tone}>{t(rowState.text)}</RowState> : null} more={form}
      />
    </RowAnchor>
  );
}

// "Tencent Cloud COS": its own row (`#h5-sec-cos`, the ids `h5-cos-*`), after the row of the person's own computer.
export function CosSection({ opened }) {
  useOnOpen(opened, loadOss);
  return (
    <>
      <EngineStoreCard opened={opened} />
      <StorageCard provider="cos" />
    </>
  );
}

// "Alibaba Cloud OSS" (`#h5-sec-oss`, the ids `h5-oss-*`) and the row of the tcli switch.
export function OssSection({ opened }) {
  useOnOpen(opened, loadOss);
  return (
    <>
      <StorageCard provider="oss" />
      <OssAgentAccess opened={opened} />
    </>
  );
}

// "Let agent sessions manage OSS files (tcli)": whether the Claude sessions in this Client's terminals may use the bucket through the tcli
// command (GET / PUT /api/oss/agent-access, on by default). Read each time the group opens and saved at once: a switch row under the two services. An
// older server answers 404 and nothing is drawn.
function OssAgentAccess({ opened }) {
  const [setting, setSetting] = useState({ loaded: false, supported: true, enabled: false });
  const [feedback, say] = useFeedback();
  const [synced, track] = useSyncAfterSave('oss-agent-access');
  const read = async () => Boolean((await api('GET', '/api/oss/agent-access') || {}).enabled);
  const load = async () => {
    try { setSetting({ loaded: true, supported: true, enabled: await read() }); say(''); }
    catch (error) {
      if (error.status === 404) { setSetting({ loaded: true, supported: false, enabled: false }); say(''); return; }
      say(failure(error), true);
    }
  };
  useOnOpen(opened, load);
  const change = async enabled => {
    say('');
    try {
      const saved = await api('PUT', '/api/oss/agent-access', { enabled });
      setSetting(current => ({ ...current, enabled: Boolean(saved && saved.enabled) }));
      void track();
    } catch (error) {
      try { const now = await read(); setSetting(current => ({ ...current, enabled: now })); } // show what is really in effect
      catch { /* the value before the change stays */ }
      throw error; // the row says why
    }
  };
  if (!setting.supported) return <span id="h5-oss-agent" hidden />;
  return (
    <RowAnchor sec="oss-agent-card">
      <SharedLock part="oss">
        <Box id="h5-oss-agent">
          <SwitchSettingRow
            inputId="h5-oss-agent-enabled" title={t('Let agent sessions manage OSS files (tcli)')} titleId="h5-sec-oss-agent-card-title" checked={setting.enabled} disabled={!setting.loaded} save={change}
            desc={t('Claude sessions in T-Agent terminals can manage files in this bucket with tcli (list, upload, download, copy, move, delete). The access key stays on this server.')}
            side={<ScopeLabel id="oss-agent-access" scope="shared" />}
          />
          <RowNotes>
            <Feedback id="h5-oss-agent-feedback" feedback={feedback} />
            <SyncNote id="h5-oss-agent-sync" note={synced} />
          </RowNotes>
        </Box>
      </SharedLock>
    </RowAnchor>
  );
}

function OssServiceCard({ provider, config, shared, loadError, onConfig }) {
  const service = OSS_SERVICES[provider];
  const loaded = config !== null;
  const saved = useMemo(() => ossServices(config)[provider], [config, provider]);
  const upload = ossUploadProvider(config);
  const id = service.prefix; // the element ids: h5-oss-* and h5-cos-*
  const [values, setForm] = useState(EMPTY_OSS_FORM);
  const [busy, setBusy] = useState(false);
  const [feedback, say, clearSaved] = useFeedback();
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState({ message: '', ok: false });
  const [testSupported, setTestSupported] = useState(true);
  const [synced, track] = useSyncAfterSave('oss');
  const { shared: syncs } = useSettingsTab();
  const guard = useUnsavedGuard(values, { title: service.title, group: provider === 'cos' ? 'tencent-cloud' : 'alibaba-cloud' });
  const set = key => event => { setForm(current => ({ ...current, [key]: event.target.value })); clearSaved(); };
  // The saved values come into the form when the page read them, unless there are edits that are not saved (they survive leaving the group).
  const bring = (values, force = false) => {
    if (!force && guard.unsaved()) return;
    const next = ossLoadedForm(values);
    guard.loaded(next);
    setForm(next);
  };
  useEffect(() => { if (loaded) bring(saved); }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps -- bring only reads
  const typed = () => Object.fromEntries(OSS_FIELDS.map(([key]) => [key, values[key].trim()]));
  // "Test upload": the server writes, reads back and deletes one tiny object with the fields as typed (saved or not), then this page sends a small form
  // POST of the kind a real upload makes, which is the bucket's CORS rule for this page's address ("Test upload" in docs/design/page-files-and-settings.md).
  // An answer of 404 means a server without the route: the button goes away.
  const runTest = async () => {
    setTesting(true);
    setTestResult({ message: '', ok: false });
    const show = (message, ok = false) => setTestResult({ message: t(message), ok });
    try {
      const answer = await api('POST', '/api/oss/test', { provider, ...typed() });
      if (!answer || !answer.ok) { show(stepText(answer && answer.step, { service: provider })); return; }
      const probe = await probeCors(answer.cors.host, answer.cors.fields, { service: provider, origin: location.origin });
      void api('POST', '/api/oss/test/finish', { token: answer.cors.token }).catch(() => {});
      if (probe.step) show(stepText(probe.step, { origin: location.origin, code: probe.code, detail: probe.detail, service: provider }));
      else show(TEST_SUCCESS, true);
    } catch (error) {
      if (error.status === 404) setTestSupported(false);
      else setTestResult({ message: failure(error), ok: false, error: true });
    } finally { setTesting(false); }
  };
  // The switch "Use for image and file upload": at once, without Save. The server turns the other service off.
  const chooseUpload = async uploadProvider => {
    setBusy(true);
    try {
      const answer = await api('PUT', '/api/oss/upload-provider', { uploadProvider });
      await onConfig(answer);
      say('Saved');
      void track();
    } catch (error) { say(failure(error), true); }
    finally { setBusy(false); }
  };
  const persist = async remove => {
    if (remove && !await confirmAsk({ title: t('Delete the upload settings?'), body: [removedText('The bucket and its keys', syncs)], confirmLabel: t('Delete'), destructive: true })) return;
    setBusy(true);
    try {
      const answer = remove ? await api('DELETE', `/api/oss/config?provider=${provider}`) : await api('PUT', '/api/oss/config', { provider, ...typed() });
      bring(ossServices(answer)[provider], true);
      await onConfig(answer);
      // Saved while no service is used for upload: the next step is one tap away, a notice whose action turns this service on.
      if (!remove && !ossUploadProvider(answer)) {
        say('');
        window.H5UI.notify(t('Settings saved, but upload is not enabled. Turn on “Use for image and file upload” to use this service.'), 'warning', { action: { label: 'Enable', run: () => void chooseUpload(provider) } });
      } else say(remove ? 'Deleted' : 'Saved');
      void track();
    } catch (error) { say(failure(error), true); }
    finally { setBusy(false); }
  };
  const complete = ossComplete(saved);
  const summary = loaded ? storageSummary(saved, complete) : null;
  const rowState = loaded ? storageState(complete, upload === provider) : null;
  const form = (
    <SharedLock part={provider}>
      <FormColumn>
        <SharedFrom id={`h5-${id}-shared`} from={shared} />
        {loadError ? <Hint id={`h5-${id}-load-error`}>{loadError}</Hint> : null}
        {/* Takes effect at once: a switch row, not a part of the form below. */}
        <SwitchRow
          inputId={`h5-${id}-enabled`} label={t('Use for image and file upload')} checked={upload === provider} disabled={!loaded || busy || (upload !== provider && !complete)}
          onChange={enabled => void chooseUpload(enabled ? provider : '')} secondary={t('Only one storage service is used for uploads.')}
        />
        <FieldGrid>
          {OSS_FIELDS.map(([key, fixed]) => {
            const secret = key === 'accessKeySecret';
            return (
              <Field
                key={key} id={`h5-${id}-${key}`} label={fixed || service.labels[key]} value={values[key]} onChange={set(key)} type={secret ? 'password' : 'text'} autoComplete={secret ? 'new-password' : 'off'}
                slotProps={RAISED} placeholder={secret && saved.hasAccessKeySecret ? t('Saved. Leave empty to keep it.') : service.examples[key] || EXAMPLES[key] || ''}
              />
            );
          })}
        </FieldGrid>
        {saved.hasAccessKeySecret ? null : <Hint id={`h5-${id}-secret-hint`}>{t('The secret is required for first-time setup.')}</Hint>}
        <HowItWorks><span id={`h5-${id}-hint`}>{t(service.hint)}</span></HowItWorks>
        <FormActions start={<Button id={`h5-${id}-clear`} color="error" disabled={busy} onClick={() => void persist(true)}>{t('Delete settings')}</Button>}>
          {testSupported ? <Button id={`h5-${id}-test`} disabled={busy || testing} onClick={() => void runTest()}>{t(testing ? 'Testing…' : 'Test upload')}</Button> : null}
          <Button id={`h5-${id}-save`} variant="contained" disabled={busy || !guard.unsaved()} onClick={() => void persist(false)}>{t('Save')}</Button>
        </FormActions>
        <Feedback id={`h5-${id}-feedback`} feedback={feedback} />
        {testResult.message ? (
          <Box id={`h5-${id}-test-result`} role="status" sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, color: testResult.ok ? 'success.main' : testResult.error ? 'error.main' : 'text.secondary' }}>
            {testResult.ok ? <Icon name="attentionDone" size={20} /> : null}
            <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{testResult.message}</Typography>
          </Box>
        ) : <span id={`h5-${id}-test-result`} hidden />}
        <SyncNote id={`h5-${id}-sync`} note={synced} />
      </FormColumn>
    </SharedLock>
  );
  return (
    <RowAnchor sec={id}>
      <SettingRow
        rowKey={provider} title={t(service.title)} titleId={`h5-sec-${id}-title`} side={<ScopeLabel id="oss" scope="shared" />}
        desc={summary ? summary.text || t(summary.label) : null} state={rowState ? <RowState tone={rowState.tone}>{t(rowState.text)}</RowState> : null}
        unsaved={guard.unsaved()} more={form}
      />
    </RowAnchor>
  );
}
