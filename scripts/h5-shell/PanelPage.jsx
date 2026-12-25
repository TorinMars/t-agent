import { Component, createContext, createRef, useContext, useEffect, useRef } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Typography from '@mui/material/Typography';
import { named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { PageId, PageScope } from './page-scope.mjs';
import { LayerSub } from './TopLayer.jsx';
import { SHEET_HEADER_SX } from './top-sheet.jsx';
import { dense } from './theme.mjs';
import { trackSub } from './layer-subs.mjs';

// The frame of a page opened from Settings (an app's page, a plugin's page, T-Attention's; "A page opened from Settings" in docs/design/page-navigation.md). It is drawn inside
// Settings, never over it. On a computer it stands in Settings' pane where a group stands: the back line (only for a page that was opened from something), the title in the style of
// a group's title, the content. On a phone it is a sub-page of the Settings layer, with a back arrow and the title in its own header. What the frame of a page needs comes from
// PageFrame (Settings.jsx): { wide, live, leaving, covered, hasBack, backName, onBack, onExited }.
export const PageFrame = createContext(null);

// What a page runs stops as soon as the page starts to leave: its content is taken down, and a still copy of what it drew stays for the way out.
class Still extends Component {
  host = createRef();

  getSnapshotBeforeUpdate(before) {
    const node = this.host.current;
    if (!node || !before.live || this.props.live) return null;
    return [...node.childNodes].map(child => child.cloneNode(true));
  }

  componentDidUpdate(before, state, copy) {
    if (copy && this.host.current) this.host.current.replaceChildren(...copy);
  }

  render() {
    return <Box ref={this.host} sx={{ display: 'contents' }}>{this.props.live ? this.props.children : null}</Box>;
  }
}

const COLUMN = { display: 'flex', flexDirection: 'column', gap: 2, ...dense({ gap: '8px' }), minWidth: 0 };
const focusTitle = node => { if (node) node.focus({ preventScroll: true }); };

export function PanelPage({ page, titleId, title, translate, bodyClass, children }) {
  const { wide, live, leaving, covered, hasBack, backName, onBack, onExited } = useContext(PageFrame);
  const heading = useRef(null);
  // A phone: the title takes the focus as soon as it is drawn, not when the slide ends: what opened the page is inert by then, and Escape must have somewhere to come from.
  const arrived = useRef(false);
  const arrive = node => { heading.current = node; if (node && !arrived.current) { arrived.current = true; if (!covered) focusTitle(node); } };
  const className = `h5-plugin-page${page.startsWith('app:') ? ' h5-app-page' : ''}`;
  const attributes = { id: `h5-page-${page.replace(/[^a-z0-9-]/g, '-')}`, className, 'data-page': page, 'data-name': page, 'data-surface': 'settings:page' };
  // A computer: a page that comes takes the focus on its title, and each page that has a way back is one step of Back (a phone's sub-page does both itself).
  useEffect(() => { if (wide && !covered) focusTitle(heading.current); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- only as it comes
  useEffect(() => (wide && hasBack ? trackSub() : undefined), [wide, hasBack]);
  const body = (
    <PageScope.Provider value="shared">
      <PageId.Provider value={page}>
        <Still live={live}>{children}</Still>
      </PageId.Provider>
    </PageScope.Provider>
  );
  if (wide) {
    return (
      <Box {...attributes} role="region" aria-labelledby={titleId} sx={[COLUMN, covered && { display: 'none' }]}>
        {hasBack ? (
          <Button className="h5-plugin-page-back" onClick={onBack} aria-label={`${t('Back')}: ${backName}`} startIcon={<Icon name="back" size={18} />} sx={theme => ({ alignSelf: 'flex-start', ml: `-${theme.settingsFrame.backInset}px`, mb: -1, minWidth: 0 })}>
            <span translate="no">{backName}</span>
          </Button>
        ) : null}
        <Box component="header" sx={{ mb: 1, ...dense({ marginBottom: 0 }) }}>
          <Typography ref={heading} id={titleId} className="h5-plugin-page-title" component="h2" variant="h5" tabIndex={-1} translate={translate} sx={{ outline: 'none', overflowWrap: 'anywhere' }}>{title}</Typography>
        </Box>
        <Box className={bodyClass} sx={COLUMN}>{body}</Box>
      </Box>
    );
  }
  return (
    <LayerSub id={`${attributes.id}-sub`} open={!leaving} onExited={onExited} labelledBy={titleId}>
      <Box {...attributes} inert={covered} sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <Box className="h5-layer-bar" data-layer-bar sx={SHEET_HEADER_SX}>
          <IconButton className="h5-plugin-page-back" onClick={onBack} {...named(t('Back'))}><Icon name="back" size={22} /></IconButton>
          <Typography ref={arrive} id={titleId} className="h5-plugin-page-title" variant="h6" component="h2" noWrap tabIndex={-1} translate={translate} sx={{ flex: '1 1 auto', minWidth: 0, outline: 'none' }}>{title}</Typography>
        </Box>
        <Box className={bodyClass} sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2, p: 2, pb: 4, '& > * > *': { flexShrink: 0 } }}>{body}</Box>
      </Box>
    </LayerSub>
  );
}
