import { alpha, getOverlayAlpha } from '@mui/material/styles';

// The MD2 dark theme shows elevation as a white overlay on the surface (1dp 5%, 4dp 9%, ...): `getOverlayAlpha` is MUI's own table.
export const overlay = dp => `linear-gradient(${alpha('#fff', Number(getOverlayAlpha(dp)))}, ${alpha('#fff', Number(getOverlayAlpha(dp)))})`;
