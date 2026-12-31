// The screens of /permissions, /hooks, /memory, /status, /config and /login in a chat ("Command screens" in docs/design/claude-chat-commands.md).
import { useCallback, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Menu from '@mui/material/Menu';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import { named, t, tfill } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { TOUCH, PRESS } from '../theme.mjs';
import { errorSentence } from './chat-api.mjs';
import { Actions, Group, Hint, Loaded, Row, Words, useLoad } from './ChatScreen.jsx';

const BEHAVIORS = [['allow', 'Allow'], ['ask', 'Ask'], ['deny', 'Deny']];
const SOURCES = { localSettings: 'Project \u00b7 only me', projectSettings: 'Project \u00b7 shared', userSettings: 'User', flagSettings: 'T-Agent', cliArg: 'T-Agent', session: 'T-Agent \u00b7 this session', policySettings: 'Managed' };
const sourceName = source => (SOURCES[source] ? t(SOURCES[source]) : source);
const value = { flex: '0 0 auto', fontSize: 12, color: 'text.secondary' };

function useScreen(controller, name) {
  const api = controller.api;
  const load = useCallback(() => api.screen(name), [api, name]);
  return useLoad(load);
}

export function PermissionsScreen({ controller, ui }) {
  const state = useScreen(controller, 'permissions');
  const [rule, setRule] = useState('');
  const change = body => controller.api.permission(body).then(state.set, error => { controller.notify(errorSentence(error)); throw error; });
  const remove = entry => change({ action: 'remove', behavior: entry.behavior, rule: entry.rule }).then(() => ui.notify('The rule was removed', 'success', { action: { label: 'Undo', run: () => { void change({ action: 'add', behavior: entry.behavior, rule: entry.rule }).catch(() => {}); } } }), () => {});
  const add = behavior => {
    if (!rule.trim()) { controller.notify(t('Type a rule first')); return; }
    change({ action: 'add', behavior, rule: rule.trim() }).then(() => setRule(''), () => {});
  };
  return (
    <Loaded state={state}>{data => (
      <>
        {BEHAVIORS.map(([behavior, title]) => {
          const rules = data.rules.filter(entry => entry.behavior === behavior);
          return (
            <Box key={behavior} className="h5-chat-rules" data-behavior={behavior}>
              <Group>{t(title)}</Group>
              {rules.map((entry, index) => (
                <Row key={`${entry.source} ${entry.rule} ${index}`}>
                  <Words mono name={entry.rule} sub={sourceName(entry.source)} />
                  {entry.source === 'localSettings' ? <IconButton size="small" className="h5-chat-rule-remove" {...named(t('Remove rule'))} onClick={() => void remove(entry)} sx={{ flex: '0 0 auto', color: 'text.secondary', [TOUCH]: { width: 44, height: 44 } }}><Icon name="close" size={16} /></IconButton> : null}
                </Row>
              ))}
              {!rules.length ? <Hint>{t('No rules')}</Hint> : null}
            </Box>
          );
        })}
        <Group>{t('Add a rule (this project, only me)')}</Group>
        <Box sx={{ px: 1.5 }}>
          <TextField size="small" fullWidth className="h5-chat-rule-input" value={rule} onChange={event => setRule(event.target.value)} placeholder="Bash(npm run lint:*)"
            slotProps={{ htmlInput: { 'aria-label': t('New rule'), autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false } }} />
          <Actions>
            <Button size="small" className="h5-chat-rule-deny" onClick={() => add('deny')}>{t('Deny')}</Button>
            <Button size="small" className="h5-chat-rule-allow" onClick={() => add('allow')}>{t('Allow')}</Button>
          </Actions>
        </Box>
      </>
    )}</Loaded>
  );
}

export function HooksScreen({ controller }) {
  const state = useScreen(controller, 'hooks');
  return (
    <Loaded state={state}>{data => (
      <>
        {data.hooks.map((hook, index) => (
          <Box key={index}>
            <Group>{[hook.event, hook.matcher].filter(Boolean).join(' \u00b7 ')}</Group>
            <Row><Words mono name={hook.text} sub={tfill('From the settings: {1}', sourceName(hook.source))} /></Row>
          </Box>
        ))}
        {!data.hooks.length ? <Hint>{t('No hooks')}</Hint> : null}
        <Hint>{t('Read only, as /hooks is. Ask Claude to change a hook, or edit the settings file.')}</Hint>
      </>
    )}</Loaded>
  );
}

const FILES = { user: 'User instructions', project: 'Project instructions' };
export function MemoryScreen({ controller, openFile }) {
  const state = useScreen(controller, 'memory');
  return (
    <Loaded state={state}>{data => (
      <>
        <Group>{t('Instructions')}</Group>
        {data.files.map(file => (
          <Row key={file.path} onClick={file.exists && openFile ? () => openFile(file.path) : undefined}>
            <Words name={FILES[file.kind] ? t(FILES[file.kind]) : file.name} sub={file.exists ? (FILES[file.kind] ? file.path : t('Imported by another file')) : t('Not created yet')} />
            {file.exists && openFile ? <Box component="span" sx={value}>{t('Edit')}</Box> : null}
          </Row>
        ))}
        <Group>{t('Auto memory')}</Group>
        <Row>
          <Words name={t('Claude keeps notes by itself')} />
          <Switch size="small" className="h5-chat-automemory" checked={data.auto.enabled} disabled={!data.auto.toggleable} slotProps={{ input: named(t('Auto memory')) }}
            onChange={(_, enabled) => { controller.api.config('autoMemoryEnabled', enabled).then(() => state.reload(), error => controller.notify(errorSentence(error))); }} />
        </Row>
        {data.index ? (
          <Row onClick={openFile ? () => openFile(data.index) : undefined}>
            <Words name="MEMORY.md" sub={`${data.notes} ${t(data.notes === 1 ? 'note' : 'notes')}`} />
            <Box component="span" sx={value}>{t('Open')}</Box>
          </Row>
        ) : null}
      </>
    )}</Loaded>
  );
}

const STATUS = { version: 'Claude Code', account: 'Account', model: 'Model', folder: 'Folder', url: 'API address', mcp: 'MCP servers', settings: 'Settings from' };
const statusValue = row => {
  if (row.key === 'account') return t(row.value);
  if (row.key !== 'mcp') return row.value;
  const { connected, auth, failed } = row.value;
  return [`${connected} ${t('connected')}`, auth ? `${auth} ${t(auth === 1 ? 'needs sign-in' : 'need sign-in')}` : '', failed ? `${failed} ${t('failed')}` : ''].filter(Boolean).join(' \u00b7 ');
};
export function StatusScreen({ controller }) {
  const state = useScreen(controller, 'status');
  return (
    <Loaded state={state}>{data => data.rows.map(row => <Row key={row.key} data-key={row.key}><Words name={t(STATUS[row.key] || row.key)} sub={statusValue(row)} /></Row>)}</Loaded>
  );
}

const SWITCHES = [['autoCompactEnabled', 'Auto-compact'], ['alwaysThinkingEnabled', 'Thinking'], ['respondToBashCommands', 'Claude answers after ! commands'], ['fileCheckpointingEnabled', 'File checkpoints'], ['awaySummaryEnabled', 'Recap when you come back']];
export function ConfigScreen({ controller, ui, onClose }) {
  const state = useScreen(controller, 'config');
  const [anchor, setAnchor] = useState(null);
  const save = (key, next) => controller.api.config(key, next).then(state.set, error => { controller.notify(errorSentence(error)); });
  return (
    <Loaded state={state}>{data => (
      <>
        {SWITCHES.map(([key, label]) => (
          <Row key={key} data-key={key}>
            <Words name={t(label)} sub={key} />
            <Switch size="small" className="h5-chat-config-switch" checked={data.settings[key]} onChange={(_, next) => void save(key, next)} slotProps={{ input: named(t(label)) }} />
          </Row>
        ))}
        <Row className="h5-chat-config-style" onClick={event => setAnchor(event.currentTarget)} aria-haspopup="menu">
          <Words name={t('Output style')} />
          <Box component="span" translate="no" sx={value}>{data.output_style === 'default' ? t('Default') : data.output_style}</Box>
        </Row>
        <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
          {data.output_styles.map(style => <MenuItem key={style} className="h5-chat-style-option" selected={style === data.output_style} onClick={() => { setAnchor(null); void save('outputStyle', style); }}>{style === 'default' ? t('Default') : style}</MenuItem>)}
        </Menu>
        <Row className="h5-chat-config-defaults" onClick={() => { onClose(); ui.actions.openSettings('claude'); }}>
          <Words name={t('Model and mode of new sessions')} sub={t('A T-Agent setting')} />
          <Box component="span" sx={value}>{t('Open')}</Box>
        </Row>
        <Hint>{t('Saved in your Claude settings, for every session.')}</Hint>
      </>
    )}</Loaded>
  );
}

export function LoginScreen({ controller }) {
  const [url, setUrl] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const run = work => { setBusy(true); work().catch(error => controller.notify(errorSentence(error))).finally(() => setBusy(false)); };
  const open = () => run(async () => {
    const answer = await controller.api.loginStart();
    setUrl(answer.url);
    const opened = window.open(answer.url, '_blank');
    if (opened) opened.opener = null;
  });
  const signIn = () => {
    if (!code.trim()) { controller.notify(t('Paste the code first')); return; }
    run(async () => { await controller.api.loginCode(code.trim()); setDone(true); });
  };
  if (done) return <Row className="h5-chat-login-done"><Box component="span" aria-hidden="true" sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: 'success.light' }} /><Words name={t('Signed in')} sub={t('Other sessions of this computer use it too.')} /></Row>;
  return (
    <>
      <Hint>{t('1. Open the sign-in page on this device.')}</Hint>
      <Box sx={{ px: 1.5 }}>
        <Button size="small" variant="contained" className="h5-chat-login-open" disabled={busy} onClick={open} sx={{ [TOUCH]: { minHeight: 44 } }}>{t('Open claude.com')}</Button>
        {url ? <Box component="a" href={url} target="_blank" rel="noopener noreferrer" className="h5-chat-login-link" sx={{ display: 'block', py: 1, fontSize: 12, color: 'primary.main', ...PRESS }}>{t('Open the sign-in page')}</Box> : null}
      </Box>
      <Hint>{t('2. Approve, copy the code it shows, paste it here.')}</Hint>
      <Box sx={{ px: 1.5 }}>
        <TextField size="small" fullWidth className="h5-chat-login-code" value={code} onChange={event => setCode(event.target.value)} placeholder={t('Paste the code')}
          slotProps={{ htmlInput: { 'aria-label': t('Paste the code'), autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false, autoComplete: 'off' } }} />
        <Actions><Button size="small" className="h5-chat-login-go" disabled={busy} onClick={signIn}>{t('Sign in')}</Button></Actions>
      </Box>
    </>
  );
}
