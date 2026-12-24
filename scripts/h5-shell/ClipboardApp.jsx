import { useCallback, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import Typography from '@mui/material/Typography';
import TextField from './TextField.jsx';
import { api, errorText, named, t, tfill, keep } from './common.jsx';
import { Actions, Hint, Section, SwitchRow } from './Form.jsx';
import { AppSheet } from './AppSheet.jsx';
import { agoWords } from './ago.mjs';
import { Icon } from './Icons.jsx';
import { copyText } from './copy-text.mjs';
import { DENSE_FIELD, DENSE_ROW, POINTER, ROW_BUTTON, ROW_META } from './dense-rows.mjs';
import { isApp } from './store.mjs';
import { CLIPBOARD_URL, changed, changesUrl, deviceUrl, entryUrl, imageUrl, listUrl, pinUrl, sourceName, stateText } from './clipboard-model.mjs';

// The Shared clipboard app (docs/design/shared-clipboard.md): the pinned entries, then the history newest first, with pin, copy, delete and clear all,
// and the switch of every device.
// While `active` it follows the changes with a long poll of GET api/clipboard/changes.
function useDevices(active) {
  const [devices, setDevices] = useState(null);
  const read = useCallback(async () => {
    try { setDevices((await api('GET', `${CLIPBOARD_URL}/devices`)).devices); } catch { /* the next read */ }
  }, []);
  useEffect(() => {
    if (!active) return undefined;
    void read();
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') void read(); }, 10_000);
    return () => clearInterval(timer);
  }, [active, read]);
  return [devices, setDevices];
}

export function ClipboardDevices({ ui, active }) {
  const [devices, setDevices] = useDevices(active);
  const [busy, setBusy] = useState(false);
  const toggle = async (device, share) => {
    setBusy(true);
    try { setDevices((await api('PUT', deviceUrl(device.instance_id), { share })).devices); } catch (error) { ui.notify(`${t('Could not change the device')}: ${errorText(error)}`, 'error'); } finally { setBusy(false); }
  };
  return (
    <Section id="clipboard" title="Devices">
      <Hint>{t('Share this device\'s clipboard. Everything that is copied is kept, passwords from password managers included.')}</Hint>
      {devices ? devices.map(device => (
        <SwitchRow
          key={device.instance_id || device.name} id={`h5-clip-device-${device.instance_id}`} className="h5-clip-device" data-instance={device.instance_id}
          label={device.self ? `${keep(device.name)} (${t('this computer')})` : keep(device.name)} secondary={t(stateText(device))}
          inputLabel={tfill('Share the clipboard of {1}', keep(device.name))}
          checked={device.share !== false && device.supported !== false && device.share !== null}
          disabled={busy || !device.instance_id || device.share === null || device.share === undefined}
          onChange={share => void toggle(device, share)}
        />
      )) : <Hint>{t('Loading…')}</Hint>}
    </Section>
  );
}

// The small labels over the two groups of the list.
const GROUP_SX = { display: 'block', listStyle: 'none', lineHeight: 2, mt: 0.5 };

// The image of an entry as PNG (the one image type the browsers can put on the clipboard).
async function pngBlob(id) {
  const blob = await (await fetch(imageUrl(id), { credentials: 'same-origin' })).blob();
  if (blob.type === 'image/png') return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  return new Promise((resolve, reject) => canvas.toBlob(out => (out ? resolve(out) : reject(new Error('image'))), 'image/png'));
}

async function copyEntry(entry) {
  if (entry.kind === 'image') {
    if (!navigator.clipboard || !window.ClipboardItem) return false;
    // The item takes a promise, so the write stays in the tap (Safari).
    await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': pngBlob(entry.id) })]);
    return true;
  }
  const text = entry.truncated ? (await api('GET', entryUrl(entry.id))).entry.text : entry.text;
  return copyText(text);
}

const readBase64 = blob => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

export function ClipboardHistory({ ui, active }) {
  const [data, setData] = useState(null);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(50);
  const [devices] = useDevices(active);
  const latest = useRef(0);
  const view = useRef({ query: '', limit: 50 });
  view.current = { query, limit };
  const read = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const next = await api('GET', listUrl({ q: view.current.query, limit: view.current.limit }));
      if (mine === latest.current) setData(next);
      return next;
    } catch (error) {
      if (mine === latest.current) setData({ failed: errorText(error), entries: [] });
      return null;
    }
  }, []);
  useEffect(() => { if (active) void read(); }, [active, query, limit, read]);
  useEffect(() => {
    if (!active) return undefined;
    let alive = true;
    const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });
    (async () => {
      let seq = null;
      while (alive) {
        if (document.visibilityState === 'hidden') { await wait(1000); continue; }
        try {
          if (seq === null) { const first = await api('GET', listUrl({ limit: 1 })); seq = first.seq; continue; }
          const answer = await api('GET', changesUrl(seq));
          if (alive && changed(answer, seq)) { seq = answer.seq; await read(); }
        } catch { await wait(3000); }
      }
    })();
    return () => { alive = false; };
  }, [active, read]);

  const add = useCallback(async body => {
    try {
      await api('POST', CLIPBOARD_URL, { ...body, source: { kind: 'web' } });
      await read();
      ui.notify(t('Added to the shared clipboard'), 'success');
    } catch (error) { ui.notify(`${t('Could not add to the clipboard')}: ${errorText(error)}`, 'error'); }
  }, [read, ui]);
  const addBlob = useCallback(async blob => add({ kind: 'image', data: await readBase64(blob) }), [add]);

  // Ctrl or Cmd+V on the app adds what is pasted (also on a plain HTTP address, where the button cannot read the clipboard).
  useEffect(() => {
    if (!active) return undefined;
    const paste = event => {
      if (/^(input|textarea)$/i.test((event.target && event.target.tagName) || '') || !event.clipboardData) return;
      const file = [...event.clipboardData.items].find(item => item.kind === 'file' && item.type.startsWith('image/'));
      const text = event.clipboardData.getData('text/plain');
      if (file) { event.preventDefault(); void addBlob(file.getAsFile()); } else if (text) { event.preventDefault(); void add({ kind: 'text', text }); }
    };
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  }, [active, add, addBlob]);

  const addFromDevice = async () => {
    try {
      if (navigator.clipboard && navigator.clipboard.read) {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const image = item.types.find(type => type.startsWith('image/'));
          if (image) { await addBlob(await item.getType(image)); return; }
          if (item.types.includes('text/plain')) { await add({ kind: 'text', text: await (await item.getType('text/plain')).text() }); return; }
        }
      } else {
        const text = await navigator.clipboard.readText();
        if (text) { await add({ kind: 'text', text }); return; }
      }
      ui.notify(t('This device\'s clipboard has no text or image'), 'info');
    } catch { ui.notify(t('This browser cannot read the clipboard here: press Ctrl or Cmd+V on this page instead'), 'info'); }
  };
  const copy = async entry => {
    let done = false;
    try { done = await copyEntry(entry); } catch { done = false; }
    ui.notify(t(done ? 'Copied' : 'This browser cannot copy it here'), done ? 'success' : 'error');
  };
  const remove = async entry => {
    try {
      await ui.undoableDelete.run({
        text: t('Entry deleted'),
        remove: () => api('DELETE', entryUrl(entry.id)),
        restore: async () => { await api('POST', `${entryUrl(entry.id)}/restore`); await read(); },
        gone: () => void read(),
      });
    } catch (error) { ui.notify(`${t('Could not delete the entry')}: ${errorText(error)}`, 'error'); }
  };
  const pin = async (entry, pinned) => {
    try {
      const answer = await api('PUT', pinUrl(entry.id), { pinned });
      await read();
      ui.notify(pinned ? tfill('Pinned as {1}', answer.entry.pin.toUpperCase()) : t('Unpinned'), 'success');
    } catch (error) { ui.notify(errorText(error), 'error'); }
  };
  const clearAll = async () => {
    const pins = Boolean(data.pins && data.pins.length);
    const answer = await ui.confirm({
      title: t('Clear the whole history?'), confirmLabel: t('Clear all'), destructive: true, extraLabel: pins ? t('Clear unpinned') : '', extraDestructive: true, extraTrack: 'h5-clip-clear-unpinned',
      body: [t('Every entry is removed from every linked device. This cannot be undone.'), ...(pins ? [t('Clear unpinned keeps the pinned entries.')] : [])],
    });
    if (!answer) return;
    try { await api('DELETE', answer === 'extra' ? `${CLIPBOARD_URL}?keep=pins` : CLIPBOARD_URL); await read(); } catch (error) { ui.notify(`${t('Could not clear the history')}: ${errorText(error)}`, 'error'); }
  };
  const row = entry => (
    <ListItem key={entry.id} className="h5-clip-entry" data-id={entry.id} data-pin={entry.pin || undefined} disableGutters divider sx={{ alignItems: 'flex-start', gap: 1, [POINTER]: { alignItems: 'center', gap: 0.5, py: 0, minHeight: DENSE_ROW.line } }}>
      <Box sx={{ flex: '1 1 auto', minWidth: 0, py: 0.5, [POINTER]: { display: 'flex', alignItems: 'center', gap: 1, py: '1px' } }}>
        {entry.kind === 'image' ? (
          <Box component="img" className="h5-clip-image" src={imageUrl(entry.id)} alt={t('Copied image')} loading="lazy" sx={{ display: 'block', maxWidth: '100%', maxHeight: 120, borderRadius: 1, [POINTER]: { maxHeight: 40, minWidth: 0, mr: 'auto' } }} />
        ) : (
          <Typography className="h5-clip-text" variant="body2" translate="no" title={entry.text.slice(0, 600)} sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 3, overflow: 'hidden', [POINTER]: { flex: '1 1 0', minWidth: 0, lineHeight: DENSE_ROW.text, WebkitLineClamp: 2 } }}>{entry.text.slice(0, 600)}</Typography>
        )}
        <Typography className="h5-clip-meta" variant="caption" color="text.secondary" component="div" sx={{ overflowWrap: 'anywhere', ...ROW_META }}>
          {entry.pin ? <Box component="span" className="h5-clip-letter" translate="no" sx={{ display: 'inline-block', minWidth: 16, px: 0.5, mr: 0.75, textAlign: 'center', border: 1, borderColor: 'divider', borderRadius: 0.5, color: 'text.primary' }}>{entry.pin.toUpperCase()}</Box> : null}
          {keep(sourceName(entry, devices))} · {agoWords(new Date(entry.created_at).toISOString(), t)}
        </Typography>
      </Box>
      <IconButton className="h5-clip-pin" color={entry.pin ? 'primary' : 'default'} onClick={() => void pin(entry, !entry.pin)} sx={ROW_BUTTON} {...named(t(entry.pin ? 'Unpin' : 'Pin'))}><Icon name="pushpin" size={22} /></IconButton>
      <IconButton className="h5-clip-copy" onClick={() => void copy(entry)} sx={ROW_BUTTON} {...named(t('Copy'))}><Icon name="copy" size={22} /></IconButton>
      <IconButton className="h5-clip-delete" onClick={() => void remove(entry)} sx={ROW_BUTTON} {...named(t('Delete'))}><Icon name="delete" size={22} /></IconButton>
    </ListItem>
  );

  if (!data) return <Section id="clipboard-history"><Hint>{t('Loading…')}</Hint></Section>;
  // The engine lists the pinned entries first.
  const pinned = data.entries.filter(entry => entry.pin);
  const rest = data.entries.filter(entry => !entry.pin);
  return (
    <Section id="clipboard-history" title="History" sx={{ [POINTER]: { p: 1, gap: 0.5 } }}>
      {data.failed ? <Hint id="h5-clip-failed">{data.failed}</Hint> : null}
      {data.history_panel ? <Hint id="h5-clip-panel-hint">{t('On this Mac: Shift+Command+V opens the history at the pointer.')}</Hint> : null}
      {/* With a pointer the search and the button share one line; in touch input mode the box is not there for the layout. */}
      <Box sx={{ display: 'contents', [POINTER]: { display: 'flex', alignItems: 'center', gap: 1, py: 0.5 } }}>
        <TextField id="h5-clip-search" label={t('Search')} value={query} onChange={event => { setQuery(event.target.value); setLimit(50); }} fullWidth size="small" sx={DENSE_FIELD} />
        <Actions sx={{ flex: '0 0 auto' }}>
          <Button id="h5-clip-add" onClick={() => void addFromDevice()}>{t('Add from this device')}</Button>
        </Actions>
      </Box>
      {data.entries.length ? (
        <List id="h5-clip-list" disablePadding>
          {pinned.length ? <Typography className="h5-clip-group" variant="overline" color="text.secondary" component="li" sx={GROUP_SX}>{t('Pinned entries')}</Typography> : null}
          {pinned.map(row)}
          {pinned.length && rest.length ? <Typography className="h5-clip-group" variant="overline" color="text.secondary" component="li" sx={GROUP_SX}>{t('Recent')}</Typography> : null}
          {rest.map(row)}
        </List>
      ) : <Hint id="h5-clip-empty">{t(query.trim() ? 'Nothing matches' : 'Nothing has been copied yet')}</Hint>}
      <Actions>
        {data.more ? <Button id="h5-clip-more" onClick={() => setLimit(value => Math.min(200, value + 50))}>{t('Show more')}</Button> : null}
        <Button id="h5-clip-clear" color="error" onClick={() => void clearAll()}>{t('Clear all')}</Button>
      </Actions>
    </Section>
  );
}

export function ClipboardPage({ state, ui }) {
  const open = isApp(state, 'clipboard');
  return (
    <AppSheet id="clipboard" open={open} wide={Boolean(state.wide)} ui={ui} onClose={() => ui.actions.closeClipboard()}>
      <ClipboardHistory ui={ui} active={open} />
      <ClipboardDevices ui={ui} active={open} />
    </AppSheet>
  );
}
