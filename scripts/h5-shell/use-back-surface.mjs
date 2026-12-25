// The system's Back closes a small surface while it is `open` (layer-subs.mjs `trackSurface`; "Back for small surfaces" in docs/design/page-dialogs.md).
import { useEffect, useRef } from 'react';
import { trackSurface } from './layer-subs.mjs';

export function useBackSurface(open, close) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => (open ? trackSurface(() => latest.current()) : undefined), [open]);
}
