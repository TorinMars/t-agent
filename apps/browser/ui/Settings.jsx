import { useCallback, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Paper from '@mui/material/Paper';
import Radio from '@mui/material/Radio';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import searchEngines from '../main/search-engines.js';
import { PageShell } from './PageShell.jsx';

const { ENGINES, CUSTOM, checkCustomUrl } = searchEngines;
const CHOICES = [...ENGINES, { id: CUSTOM, name: 'Custom' }];

// tagent-browser://settings: the search engine of the address field. A radio row takes effect at once; Custom without a saved address takes
// effect when an address is saved. The main process checks every change again (search-engines.js).
export function Settings({ api }) {
  const [saved, setSaved] = useState(null); // the choice in effect
  const [picked, setPicked] = useState(null); // the row that is marked
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const show = useCallback(search => { setSaved(search); setPicked(search.engine); setUrl(search.customUrl); }, []);
  const load = useCallback(() => api.settings.state().then(state => show(state.search)).catch(() => setError('The settings cannot be read')), [api, show]);
  useEffect(() => { load(); return api.data.on('settings', load); }, [api, load]);

  const send = choice => api.settings.setSearch(choice)
    .then(result => {
      if (result.ok) { show(result.search); setError(''); setDone(choice.customUrl !== undefined); } else { setError(result.error); setDone(false); if (choice.customUrl === undefined) show(result.search); }
    })
    .catch(() => setError('The setting could not be saved'));

  const pick = engine => {
    setPicked(engine);
    setError('');
    setDone(false);
    if (engine !== CUSTOM) send({ engine });
    else if (saved.customUrl) send({ engine });
  };
  const save = event => {
    event.preventDefault();
    const checked = checkCustomUrl(url);
    if (!checked.ok) { setError(checked.error); setDone(false); return; }
    send({ engine: CUSTOM, customUrl: checked.url });
  };

  return (
    <PageShell title="Settings" icon="setting">
      {saved && (
        <Paper variant="outlined" component="section" aria-labelledby="searchTitle" sx={{ pt: 2, pb: 1 }}>
          <Typography id="searchTitle" variant="subtitle1" component="h2" sx={{ px: 2, pb: 1 }}>Search engine</Typography>
          <List disablePadding role="radiogroup" aria-labelledby="searchTitle">
            {CHOICES.map(choice => (
              <ListItemButton key={choice.id} className="engine" data-engine={choice.id} role="radio" aria-checked={picked === choice.id} onClick={() => pick(choice.id)} sx={{ minHeight: 48, py: 0.5 }}>
                <ListItemIcon sx={{ minWidth: 56 }}><Radio edge="start" checked={picked === choice.id} tabIndex={-1} disableRipple inputProps={{ 'aria-hidden': true }} /></ListItemIcon>
                <ListItemText primary={choice.name} />
              </ListItemButton>
            ))}
          </List>
          {picked === CUSTOM && (
            <Box component="form" id="customForm" noValidate onSubmit={save} sx={{ display: 'flex', alignItems: 'flex-start', gap: 2, pl: 9, pr: 2, py: 1 }}>
              <TextField
                id="customUrl"
                label="Search address"
                placeholder="https://example.com/search?q=%s"
                value={url}
                onChange={event => { setUrl(event.target.value); setError(''); setDone(false); }}
                error={Boolean(error)}
                helperText={error || (done ? 'Saved' : 'Write %s where the search words go')}
                autoComplete="off"
                autoFocus={!saved.customUrl}
                fullWidth
                size="small"
                slotProps={{ htmlInput: { spellCheck: false }, inputLabel: { shrink: true } }}
              />
              <Button id="saveCustom" type="submit" variant="contained" disableElevation sx={{ height: 40, flex: 'none' }}>Save</Button>
            </Box>
          )}
          {picked !== CUSTOM && error && <Typography role="alert" color="error" sx={{ px: 2, py: 1 }}>{error}</Typography>}
        </Paper>
      )}
      {!saved && error && <Typography role="alert" color="error">{error}</Typography>}
    </PageShell>
  );
}
