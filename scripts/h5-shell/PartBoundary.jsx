// A part of the page whose drawing throws costs that part, not the page ("When a part cannot be drawn" in docs/design/page-shell.md): React takes a whole
// root away when no boundary catches the error. App.jsx puts one around each part of the page, chat-mount.jsx around the conversation, Terminal.jsx
// around what lies over the terminal and the images of a message; lazy-screens.jsx does the same for the screens it loads.
import { Component } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { t } from './common.jsx';
import { keep } from './keep.mjs';
import { PageTheme } from './PageTheme.jsx';

const FAILED = 'This part could not be shown';
const reload = () => window.location.reload();
const firstLine = error => String((error && error.message) || error || '').split('\n')[0].slice(0, 200);

// Said again to the window: the console, the tests and whatever listens for the page's errors hear of it like of any other error of the page.
export const reportPartError = error => { if (typeof window.reportError === 'function') window.reportError(error); };
// A part with no place of its own on the page (a layer, a dialog, a menu, the navigation) says it with a notice. One at a time (`key`).
export function noticePartFailed(ui, error) {
  if (ui && ui.notify) ui.notify(t(FAILED), 'error', { detail: keep(firstLine(error)), action: { label: 'Reload', run: reload }, key: 'part-failed' });
}

// One compact line in the place of the part; where it is narrow (a phone, the task list) the error and Reload go under the words, so that the error can
// still be read and reported. Error texts are the browser's, so no dictionary touches them.
function FailedLine({ error, sx }) {
  return (
    <Box role="alert" className="h5-part-failed" sx={[{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, minWidth: 0, px: 1.5, py: 0.5, color: 'text.primary', bgcolor: 'background.paper' }, sx]}>
      <Typography variant="body2" noWrap sx={{ flex: '0 0 auto' }}>{t(FAILED)}</Typography>
      <Box sx={{ flex: '1 1 260px', minWidth: 0, display: 'flex', alignItems: 'center', gap: 1 }}>
        <Typography variant="caption" noWrap translate="no" title={firstLine(error)} sx={{ flex: '1 1 0', minWidth: 0, color: 'text.secondary' }}>{firstLine(error)}</Typography>
        <Button size="small" onClick={reload} sx={{ flex: '0 0 auto' }}>{t('Reload')}</Button>
      </Box>
    </Box>
  );
}

// `inline`: the line stands where the part was (`sx`: its place, when the part was not in the flow). Without it a notice says it, unless `silent`.
// `onError`: closes what was open, so that nothing waits for a part that is not there. `resetKey`: a new value draws the part again (a dialog that opens
// again). The header, the terminal area and the composer have none: h5.js holds their elements, so only a reload brings them back.
// `root`: the line brings the theme with it (the boundary around App itself).
export class PartBoundary extends Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error: error || new Error('') }; }
  componentDidCatch(error) {
    const { ui, inline, silent, onError } = this.props;
    reportPartError(error);
    if (onError) onError(error);
    if (!inline && !silent) noticePartFailed(ui, error);
  }
  // Not in the update that failed itself: the new value is often what could not be drawn.
  componentDidUpdate(previous, before) { if (this.state.error && before.error && previous.resetKey !== this.props.resetKey) this.setState({ error: null }); }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (!this.props.inline) return null;
    const line = <FailedLine error={error} sx={this.props.sx} />;
    return this.props.root ? <PageTheme>{line}</PageTheme> : line;
  }
}
