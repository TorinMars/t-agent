import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import GlobalStyles from '@mui/material/GlobalStyles';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';

// The HTTP sign-in window (main/signin-window.js): the host and the realm come from the server and are never translated; nothing typed here is kept.
export function SignIn({ api }) {
  const [info, setInfo] = useState(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  useEffect(() => { api.info().then(setInfo); document.title = 'Sign in'; }, [api]);
  useEffect(() => {
    const onKey = event => { if (event.key === 'Escape') api.answer(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [api]);
  if (!info) return null;
  const submit = event => { event.preventDefault(); api.answer({ username, password }); };
  return (
    <Box component="form" onSubmit={submit} sx={{ display: 'flex', flexDirection: 'column', height: '100vh', color: 'text.primary' }}>
      <GlobalStyles styles={{ 'html, body': { margin: 0, overflow: 'hidden', background: '#1e1e1e' } }} />
      <DialogTitle component="h1">Sign in</DialogTitle>
      <DialogContent sx={{ flex: 1 }}>
        <Typography variant="body2" color="text.secondary">{info.proxy ? 'The proxy asks for a user name and a password.' : 'This site asks for a user name and a password.'}</Typography>
        <Typography id="signInHost" variant="body2" translate="no" sx={{ overflowWrap: 'anywhere' }}>{info.host}</Typography>
        {info.realm && <Typography id="signInRealm" variant="caption" color="text.secondary" component="div" translate="no" noWrap>{info.realm}</Typography>}
        <TextField id="signInUser" label="User name" value={username} onChange={event => setUsername(event.target.value)} autoFocus fullWidth size="small" margin="dense" autoComplete="off" slotProps={{ htmlInput: { spellCheck: false } }} />
        <TextField id="signInPassword" label="Password" type="password" value={password} onChange={event => setPassword(event.target.value)} fullWidth size="small" margin="dense" autoComplete="off" />
      </DialogContent>
      <DialogActions sx={{ p: 1 }}>
        <Button id="signInCancel" onClick={() => api.answer(null)}>Cancel</Button>
        <Button id="signInOk" type="submit">Sign in</Button>
      </DialogActions>
    </Box>
  );
}
