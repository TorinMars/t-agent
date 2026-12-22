import { useCallback, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemText from '@mui/material/ListItemText';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { PageShell, Empty, Letter } from './PageShell.jsx';
import { permissionLabel, siteRows, letterOf } from './internal-model.mjs';

const STATES = [['ask', 'Ask'], ['allow', 'Allow'], ['block', 'Block']];

// One site: each permission with its state, and Remove.
function Site({ site, kinds, all, change, remove }) {
  return (
    <Paper variant="outlined" component="section" className="site" data-origin={site.origin} sx={{ mb: 2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, px: 2, minHeight: 56 }}>
        <Letter text={letterOf('', site.origin)} />
        <Typography variant="subtitle1" component="h2" translate="no" sx={{ flex: 1, minWidth: 0 }} noWrap>{site.origin}</Typography>
        {Object.keys(site.permissions).length > 0 && <Button className="removeSite" color="inherit" onClick={() => remove(site.origin)}>Remove</Button>}
      </Box>
      <List dense disablePadding>
        {siteRows(site, kinds, all).map(row => (
          <ListItem key={row.kind} className="permission" data-kind={row.kind} sx={{ gap: 2, minHeight: 48 }}>
            <ListItemText primary={permissionLabel(row.kind)} />
            <TextField select size="small" value={row.value} onChange={event => change(site.origin, row.kind, event.target.value)} sx={{ width: 132, flex: 'none' }} slotProps={{ htmlInput: { 'aria-label': permissionLabel(row.kind) } }}>
              {STATES.map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
            </TextField>
          </ListItem>
        ))}
      </List>
    </Paper>
  );
}

// tagent-browser://site-settings: what each site may do. The site of ?origin= comes first with every permission, so it can be set before it asks.
export function SiteSettings({ api, search }) {
  const [state, setState] = useState(null);
  const [resetting, setResetting] = useState(false);
  const [problem, setProblem] = useState('');
  const current = new URLSearchParams(search).get('origin');
  const run = useCallback(promise => promise.then(next => { setState(next); setProblem(''); }).catch(() => setProblem('The site settings cannot be changed')), []);
  useEffect(() => { run(api.siteSettings.list()); }, [api, run]);
  const change = (origin, kind, value) => run(api.siteSettings.set(origin, kind, value));
  const remove = origin => run(api.siteSettings.remove(origin));

  const sites = state ? [...state.sites] : [];
  const at = sites.findIndex(site => site.origin === current);
  const first = current ? (at >= 0 ? sites.splice(at, 1)[0] : { origin: current, permissions: {} }) : null;
  return (
    <PageShell
      title="Site settings"
      icon="setting"
      actions={<Button id="resetSites" color="inherit" disabled={!state || !state.sites.length} onClick={() => setResetting(true)}>Reset all</Button>}
    >
      {problem && <Typography role="alert" color="error.main" sx={{ pb: 2 }}>{problem}</Typography>}
      {first && state && <Site site={first} kinds={state.kinds} all change={change} remove={remove} />}
      {sites.map(site => <Site key={site.origin} site={site} kinds={state.kinds} change={change} remove={remove} />)}
      {state && !first && !sites.length && <Empty>No site has a saved choice. Sites ask when they need something.</Empty>}
      <Dialog open={resetting} onClose={() => setResetting(false)} fullWidth maxWidth="xs">
        <DialogTitle>Reset all site permissions?</DialogTitle>
        <DialogContent><Typography variant="body2" color="text.secondary">Every site asks again the next time it needs something.</Typography></DialogContent>
        <DialogActions>
          <Button onClick={() => setResetting(false)}>Cancel</Button>
          <Button id="confirmReset" color="error" onClick={() => { setResetting(false); run(api.siteSettings.reset()); }}>Reset all</Button>
        </DialogActions>
      </Dialog>
    </PageShell>
  );
}
