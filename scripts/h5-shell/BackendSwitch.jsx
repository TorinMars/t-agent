import { useRef } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Typography from '@mui/material/Typography';
import { DialogError, t, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import { AGENTS, switchRuns } from './agent-backend.mjs';
import { switchView } from './backend-switch.mjs';
import { DIALOG_SIDE } from './theme.mjs';

// "Switch backend" ("Switch backend" in docs/design/page-dialogs.md; the rules in docs/design/agent-backends.md): a running Claude session continues on
// Official, DeepSeek or GLM. Two parts. The entries "Switch backend…" and "Fork to another backend…" of the session row's menu in the task list (h5.js; the session
// header's More menu no longer has them), and the dialog `#h5-backend-switch` (`BackendSwitchDialog`, drawn by App.jsx from `state.backendSwitch`), which the blue tag of the
// header opens too. h5.js (`ui.actions.openBackendSwitch`, `backendSwitchPick`, `backendSwitchGo`) holds the requests; the rules of the options, the button and
// the request body are the pure functions of agent-backend.mjs (`switchState`, `optionNote`).

// Only a Claude session can switch (a plain terminal and a notebook have no backends). An engine whose
// `/info` was read and lists no `terminal:backend-switch` shows it off, with the reason; one not read yet shows it (its proxy answers 501 in the dialog).
const MENU = state => {
  const shown = state.shownTarget;
  const from = shown && Array.isArray(state.sources) ? state.sources.find(item => item.key === shown.sourceKey) : null;
  return {
    agent: shown && AGENTS.includes(state.terminalAgent) ? state.terminalAgent : '',
    off: Boolean(from && Array.isArray(from.capabilities) && !switchRuns(from)),
  };
};
// The blue tag of the header is a button under the same rule.
export const backendSwitchOpen = state => { const item = MENU(state); return Boolean(item.agent) && !item.off; };

const AGENT_NAMES = { claude: 'Claude' };
const KEEP_TEXT = 'The session restarts and continues this conversation on the new backend. The text of this terminal is cleared; the conversation is not.';
const FORK_TEXT = 'A copy of this conversation opens as a new session on the chosen backend. This session stays as it is and keeps running.';
const FORK_FRESH_TEXT = 'No message has been sent in this session yet, so there is nothing to copy. Start a new session instead.';
const FRESH_TEXT = 'No message has been sent in this session yet, so it starts new on the new backend.';
const KEY_TEXT = 'Add key opens Settings → DeepSeek or Settings → GLM. Nothing changes until you choose Switch or Fork.';
const UNAVAILABLE_TEXT = 'A backend that cannot run on this engine stays in the list with its reason. Keys are shared by all your engines.';

// The line under an option: Official names whose login it is; a provider its model and key state, or why it cannot be chosen (`optionNote`).
function noteOf(option, engine, blocked) {
  if (blocked) return t(`${engine ? keep(engine) : t('This engine')} needs an update first`);
  if (option.id === null || option.id === undefined) {
    if (engine) return t(`Anthropic, the Claude login of ${keep(engine)}`);
    return t('Anthropic, your Claude login');
  }
  if (option.available === false) return option.message ? t(option.message) : t(`${engine ? keep(engine) : t('This engine')} needs an update first`);
  if (option.key_set === false) return t('No key yet');
  return t(`${keep(option.model)} · key saved`);
}

function Note({ id, tone = 'info', icon, children }) {
  return (
    <Box id={id} sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, ...DIALOG_SIDE, pt: 1.25, color: tone === 'warn' ? 'warning.main' : 'text.secondary' }}>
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
      <Typography id="h5-backend-switch-sub" variant="body2" color="text.secondary" component="div" sx={{ ...DIALOG_SIDE, pb: 1.25, fontSize: 13, lineHeight: '18px' }}>
        <span translate="no">{shown.name}</span>
        {shown.taskTitle ? <>{' · '}<span translate="no">{t(`in ${keep(shown.taskTitle)}`)}</span></> : null}
        {engine ? <>{' · '}<span translate="no">{t(`on ${keep(engine)}`)}</span></> : null}
      </Typography>
      {!info && !shown.loadError ? (
        <Box id="h5-backend-switch-loading" sx={{ display: 'flex', alignItems: 'center', gap: 1.25, ...DIALOG_SIDE, py: 2, color: 'text.secondary' }}>
          <CircularProgress size={20} /><Typography variant="body2">{t('Loading…')}</Typography>
        </Box>
      ) : null}
      {shown.loadError ? <Box sx={DIALOG_SIDE}><DialogError id="h5-backend-switch-error" sx={{ mt: 0 }}>{shown.loadError}</DialogError></Box> : null}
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
                  <Button className="h5-backend-add-key" size="small" disabled={busy} onClick={() => ui.actions.backendSwitchAddKey(option.id)} sx={{ flex: '0 0 auto', minHeight: 36 }}>{t('Add key')}</Button>
                ) : null}
              </Box>
            );
          })}
        </RadioGroup>
      ) : null}
      {decision.working && !fork ? (
        <Note id="h5-backend-switch-working" tone="warn" icon="warning">
          {waitingAnswer ? t(`${keep(name)} is waiting for an answer. Switching ends that question; what it has written to files so far stays.`)
            : t(`${keep(name)} is working. Switching stops the current turn; what it has written to files so far stays.`)}
        </Note>
      ) : null}
      {info ? (
        <Note id="h5-backend-switch-note" icon="infoCircle">
          {t(needsKey ? KEY_TEXT : unavailable ? UNAVAILABLE_TEXT : fork ? (info.session === 'fresh' ? FORK_FRESH_TEXT : FORK_TEXT) : info.session === 'fresh' ? FRESH_TEXT : KEEP_TEXT)}
        </Note>
      ) : null}
      {busy ? (
        <Box id="h5-backend-switch-busy" role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1.25, ...DIALOG_SIDE, pt: 1.5, color: 'text.primary' }}>
          <CircularProgress size={20} /><Typography variant="body2">{t(fork ? `Forking to ${shown.busy}…` : `Restarting on ${shown.busy}…`)}</Typography>
        </Box>
      ) : null}
      {shown.error ? <Box sx={DIALOG_SIDE}><DialogError id="h5-backend-switch-error">{shown.error}</DialogError></Box> : null}
      <DialogActions sx={{ flexWrap: 'wrap', gap: 0.5 }}>
        <Button id="h5-backend-switch-cancel" disabled={busy} onClick={close}>{t('Cancel')}</Button>
        <Button id="h5-backend-switch-go" color={decision.working && !fork ? 'error' : 'primary'} disabled={busy || !decision.canSwitch}
          onClick={() => ui.actions.backendSwitchGo()}>{t(decision.label)}</Button>
      </DialogActions>
    </Dialog>
  );
}
