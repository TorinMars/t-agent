// "Updated to v…": the feedback capsule the person sees once after the service was updated ("Notice after an update" in docs/design/update-check-and-versions.md).
// A chunk of its own (screen-updated.jsx), loaded only when the updater's read of /api/system/update-status says `updated_notice` (Update.jsx, through
// lazy-screens.jsx `showUpdatedNotice`), so the first screen carries one call for it.
//
// - It asks GET /api/system/updated-notice and shows nothing when the answer says no. Only the top page (never a pane of the multi-column view).
// - It is a capsule (ui.notify, "In-app notices" in docs/design/toast.md): it needs no press, closes by itself and never takes the focus, so it does not
//   wait for a dialog, a key or the terminal; it waits only while the page is hidden (a capsule nobody could see would be lost). It counts as seen when
//   it is shown (POST /api/system/updated-notice with the version and the linked lines): nothing is lost when the person does not look.
// - When there is more to tell (the notes of the versions, the linked engines) the capsule has one action, "What's new", which opens the details dialog
//   below, drawn from the answer already read. That dialog is the person's choice, never a required step; its one button, Close, needs no acknowledgement.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import { api, t } from './common.jsx';
import { PageTheme } from './PageTheme.jsx';

const tf = (template, ...values) => t(template).replace(/\{(\d)\}/g, (all, number) => String(values[Number(number) - 1]));

// "Nov 20, 00:42" in the browser's time zone (the year too when it is not this year), in the language of the page.
export function updatedWhen(value, lang = typeof I18n !== 'undefined' ? I18n.get() : 'en', today = new Date()) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value || '');
  const options = { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  if (date.getFullYear() !== today.getFullYear()) options.year = 'numeric';
  return date.toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US', options);
}

function UpdatedNoticeDialog({ notice, onExited }) {
  const [open, setOpen] = useState(true);
  const close = () => setOpen(false);
  const notes = Array.isArray(notice.notes) ? notice.notes : [];
  const linked = Array.isArray(notice.linked) ? notice.linked : [];
  return (
    <Dialog id="h5-updated-dialog" open={open} onClose={close} fullWidth maxWidth="xs" aria-labelledby="h5-updated-title" aria-describedby="h5-updated-body"
      slotProps={{ transition: { onExited } }}>
      <DialogTitle id="h5-updated-title">{tf('Updated to v{1}', notice.version)}</DialogTitle>
      <DialogContent>
        <DialogContentText id="h5-updated-body" variant="body2">
          {tf('T-Agent on {1} was updated on {2}, from v{3}.', notice.engine_name || t('This computer'), updatedWhen(notice.updated_at), notice.previous_version)}
        </DialogContentText>
        {linked.map(row => (
          <DialogContentText key={row.id} className="h5-updated-linked" variant="body2" sx={{ mt: 1 }}>{tf('{1} was also updated to v{2}.', row.name, row.version)}</DialogContentText>
        ))}
        {notes.length ? (
          <>
            <Typography variant="overline" component="h3" color="text.secondary" sx={{ display: 'block', mt: 2, mb: 0.5, lineHeight: '16px' }}>{t("What's new")}</Typography>
            <Box id="h5-updated-notes" translate="no" role="list" sx={{ maxHeight: 'min(280px, 40vh)', overflowY: 'auto', mx: -0.5, px: 0.5 }}>
              {notes.map(row => (
                <Box key={row.version} role="listitem" className="h5-updated-note" sx={{ display: 'flex', gap: 1.5, py: 0.75 }}>
                  <Typography component="span" variant="body2" color="primary" sx={{ flex: '0 0 auto', minWidth: 62, fontVariantNumeric: 'tabular-nums' }}>v{row.version}</Typography>
                  <Typography component="span" variant="body2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{row.note}</Typography>
                </Box>
              ))}
            </Box>
          </>
        ) : null}
      </DialogContent>
      <DialogActions>
        <Button id="h5-updated-close" onClick={close}>{t('Close')}</Button>
      </DialogActions>
    </Dialog>
  );
}

let busy = false; // asking, waiting or showing: a second read of update-status does nothing meanwhile

// The details dialog, opened by the capsule's "What's new" action.
function showDetails(notice, ui) {
  const host = document.createElement('div');
  host.id = 'h5-updated-root';
  document.body.appendChild(host);
  const root = createRoot(host);
  const exited = () => {
    root.unmount();
    host.remove();
    // The capsule never took the focus, so MUI has nothing to give back: the terminal gets it, as the page would put it.
    const active = document.activeElement;
    if ((!active || active === document.body) && ui && ui.actions && ui.actions.focusTerminal) ui.actions.focusTerminal();
  };
  root.render(<PageTheme><UpdatedNoticeDialog notice={notice} onExited={exited} /></PageTheme>);
}

const visible = () => !document.hidden;
function whenVisible() {
  return new Promise(resolve => {
    if (visible()) { resolve(); return; }
    const check = () => {
      if (!visible()) return;
      document.removeEventListener('visibilitychange', check);
      resolve();
    };
    document.addEventListener('visibilitychange', check);
  });
}

// The capsule: "Updated to v2.144.0" and, when there is more to tell, the action "What's new".
function announce(notice, ui) {
  const more = (Array.isArray(notice.notes) && notice.notes.length > 0) || (Array.isArray(notice.linked) && notice.linked.length > 0);
  ui.notify(tf('Updated to v{1}', notice.version), 'success', more ? { action: { label: "What's new", run: () => showDetails(notice, ui) } } : {});
  settled(ui);
  const linked = (notice.linked || []).map(({ id, version }) => ({ id, version }));
  api('POST', '/api/system/updated-notice', { version: notice.version, linked }).then(() => { busy = false; }).catch(() => { /* shown again on the next load; busy stays set so this page does not repeat it every minute */ });
}

// The notice is shown or there is nothing to show: the notices that come after it ("New app" in apps-nav.mjs) may go on (`state.updatedNotice`, set to 'pending' by Update.jsx).
const settled = ui => { if (ui && ui.set && ui.get && ui.get().updatedNotice === 'pending') ui.set({ updatedNotice: 'done' }); };

// Called by the updater whenever update-status says there is a notice for this person.
export async function showUpdatedNotice(ui) {
  if (busy || window.H5Pane || window.top !== window || !ui || !ui.notify) { if (!busy) settled(ui); return; }
  busy = true;
  try {
    const notice = await api('GET', '/api/system/updated-notice');
    if (!notice || !notice.show) { busy = false; settled(ui); return; }
    await whenVisible();
    announce(notice, ui);
  } catch {
    busy = false;
    settled(ui);
  }
}
