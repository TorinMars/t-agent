import { useCallback, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import Paper from '@mui/material/Paper';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Typography from '@mui/material/Typography';
import { Icon } from '../../../scripts/h5-shell/Icons.jsx';
import { PageShell, Empty, Letter } from './PageShell.jsx';
import { CLEAR_RANGES, dayKind, groupByDay, hostOfUrl, letterOf } from './internal-model.mjs';

const PAGE = 100;

function dayTitle(day) {
  const kind = dayKind(day);
  const long = day.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  return kind === 'today' ? `Today - ${long}` : kind === 'yesterday' ? `Yesterday - ${long}` : long;
}

// The confirmation of "Clear browsing data": it cannot be undone, so it asks (the error colour on the button that clears).
function ClearDialog({ open, onClose, onClear }) {
  const [range, setRange] = useState('day');
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>Clear browsing history</DialogTitle>
      <DialogContent>
        <RadioGroup value={range} onChange={event => setRange(event.target.value)} aria-label="Time range">
          {CLEAR_RANGES.map(item => <FormControlLabel key={item.value} value={item.value} control={<Radio />} label={item.label} />)}
        </RadioGroup>
        <Typography variant="caption" color="text.secondary">This removes the pages you visited from this list and from the address suggestions. It cannot be undone.</Typography>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button id="confirmClear" color="error" onClick={() => onClear(range)}>Clear history</Button>
      </DialogActions>
    </Dialog>
  );
}

// tagent-browser://history: every visit, newest first, in groups by day, with search, remove one, and clear by time range.
export function History({ api }) {
  const [text, setText] = useState('');
  const [entries, setEntries] = useState(null);
  const [more, setMore] = useState(false);
  const [clearing, setClearing] = useState(() => new URLSearchParams(window.location.search).has('clear')); // Settings: "Clear browsing data"
  const latest = useRef(0);

  const load = useCallback(() => {
    const ticket = ++latest.current;
    return api.history.query({ text, limit: PAGE }).then(result => {
      if (ticket !== latest.current) return;
      setEntries(result.entries);
      setMore(result.more);
    }).catch(() => { if (ticket === latest.current) { setEntries([]); setMore(false); } });
  }, [api, text]);
  useEffect(() => { const timer = setTimeout(load, text ? 150 : 0); return () => clearTimeout(timer); }, [load, text]);
  useEffect(() => api.data.on('history', load), [api, load]);

  const loadMore = () => {
    const last = entries[entries.length - 1];
    api.history.query({ text, limit: PAGE, before: last.id }).then(result => { setEntries(current => [...current, ...result.entries]); setMore(result.more); });
  };
  const clear = range => api.history.clear(range).then(() => { setClearing(false); load(); });

  const groups = groupByDay(entries || []);
  return (
    <PageShell
      title="History"
      icon="clockCircle"
      search={{ value: text, placeholder: 'Search history', onChange: setText }}
      actions={<Button id="clearHistory" color="inherit" onClick={() => setClearing(true)}>Clear browsing data</Button>}
    >
      {entries === null ? null : groups.length === 0
        ? <Empty>{text ? 'No matching pages' : 'No history yet'}</Empty>
        : groups.map(group => (
          <Box key={group.key} className="day" sx={{ mb: 3 }}>
            <Typography className="dayTitle" variant="subtitle2" color="text.secondary" sx={{ mb: 1 }}>{dayTitle(group.day)}</Typography>
            <Paper variant="outlined">
              <List disablePadding>
                {group.entries.map(entry => (
                  <ListItem key={entry.id} className="visit" data-id={entry.id} divider sx={{ gap: 2, py: 0.5, minHeight: 56 }}>
                    <Typography className="time" variant="body2" color="text.secondary" sx={{ width: 56, flex: 'none' }}>{new Date(entry.time).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</Typography>
                    <Letter text={letterOf(entry.title, entry.url)} />
                    <Box component="a" className="link" href={entry.url} title={entry.url} sx={{ flex: 1, minWidth: 0, display: 'block', py: 0.5 }}>
                      <Typography className="title" variant="body1" noWrap>{entry.title || entry.url}</Typography>
                      <Typography className="host" variant="caption" color="text.secondary" noWrap component="div">{hostOfUrl(entry.url)}</Typography>
                    </Box>
                    <IconButton className="removeVisit" aria-label="Remove from history" title="Remove from history" onClick={() => api.history.remove(entry.id).then(load)} sx={{ width: 40, height: 40 }}><Icon name="close" size={18} /></IconButton>
                  </ListItem>
                ))}
              </List>
            </Paper>
          </Box>
        ))}
      {more && <Box sx={{ textAlign: 'center' }}><Button id="loadMore" onClick={loadMore}>Show more</Button></Box>}
      <ClearDialog open={clearing} onClose={() => setClearing(false)} onClear={clear} />
    </PageShell>
  );
}
