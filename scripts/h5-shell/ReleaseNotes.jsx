// The list of what each version brings, newest first: the version in the primary colour and its note, as written (English, translate="no"). Used by the
// "Updated to v…" dialog (UpdatedNotice.jsx), the "is ready" notice (Notice.jsx) and the Update dialog ("Notes of a newer version" in
// docs/design/update-check-and-versions.md). The list scrolls inside, at most `maxHeight`; `listProps` go to the scrolling box.
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { t } from './common.jsx';

export function ReleaseNotes({ id, rows, maxHeight, rowClass = '', headingSx, listProps: { sx, ...listProps } = {} }) {
  if (!rows || !rows.length) return null;
  return (
    <>
      <Typography variant="overline" component="h3" color="text.secondary" sx={{ display: 'block', mt: 2, mb: 0.5, lineHeight: '16px', ...headingSx }}>{t("What's new")}</Typography>
      <Box id={id} className="h5-release-notes" translate="no" role="list" {...listProps} sx={{ maxHeight, overflowY: 'auto', mx: -0.5, px: 0.5, ...sx }}>
        {rows.map(row => (
          <Box key={row.version} role="listitem" className={`h5-release-note${rowClass ? ` ${rowClass}` : ''}`} sx={{ display: 'flex', gap: 1.5, py: 0.75 }}>
            <Typography component="span" variant="body2" color="primary" sx={{ flex: '0 0 auto', minWidth: 62, fontVariantNumeric: 'tabular-nums' }}>v{row.version}</Typography>
            <Typography component="span" variant="body2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{row.note}</Typography>
          </Box>
        ))}
      </Box>
    </>
  );
}
