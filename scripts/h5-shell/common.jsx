import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import Alert from '@mui/material/Alert';
import Badge from '@mui/material/Badge';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import { agentMark } from './agent-mark.mjs';
import { onShared, readShared } from './shared-store.mjs';
import { coreFetch } from './core-fetch.mjs';
import { arrive, usePulse } from './motion.mjs';

export const t = text => (typeof I18n !== 'undefined' ? I18n.t(text) : text);
export { keep } from './keep.mjs';
// A text with {1}, {2} ... filled in after the translation of the template (the dictionaries are keyed by the template).
export const tfill = (template, ...values) => t(template).replace(/\{(\d)\}/g, (all, number) => String(values[Number(number) - 1]));
// The one confirm dialog of the page (Confirm.jsx, entry.jsx `ui.confirm`): `await confirmAsk({ title, body, confirmLabel, destructive })` is true when the
// person confirmed. The texts are given already translated; `body` is a string or a list of lines.
export const confirmAsk = options => window.H5UI.confirm(options);
// A key of the shared page state (shared-store.mjs), drawn again when another device or frame changes it.
export const useShared = key => useSyncExternalStore(onShared, () => readShared(key));

// The requests of the phone page: same-origin, with the header the Client wants, and the server's own error code as the message. A core setting
// goes to the main engine once one is marked (core-fetch.mjs: the one place that knows the routes); anything else is a plain `fetch`.
export async function api(method, url, body) {
  const headers = { 'X-Requested-With': 'XMLHttpRequest' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await coreFetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* plain-text error */ }
  if (!res.ok) {
    const error = new Error((data && data.error) || text || `HTTP ${res.status}`);
    error.data = data;
    error.status = res.status;
    throw error;
  }
  return data;
}

// The text of a failed request for the person: the server's English `message` (translated by the server dictionary) when it sent one, else the
// error code that `api` put into `error.message`.
export const errorText = error => t((error && error.data && typeof error.data.message === 'string' && error.data.message) || (error && error.message) || '');

// An icon that is drawn as a DOM node (the agent's mark): put into the React tree and left alone.
export function DomIcon({ make }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!ref.current) return;
    ref.current.replaceChildren(make());
  }, [make]);
  return <span ref={ref} style={{ display: 'contents' }} />;
}

export const terminalMark = agent => () => agentMark(agent);

// The name of a device (an entry of `state.sources` or a section of the task list) for the person. A remote one has its own name (`label`). This machine
// has its engine name (`name`, from `GET /api/system/version` `engine_name`); an older server has no name, and then it is "This machine". The small
// "This machine" hint after the name is only for the device list of Settings → Connection (`hint`): everywhere else the page of every engine names a
// device alike ("Labels" in docs/design/entry-symmetry.md).
export function deviceParts(source, { hint = false } = {}) {
  if (!source || !(source.local || source.key === 'local')) return { name: (source && source.label) || '', hint: '' };
  return source.name ? { name: source.name, hint: hint ? t('This machine') : '' } : { name: t('This machine'), hint: '' };
}
export const deviceText = (source, options) => { const parts = deviceParts(source, options); return parts.hint ? `${parts.name} · ${parts.hint}` : parts.name; };
// The same in a line: the name is cut with an ellipsis when space is short (the full text is its `title`), the hint always stays.
export function DeviceName({ source, className, hintClassName, hint = false }) {
  const parts = deviceParts(source, { hint });
  return (
    <>
      <Box component="span" className={className} translate="no" title={deviceText(source, { hint })} sx={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{parts.name}</Box>
      {parts.hint ? <Box component="span" className={hintClassName} sx={{ flex: '0 0 auto', whiteSpace: 'nowrap', fontWeight: 400, opacity: 0.8 }}>{`· ${parts.hint}`}</Box> : null}
    </>
  );
}

// The name props of an icon button: the aria-label and the same native title (the browser's own tooltip on a computer; no MUI Tooltip, which
// would add about 31 KB and on a touch screen open on a long press, in the way of hold-to-talk).
// The error of a dialog ("One dialog pattern" in docs/design/page-dialogs.md): an inline MUI Alert under the fields, read out at once, never a notice only.
export function DialogError({ id, children, sx }) {
  return <Alert id={id} severity="error" role="alert" sx={{ mt: 2, overflowWrap: 'anywhere', ...sx }}>{children}</Alert>;
}

export const named = label => ({ 'aria-label': label, title: label });

// A small rounded label (what MUI's Chip drew here, without its 8 KB): `onClick` makes it a button (ButtonBase: ripple, focus ring).
// `tone` is a palette colour ('primary', 'success', 'error', ...) or 'default'; `filled` fills it with that colour, else it is outlined.
export function Pill({ label, tone = 'default', filled = false, onClick, sx, ...props }) {
  const color = tone === 'default' ? 'text.primary' : `${tone}.main`;
  const look = {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', boxSizing: 'border-box', height: 24, px: 1.25, borderRadius: 12,
    fontSize: 13, lineHeight: 1, whiteSpace: 'nowrap', border: 1, verticalAlign: 'middle', fontFamily: 'inherit',
    ...(filled
      ? { bgcolor: tone === 'default' ? 'action.selected' : `${tone}.main`, color: tone === 'default' ? 'text.primary' : `${tone}.contrastText`, borderColor: 'transparent' }
      : { bgcolor: 'transparent', color, borderColor: tone === 'default' ? 'divider' : color }),
    ...sx,
  };
  if (!onClick) return <Box component="span" sx={look} {...props}>{label}</Box>;
  return <ButtonBase onClick={onClick} sx={{ ...look, '&:hover': { filter: 'brightness(1.15)' }, '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.main', outlineOffset: 2 } }} {...props}>{label}</ButtonBase>;
}

// MUI's Badge whose count pulses once when it changes from one number to another ("The page's own motion" in docs/design/page-motion.md); its
// appearing and going are MUI's own. The count badges of the navigation and of the phone's Tasks button.
export function PulseBadge({ badgeContent, ...props }) {
  const ref = useRef(null);
  usePulse(() => ref.current && ref.current.querySelector('.MuiBadge-badge'), Number(badgeContent) || 0);
  return <Badge ref={ref} badgeContent={badgeContent} {...props} />;
}

// A part that opens and closes in place (More options, Advanced): instead of MUI's Collapse, which animates the height (a layout every frame), the
// room is made at once and the content fades in; it closes at once ("The page's own motion" in docs/design/page-motion.md). Closed, it stays mounted
// but hidden unless `unmountOnExit`.
export function Reveal({ in: open, unmountOnExit = false, children, ...props }) {
  const ref = useRef(null);
  const was = useRef(open);
  useLayoutEffect(() => {
    if (open && !was.current && ref.current) arrive(ref.current);
    was.current = open;
  }, [open]);
  if (!open && unmountOnExit) return null;
  return <Box ref={ref} hidden={!open} {...props}>{children}</Box>;
}
