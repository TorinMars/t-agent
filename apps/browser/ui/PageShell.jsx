import Box from '@mui/material/Box';
import InputBase from '@mui/material/InputBase';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { Icon } from '../../../scripts/h5-shell/Icons.jsx';

// The frame of every internal page (MD2): a 56px app bar with the title, an optional search field and the page's actions, and the content in a
// centred column of at most 960px. The search field is a 40px pill on the bar.
export function PageShell({ title, icon, search, actions, children, wide = false }) {
  return (
    <Box>
      <Paper component="header" square elevation={4} sx={{ position: 'sticky', top: 0, zIndex: 2, display: 'flex', alignItems: 'center', gap: 2, height: 56, px: 3, boxSizing: 'border-box' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, minWidth: 160 }}>
          <Box sx={{ display: 'flex', color: 'text.secondary' }}><Icon name={icon} size={24} /></Box>
          <Typography variant="h6" component="h1">{title}</Typography>
        </Box>
        <Box sx={{ flex: 1, display: 'flex', justifyContent: 'center', minWidth: 0 }}>
          {search && (
            <Paper variant="outlined" sx={{ display: 'flex', alignItems: 'center', gap: 1, width: '100%', maxWidth: 560, height: 40, px: 2, borderRadius: '20px', bgcolor: 'background.default', '&:focus-within': { borderColor: 'primary.main' } }}>
              <Box sx={{ display: 'flex', color: 'text.secondary' }}><Icon name="search" size={18} /></Box>
              <InputBase id="pageSearch" value={search.value} placeholder={search.placeholder} onChange={event => search.onChange(event.target.value)} inputProps={{ 'aria-label': search.placeholder, spellCheck: false, autoComplete: 'off' }} sx={{ flex: 1, fontSize: 14 }} />
            </Paper>
          )}
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 160, justifyContent: 'flex-end' }}>{actions}</Box>
      </Paper>
      <Box component="main" sx={{ maxWidth: wide ? 1200 : 960, mx: 'auto', px: 3, py: 3 }}>{children}</Box>
    </Box>
  );
}

// The line shown when a list is empty.
export function Empty({ children }) {
  return <Typography className="empty" color="text.secondary" sx={{ textAlign: 'center', py: 8 }}>{children}</Typography>;
}

// A round letter in place of a favicon (the browser's own pages fetch no images).
export function Letter({ text, size = 32 }) {
  return <Box aria-hidden="true" sx={{ width: size, height: size, flex: 'none', borderRadius: '50%', bgcolor: 'action.selected', color: 'text.secondary', fontSize: size / 2.2, lineHeight: `${size}px`, textAlign: 'center' }}>{text}</Box>;
}
