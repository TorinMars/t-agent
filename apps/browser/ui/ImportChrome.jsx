import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { PageShell, Empty } from './PageShell.jsx';

// What one import did, a line each.
export function resultLines(result) {
  const lines = [];
  const { bookmarks, history } = result;
  if (bookmarks) {
    lines.push(`Bookmarks added: ${bookmarks.added}`, `Folders added: ${bookmarks.folders}`, `Duplicates skipped: ${bookmarks.duplicates}`);
    if (bookmarks.unsupported) lines.push(`Addresses that cannot be bookmarked: ${bookmarks.unsupported}`);
    if (bookmarks.full) lines.push(`Left out, the bookmark list is full: ${bookmarks.full}`);
  }
  if (history) lines.push(`Visits added: ${history.added}`, `Visits already there: ${history.duplicates}`);
  return lines;
}

const FAILURES = { profile: 'This Chrome profile was not found', bookmarks: 'The bookmarks could not be read', history: 'The history could not be read' };

// tagent-browser://import: choose a Chrome profile and what to take from it. Passwords are not imported; the page says where they go.
export function ImportChrome({ api }) {
  const [profiles, setProfiles] = useState(null);
  const [profile, setProfile] = useState('');
  const [want, setWant] = useState({ bookmarks: true, history: true });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  useEffect(() => {
    api.importChrome.profiles().then(list => { setProfiles(list); setProfile(list.length ? list[0].id : ''); }).catch(() => setProfiles([]));
  }, [api]);

  const submit = event => {
    event.preventDefault();
    setBusy(true);
    setResult(null);
    api.importChrome.run({ profile, ...want })
      .then(answer => setResult(answer || { errors: ['profile'] }))
      .catch(() => setResult({ errors: ['profile'] }))
      .finally(() => setBusy(false));
  };
  const box = (key, label) => <FormControlLabel control={<Checkbox id={`import-${key}`} checked={want[key]} onChange={event => setWant({ ...want, [key]: event.target.checked })} />} label={label} />;

  return (
    <PageShell title="Import from Chrome" icon="download">
      <Box sx={{ maxWidth: 560, mx: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
        {profiles !== null && !profiles.length && <Empty>No Chrome profile was found on this computer</Empty>}
        {profiles !== null && profiles.length > 0 && (
          <Paper component="form" variant="outlined" onSubmit={submit} sx={{ p: 2, display: 'flex', flexDirection: 'column', gap: 1 }}>
            <TextField id="importProfile" select label="Chrome profile" size="small" value={profile} onChange={event => setProfile(event.target.value)}>
              {profiles.map(item => <MenuItem key={item.id} value={item.id}><span translate="no">{item.name}</span></MenuItem>)}
            </TextField>
            {box('bookmarks', 'Bookmarks')}
            {box('history', 'History')}
            <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button id="runImport" type="submit" variant="contained" disableElevation disabled={busy || (!want.bookmarks && !want.history)}>{busy ? 'Importing...' : 'Import'}</Button>
            </Box>
          </Paper>
        )}
        {result && result.errors.map(name => <Alert key={name} severity="error" variant="outlined">{FAILURES[name]}</Alert>)}
        {result && (result.bookmarks || result.history) && (
          <Paper id="importResult" variant="outlined" sx={{ p: 2 }} role="status">
            <Typography variant="subtitle1">Import finished</Typography>
            {resultLines(result).map(line => <Typography key={line} variant="body2" color="text.secondary">{line}</Typography>)}
          </Paper>
        )}
        <Alert id="passwordNote" severity="info" variant="outlined">
          Passwords are not imported. In Chrome, open chrome://password-manager/settings and choose Export, then import the CSV file into Bitwarden and delete the file.
        </Alert>
      </Box>
    </PageShell>
  );
}
