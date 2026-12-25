import { useContext, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { api, keep, t } from './common.jsx';
import { REGISTRY } from './apps-registry.mjs';
import { controlName, groupKey } from './usage-names.mjs';
import { Feedback, Group, Hint, SettingsNav, failure, useFeedback } from './Form.jsx';
import { HowItWorks, NoteRow, RowAnchor, RowNotes, SettingsPart, SwitchSettingRow, ThingRow } from './SettingRows.jsx';
import { InTab } from './DeviceTarget.jsx';
import { ScopeLabel } from './ScopeLabel.jsx';
import { UsageTime } from './UsageTime.jsx';
import { TOUCH } from './theme.mjs';

// The button part of Settings › Advanced › Usage recording, as rows ("Usage data" in docs/design/usage-data.md): the switch "Record button use" (one choice for every linked engine:
// the settings sync group usage-record, so it is drawn for the Shared tab), the most pressed controls of the last 30 days (all, computer or phone), the
// controls shown but not pressed in that time, and the store (count, size, where it is kept, Clear, Export JSON). The data is one set for the linked
// normal engines ("Merged across linked devices"), so the parts are the same in every tab. It reads GET /api/ui-events/settings and /summary each
// time it opens; the switch is saved at once (PUT) and tells this page's recorder through `usageRecording` (usage-track.mjs).

// The apps' own titles name the rail's and the bottom bar's items.
const APP_TITLES = Object.fromEntries(REGISTRY.map(app => [app.id, app.title]));
export const nameOf = key => controlName(key, t, APP_TITLES);
// Readable names of the surfaces (usage-track.mjs `surfaceOf`).
const SURFACES = {
  header: 'Header', rail: 'Rail', 'bottom-nav': 'Bottom navigation', 'bottom-row': 'Bottom row', 'tool-row': 'Tool row', 'key-row': 'Key row', keyboard: 'On-screen keyboard',
  'task-list': 'Task list', 'task-menu': 'Session menu', attention: 'T-Attention', switcher: 'Switcher', columns: 'Columns', maps: 'Mind maps', design: 'Docs', files: 'Files',
  chat: 'Chat', notice: 'Notice', page: 'Page', settings: 'Settings', 'menu:commands': 'Saved commands', terminal: 'Terminal', notebook: 'Notebook',
  learn: 'Learn', 'learn:mode': 'Learn mode', 'learn:coach': 'Learn coach', 'learn:listen': 'Learn listen', 'learn:ask': 'Learn ask', 'learn:chat': 'Learn chat',
};
export function surfaceName(surface) {
  if (Object.hasOwn(SURFACES, surface)) return t(SURFACES[surface]);
  const kind = surface.split(':')[0];
  return t({ settings: 'Settings', dialog: 'Dialog', menu: 'Menu' }[kind] || surface);
}
const LAYOUT_NAMES = { wide: 'computer', narrow: 'phone' };
const FILTERS = [['', 'All'], ['wide', 'Computer'], ['narrow', 'Phone']];

// Where the data is kept (`where` of the summary), as one sentence.
export function whereText(where) {
  const place = where && typeof where === 'object' ? where : {};
  if (place.hands_over && place.home_name) {
    if (place.home_online) return t(`Kept on ${keep(place.home_name)}. This company computer hands its presses over and keeps none.`);
    return t(`Kept on ${keep(place.home_name)}, which can't be reached right now. ${place.waiting || 0} presses wait on this computer and move there when it is back.`);
  }
  const names = Array.isArray(place.shared_with) ? place.shared_with.filter(name => typeof name === 'string' && name) : [];
  if (names.length) return t(`Kept on this machine and on ${names.map(keep).join(', ')}, as one set.`);
  return t('Kept on this machine only.');
}

const size = bytes => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const day = at => new Date(at).toISOString().slice(0, 10);

// One bar of "Most used": the name, the surface (with the layout when every press was on one), a bar relative to the first one and the count. On a
// computer one row of four columns, as in the mockup; on a phone the name, the surface and the count on one line and the bar under them.
function UsageBar({ entry, max, filter, wide }) {
  const surface = entry.surfaces[0] ? entry.surfaces[0].surface : 'page';
  const only = !filter && entry.layouts ? Object.entries(entry.layouts).filter(([, n]) => n > 0).map(([layout]) => layout) : [];
  const where = only.length === 1 ? `${surfaceName(surface)} · ${t(LAYOUT_NAMES[only[0]])}` : surfaceName(surface);
  const share = max ? Math.max(2, Math.round((entry.count / max) * 100)) : 0;
  return (
    <Box
      component="li" className="h5-usage-row"
      sx={wide ? { display: 'grid', gridTemplateColumns: 'minmax(0, 200px) 150px minmax(0, 1fr) 56px', alignItems: 'center', columnGap: 1.5, minHeight: 32 }
        : { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto 48px', gridTemplateAreas: '"name where count" "bar bar bar"', alignItems: 'center', columnGap: 1, rowGap: 0.5, py: 0.75 }}
    >
      <Typography variant="body2" className="h5-usage-name" noWrap sx={{ gridArea: wide ? undefined : 'name' }}>{nameOf(entry.key)}</Typography>
      <Typography variant="caption" color="text.secondary" className="h5-usage-surface" noWrap sx={{ gridArea: wide ? undefined : 'where' }}>{where}</Typography>
      <Box aria-hidden="true" sx={{ gridArea: wide ? undefined : 'bar', height: 8, borderRadius: 1, bgcolor: 'action.hover', overflow: 'hidden' }}>
        <Box className="h5-usage-bar" sx={{ width: `${share}%`, height: '100%', borderRadius: 1, bgcolor: 'primary.main' }} />
      </Box>
      <Typography variant="body2" className="h5-usage-count" sx={{ gridArea: wide ? undefined : 'count', textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: 'text.primary' }}>{entry.count.toLocaleString('en')}</Typography>
    </Box>
  );
}

// Rows that count the same control (every object's row of a list, recorded before the id was cut) are one: their counts, surfaces and layouts added up.
export function mergeTop(top) {
  const rows = new Map();
  for (const entry of top) {
    const key = groupKey(entry.key);
    const found = rows.get(key);
    if (!found) { rows.set(key, { ...entry, key }); continue; }
    found.count += entry.count;
    const layouts = { ...(found.layouts || {}) };
    for (const [layout, count] of Object.entries(entry.layouts || {})) layouts[layout] = (layouts[layout] || 0) + count;
    found.layouts = layouts;
  }
  return [...rows.values()].sort((a, b) => b.count - a.count);
}
export function mergeUnused(unused) {
  const rows = new Map();
  for (const entry of unused) {
    const key = groupKey(entry.key);
    const id = `${key}|${entry.surface}`;
    const found = rows.get(id);
    if (found) found.layouts = [...new Set([...found.layouts, ...entry.layouts])];
    else rows.set(id, { ...entry, key });
  }
  return [...rows.values()];
}
// How many chips of the unused controls are shown before "Show all".
const UNUSED_SHOWN = 12;

// The chips of "Not used in 30 days": a key that is left unused on one layout only says which, and one unused on several surfaces says where.
function unusedChips(unused, filter) {
  const perKey = new Map();
  for (const entry of unused) perKey.set(entry.key, (perKey.get(entry.key) || 0) + 1);
  return unused.map(entry => {
    const notes = [];
    if (perKey.get(entry.key) > 1) notes.push(surfaceName(entry.surface));
    if (!filter && entry.layouts.length === 1) notes.push(t(LAYOUT_NAMES[entry.layouts[0]]));
    return { id: `${entry.key}|${entry.surface}`, label: notes.length ? `${nameOf(entry.key)} (${notes.join(', ')})` : nameOf(entry.key) };
  });
}

// "Usage recording" (Settings › Advanced; `usage-recording` in settings-groups.mjs): the switch "Record button use", the most used buttons, the unused ones and the store of the
// button data, then the switch "Record time" with the clearing and export of the time data (UsageTime.jsx, `only` "record"). The Time view and Memories are the pages of
// their apps (Settings › Apps); turning those apps off does not stop the recording here.
export function UsageRecordingGroup({ ui, request }) {
  const [opened, setOpened] = useState(0);
  return (
    <Group id="usage-recording" title="Usage recording" onOpen={() => setOpened(count => count + 1)} request={request}>
      <UsageParts ui={ui} opened={opened} />
      <UsageTime ui={ui} opened={opened} shown only="record" />
    </Group>
  );
}

function UsageParts({ ui, opened }) {
  const nav = useContext(SettingsNav);
  const wide = !nav || nav.wide;
  const [enabled, setEnabled] = useState(null);
  const [filter, setFilter] = useState('');
  const [summary, setSummary] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [allUnused, setAllUnused] = useState(false);
  const [feedback, say] = useFeedback();
  const load = async (layout = filter) => {
    try {
      const [setting, data] = await Promise.all([api('GET', '/api/ui-events/settings'), api('GET', `/api/ui-events/summary?days=30${layout ? `&layout=${layout}` : ''}`)]);
      setEnabled(Boolean(setting && setting.enabled));
      setSummary(data);
      say('');
    } catch (error) { say(failure(error), true); }
  };
  // Read each time the group is shown (`opened` counts the openings; the parts mount once and stay mounted).
  useEffect(() => { if (opened) void load(); }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps -- load only reads
  // A refusal throws: the switch row puts the stored value back and says why on the row.
  const change = async on => {
    const saved = await api('PUT', '/api/ui-events/settings', { enabled: on });
    const now = Boolean(saved && saved.enabled);
    setEnabled(now);
    ui.set({ usageRecording: now });
  };
  const choose = (event, value) => { if (value === null) return; setFilter(value); void load(value); };
  const clear = async () => {
    setBusy(true);
    try { await api('DELETE', '/api/ui-events'); setConfirming(false); await load(); say('Usage data cleared'); }
    catch (error) { say(failure(error), true); }
    finally { setBusy(false); }
  };
  const top = summary ? mergeTop(summary.top) : [];
  const max = top.length ? top[0].count : 0;
  const chips = summary ? unusedChips(mergeUnused(summary.unused || []), filter) : [];
  const data = summary ? summary.data : null;
  const dataLine = !data ? '' : [
    data.count ? t(`${data.count.toLocaleString('en')} events since ${day(data.first_at)}`) : t('No events yet'),
    t(`kept for ${data.retention_days} days`),
    size(data.bytes || 0),
  ].join(' · ');
  return (
    <>
      <SettingsPart sec="usage-record" title="Button use">
        <InTab part="usage-record">
          <SwitchSettingRow
            inputId="h5-usage-enabled" title={t('Record button use')} titleId="h5-usage-enabled-title" checked={Boolean(enabled)} disabled={enabled === null} save={change}
            desc={t('Which button, where and when; never what you type. It stays on your machines.')}
            side={<ScopeLabel id="usage-record" scope="shared" />}
          />
          <RowNotes>
            <HowItWorks textId="h5-usage-record-how">{t('Records which button was pressed, where, and when. Never what you type, task names or terminal text. Nothing is sent to any outside service.')}</HowItWorks>
          </RowNotes>
        </InTab>
        <RowAnchor sec="usage-store">
          <ThingRow
            stack name={t('Data')} nameProps={{ id: 'h5-sec-usage-store-title', translate: undefined }}
            desc={(
              <>
                <span id="h5-usage-data">{dataLine}</span>
                {summary ? <>{dataLine ? ' · ' : ''}<span id="h5-usage-where">{whereText(summary.where)}</span></> : null}
              </>
            )}
            actions={(
              <>
                <Button id="h5-usage-clear" color="error" disabled={busy || !data || !data.count} onClick={() => setConfirming(true)}>{t('Clear')}</Button>
                <Button id="h5-usage-export" component="a" href="/api/ui-events/export" download={`t-agent-usage-${day(Date.now())}.json`}>{t('Export JSON')}</Button>
              </>
            )}
            note={<Feedback id="h5-usage-feedback" feedback={feedback} />}
          />
        </RowAnchor>
      </SettingsPart>
      <SettingsPart
        sec="usage-top" title="Most used · last 30 days"
        aside={(
          <ToggleButtonGroup id="h5-usage-layout" size="small" color="primary" exclusive value={filter} onChange={choose} aria-label={t('Layout')} sx={{ ml: 'auto' }}>
            {FILTERS.map(([value, label]) => <ToggleButton key={label} id={`h5-usage-layout-${label.toLowerCase()}`} value={value} sx={{ px: 1.25, py: 0.25, [TOUCH]: { minHeight: 44, minWidth: 44 } }}>{t(label)}</ToggleButton>)}
          </ToggleButtonGroup>
        )}
      >
        <NoteRow>
          {top.length ? (
            <Box component="ol" id="h5-usage-top" aria-labelledby="h5-sec-usage-top-title" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column' }}>
              {top.map(entry => <UsageBar key={entry.key} entry={entry} max={max} filter={filter} wide={wide} />)}
            </Box>
          ) : <Hint id="h5-usage-top-empty">{t(summary ? 'No button presses recorded in this time.' : 'Loading…')}</Hint>}
        </NoteRow>
      </SettingsPart>
      <SettingsPart sec="usage-unused" title="Not used in 30 days" hint={<Hint>{t('Candidates to move into a menu.')}</Hint>}>
        <NoteRow>
          {chips.length ? (
            <Box id="h5-usage-unused" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, py: 0.5 }}>
              {(allUnused ? chips : chips.slice(0, UNUSED_SHOWN)).map(chip => <Chip key={chip.id} size="small" className="h5-usage-chip" label={chip.label} variant="outlined" />)}
            </Box>
          ) : <Hint id="h5-usage-unused-empty">{t(summary ? 'Every control shown in this time was used.' : 'Loading…')}</Hint>}
          {chips.length > UNUSED_SHOWN ? (
            <Button id="h5-usage-unused-more" size="small" aria-expanded={allUnused} aria-controls="h5-usage-unused" sx={{ alignSelf: 'flex-start' }} onClick={() => setAllUnused(value => !value)}>
              {allUnused ? t('Show less') : t(`Show all ${chips.length} controls`)}
            </Button>
          ) : null}
        </NoteRow>
      </SettingsPart>
      <Dialog id="h5-usage-clear-dialog" open={confirming} onClose={() => setConfirming(false)} fullWidth maxWidth="xs" aria-labelledby="h5-usage-clear-title" aria-describedby="h5-usage-clear-text">
        <DialogTitle id="h5-usage-clear-title">{t('Clear usage data?')}</DialogTitle>
        <DialogContent>
          <DialogContentText id="h5-usage-clear-text" variant="body2">{t('Every recorded button press and the list of controls seen are deleted, here and on the linked machines that keep the same data. This cannot be undone.')}</DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button id="h5-usage-clear-cancel" autoFocus onClick={() => setConfirming(false)}>{t('Cancel')}</Button>
          <Button id="h5-usage-clear-confirm" color="error" disabled={busy} onClick={() => void clear()}>{t('Clear')}</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
