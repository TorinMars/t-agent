import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { t } from './common.jsx';

// The line that stands where the API key field used to be ("One key per provider" in docs/design/settings-sync.md): the key is typed once, in the provider's own
// group, so a feature that only uses the provider says where its key comes from and opens that group. `text` is the whole English sentence (the page translates it);
// `target` is the id for `ui.actions.openSettings` (settings-target.mjs: a group or a part).
export function KeyFrom({ id, text, target }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', minHeight: 44 }}>
      <Typography id={id} variant="body2" color="text.secondary" className="h5-setting-hint" sx={{ flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' }}>{t(text)}</Typography>
      <Button id={`${id}-open`} onClick={() => window.H5UI.actions.openSettings(target)} sx={{ minHeight: 44 }}>{t('Open')}</Button>
    </Box>
  );
}
