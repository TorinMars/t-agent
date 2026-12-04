import { useRef } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import MenuItem from '@mui/material/MenuItem';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Typography from '@mui/material/Typography';
import { DialogError, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { shallowEqual } from './store.mjs';
import { useStore } from './use-store.mjs';
import { AGENTS, forkRuns, switchRuns } from './agent-backend.mjs';
import { switchView } from './backend-switch.mjs';

// "Switch backend" ("Switch backend" in docs/design/page-dialogs.md; the rules in docs/design/agent-backends.md): a running Claude session continues on
// Official, DeepSeek or GLM. Two parts. The row `#h5-session-backend` of the session header's More menu (`BackendMenuItem`; the session row's menu in the task list has
// the same entry, h5.js), and the dialog `#h5-backend-switch` (`BackendSwitchDialog`, drawn by App.jsx from `state.backendSwitch`), which the blue tag of the
// header opens too. h5.js (`ui.actions.openBackendSwitch`, `backendSwitchPick`, `backendSwitchGo`) holds the requests; the rules of the options, the button and
// the request body are the pure functions of agent-backend.mjs (`switchState`, `optionNote`).

// The row of the header's More menu. Only a Claude session has it (OpenCode, a plain terminal and a notebook have no backends). An engine whose
// `/info` was read and lists no `terminal:backend-switch` shows it off, with the reason; one not read yet shows it (its proxy answers 501 in the dialog).
const MENU = state => {
  const shown = state.shownTarget;
  const from = shown && Array.isArray(state.sources) ? state.sources.find(item => item.key === shown.sourceKey) : null;
  return {
    agent: shown && AGENTS.includes(state.terminalAgent) ? state.terminalAgent : '',
    off: Boolean(from && Array.isArray(from.capabilities) && !switchRuns(from)),
    forkOff: Boolean(from && Array.isArray(from.capabilities) && !forkRuns(from)),
    engine: from && from.key !== 'local' ? from.label || '' : '',
  };
};
// The blue tag of the header is a button under the same rule.
export const backendSwitchOpen = state => { const item = MENU(state); return Boolean(item.agent) && !item.off; };
export function BackendMenuItem({ ui, onClose }) {
  const item = useStore(ui, MENU, shallowEqual);
  if (!item.agent) return null;
  return (
    <MenuItem id="h5-session-backend" aria-haspopup="dialog" disabled={item.off} sx={{ minHeight: item.off ? 56 : 44 }}
      onClick={() => { onClose(); ui.actions.openBackendSwitch && ui.actions.openBackendSwitch(); }}>
      <ListItemIcon><Icon name="swap" size={20} /></ListItemIcon>
      <ListItemText primary={t('Switch backend…')} secondary={item.off ? t(`${item.engine || 'This engine'} needs an update first`) : undefined} />
    </MenuItem>
  );
}

// "Fork to another backend…" (`#h5-session-fork`): a copy of the conversation continues in a NEW session; this one stays as it is ("Fork" in docs/design/agent-backends.md).
// The same dialog as Switch, in fork mode. An engine whose `/info` lists no `terminal:fork` shows it off, with the reason.
export function ForkMenuItem({ ui, onClose }) {
  const item = useStore(ui, MENU, shallowEqual);
  if (!item.agent) return null;
  return (
    <MenuItem id="h5-session-fork" aria-haspopup="dialog" disabled={item.forkOff} sx={{ minHeight: item.forkOff ? 56 : 44 }}
      onClick={() => { onClose(); ui.actions.openBackendFork && ui.actions.openBackendFork(); }}>
      <ListItemIcon><Icon name="copy" size={20} /></ListItemIcon>
      <ListItemText primary={t('Fork to another backend…')} secondary={item.forkOff ? t(`${item.engine || 'This engine'} needs an update first`) : undefined} />
    </MenuItem>
  );
}

const AGENT_NAMES = { claude: 'Claude' };
const KEEP_TEXT = 'The session restarts and continues this conversation on the new backend. The text of this terminal is cleared; the conversation is not.';
const FORK_TEXT = 'A copy of this conversation opens as a new session on the chosen backend. This session stays as it is and keeps running.';
const FORK_FRESH_TEXT = 'No message has been sent in this session yet, so there is nothing to copy. Start a new session instead.';
const FRESH_TEXT = 'No message has been sent in this session yet, so it starts new on the new backend.';
const KEY_TEXT = 'Add key opens Settings, Agent backends. Nothing changes until you choose Switch or Fork.';
const UNAVAILABLE_TEXT = 'A backend that cannot run on this engine stays in the list with its reason. Keys are shared by all your engines.';

// The line under an option: Official names whose login it is; a provider its model and key state, or why it cannot be chosen (`optionNote`).
function noteOf(option, engine, blocked) {
  if (blocked) return t(`${engine || 'This engine'} needs an update first`);
  if (option.id === null || option.id === undefined) {
    if (engine) return t(`Anthropic, the Claude login of ${engine}`);
    return t('Anthropic, your Claude login');
  }
  if (option.available === false) return option.message ? t(option.message) : t(`${engine || 'This engine'} needs an update first`);
  if (option.key_set === false) return t('No key yet');
  return t(`${option.model} · key saved`);
}

function Note({ id, tone = 'info', icon, children }) {
  return (
    <Box id={id} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, px: 3, pt: 1.25, color: tone === 'warn' ? 'warning.main' : 'text.secondary' }}>
      <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', mt: '1px', flex: '0 0 auto' }}><Icon name={icon} size={16} /></Box>
      <Typography variant="body2" component="span" color="inherit" sx={{ fontSize: 13, lineHeight: '18px' }}>{children}</Typography>
    </Box>
  );
}

// `state.backendSwitch` (store.mjs): { sourceKey, taskId, terminalId, agent, name, taskTitle, engine, blocked: [ids the engine cannot run], info (the answer of
// GET …/backends, null while it loads), loadError, picked, busy: the label of the backend being started or '', error, busyState: the state a 409 AGENT_BUSY
// reported }.
export const BACKEND_SWITCH_KEYS = ['backendSwitch', 'terminalActivity'];
export function BackendSwitchDialog({ state, ui }) {
  const dialog = state.backendSwitch;
  const last = useRef(null);
  if (dialog) last.current = dialog; // the text stays while the dialog closes
  const shown = last.current;
  if (!shown) return null;
  const { info, engine, agent } = shown;
  const fork = shown.mode === 'fork';
  // What the page knows of the shown terminal (the activity feed) is newer than the answer read when the dialog opened; a 409 AGENT_BUSY is newer than both.
  const { options, activity, decision } = switchView(shown, state.terminalActivity);
  const picked = shown.picked; // an option id, 'official' for Official, undefined for none
  const name = AGENT_NAMES[agent] || '';
  const busy = Boolean(shown.busy);
  const needsKey = options.some(option => (option.id || null) && option.available !== false && option.key_set === false);
  const unavailable = options.some(option => option.available === false);
  const close = () => { if (!busy) ui.actions.backendSwitchClose(); };
  const waitingAnswer = decision.working && activity === 'waiting';
  return (
    <Dialog id="h5-backend-switch" open={Boolean(dialog)} onClose={close} fullWidth maxWidth="xs" aria-labelledby="h5-backend-switch-title" aria-busy={busy || undefined}>
      <DialogTitle id="h5-backend-switch-title" sx={{ pb: 0.5 }}>{t(fork ? 'Fork session' : 'Switch backend')}</DialogTitle>
      <Typography id="h5-backend-switch-sub" variant="body2" color="text.secondary" component="div" sx={{ px: 3, pb: 1.25, fontSize: 13, lineHeight: '18px' }}>
        <span translate="no">{shown.name}</span>
        {shown.taskTitle ? <>{' · '}<span translate="no">{t(`in ${shown.taskTitle}`)}</span></> : null}
        {engine ? <>{' · '}<span translate="no">{t(`on ${engine}`)}</span></> : null}
      </Typography>
      {!info && !shown.loadError ? (
        <Box id="h5-backend-switch-loading" sx={{ display: 'flex', alignItems: 'center', gap: 1.25, px: 3, py: 2, color: 'text.secondary' }}>
          <CircularProgress size={20} /><Typography variant="body2">{t('Loading…')}</Typography>
        </Box>
      ) : null}
      {shown.loadError ? <Box sx={{ px: 3 }}><DialogError id="h5-backend-switch-error" sx={{ mt: 0 }}>{shown.loadError}</DialogError></Box> : null}
      {info ? (
        <RadioGroup role="radiogroup" aria-label={t('Backend')} value={picked || ''}
          onChange={event => ui.actions.backendSwitchPick(event.target.value)}>
          {options.map(option => {
            const id = option.id || 'official';
            const unusable = option.available === false || (option.id && option.key_set === false);
            const current = (info.current || 'official') === id;
            const blocked = Boolean(option.id) && shown.blocked.includes(option.id);
            const warn = option.id && (option.key_set === false || option.available === false);
            return (
              <Box key={id} className="h5-backend-option" data-backend={id} sx={{ display: 'flex', alignItems: 'center', minHeight: 60, pl: 1, pr: 1.5, ...(picked === id ? { bgcolor: 'action.selected' } : null) }}>
                <FormControlLabel
                  value={id} disabled={Boolean(unusable) || busy} sx={{ flex: '1 1 auto', minWidth: 0, m: 0, alignItems: 'center', opacity: unusable ? 0.5 : 1, '& .MuiFormControlLabel-label': { flex: 1, minWidth: 0 } }}
                  control={<Radio slotProps={{ input: { 'data-backend': id } }} sx={{ p: 1.25 }} />}
                  label={(
                    <Box sx={{ display: 'flex', flexDirection: 'column', py: 0.75 }}>
                      <Typography variant="subtitle1" component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1, lineHeight: '22px', color: unusable ? 'text.secondary' : 'text.primary' }}>
                        <span translate="no">{option.label}</span>
                        {current ? <Typography variant="caption" component="span" color="text.secondary" className="h5-backend-now">{t('now')}</Typography> : null}
                      </Typography>
                      <Typography variant="caption" component="span" color={warn ? 'warning.main' : 'text.secondary'} className="h5-backend-note" sx={{ lineHeight: '16px', overflowWrap: 'anywhere' }}>
                        {noteOf(option, engine, blocked)}
                      </Typography>
                    </Box>
                  )}
                />
                {option.id && option.key_set === false && option.available !== false ? (
                  <Button className="h5-backend-add-key" size="small" disabled={busy} onClick={() => ui.actions.backendSwitchAddKey()} sx={{ flex: '0 0 auto', minHeight: 36 }}>{t('Add key')}</Button>
                ) : null}
              </Box>
            );
          })}
        </RadioGroup>
      ) : null}
      {decision.working && !fork ? (
        <Note id="h5-backend-switch-working" tone="warn" icon="warning">
          {waitingAnswer ? t(`${name} is waiting for an answer. Switching ends that question; what it has written to files so far stays.`)
            : t(`${name} is working. Switching stops the current turn; what it has written to files so far stays.`)}
        </Note>
      ) : null}
      {info ? (
        <Note id="h5-backend-switch-note" icon="infoCircle">
          {t(needsKey ? KEY_TEXT : unavailable ? UNAVAILABLE_TEXT : fork ? (info.session === 'fresh' ? FORK_FRESH_TEXT : FORK_TEXT) : info.session === 'fresh' ? FRESH_TEXT : KEEP_TEXT)}
        </Note>
      ) : null}
      {busy ? (
        <Box id="h5-backend-switch-busy" role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1.25, px: 3, pt: 1.5, color: 'text.primary' }}>
          <CircularProgress size={20} /><Typography variant="body2">{t(fork ? `Forking to ${shown.busy}…` : `Restarting on ${shown.busy}…`)}</Typography>
        </Box>
      ) : null}
      {shown.error ? <Box sx={{ px: 3 }}><DialogError id="h5-backend-switch-error">{shown.error}</DialogError></Box> : null}
      <DialogActions sx={{ flexWrap: 'wrap', gap: 0.5 }}>
        <Button id="h5-backend-switch-cancel" disabled={busy} onClick={close}>{t('Cancel')}</Button>
        <Button id="h5-backend-switch-go" color={decision.working && !fork ? 'error' : 'primary'} disabled={busy || !decision.canSwitch}
          onClick={() => ui.actions.backendSwitchGo()}>{t(decision.label)}</Button>
      </DialogActions>
    </Dialog>
  );
}
