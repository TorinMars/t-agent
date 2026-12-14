import { useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { NAV_WIDTH } from './nav-model.mjs';
import { choosePhoneView } from './BottomNav.jsx';
import { barShown, dock, useDock } from './listen-dock.mjs';

// The mini player bar of Listen, on every destination of the page while a mix is loaded and the Listen screen is not on screen ("Keeps playing while
// you work" in docs/design/learn-english-listen.md). The sound and the Media Session belong to the player in the Listen chunk
// (learn-listen-engine.mjs); this bar is the shell's small view onto it (listen-dock.mjs), so the first screen loads none of the Listen code.
// Phone: right above the bottom navigation (`--h5-bnav-space`), 64px. Computer: a slim 56px bar at the bottom edge, right of the navigation rail.
// While it is shown `html[data-listen-bar]` and `--h5-listen-bar` (its height) are set: `.h5-app` and the pages of the destinations end above it
// (h5.css), so the terminal refits once when the bar comes or goes and the bar never covers its input.
export const BAR_PHONE = 64;
export const BAR_WIDE = 56;
export function ListenDock({ state, ui }) {
  const value = useDock();
  const pane = Boolean(state.pane);
  const phone = !state.wide;
  const learnOn = state.learnEnabled !== false;
  const shown = !pane && learnOn && barShown(value);
  const height = phone ? BAR_PHONE : BAR_WIDE;
  // English learning was turned off (here or on another device): the mix stops and its bar goes.
  useEffect(() => { if (!learnOn && value.loaded) dock.close(); }, [learnOn, value.loaded]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!shown) return undefined;
    root.style.setProperty('--h5-listen-bar', `${height}px`);
    root.toggleAttribute('data-listen-bar', true);
    return () => { root.style.removeProperty('--h5-listen-bar'); root.removeAttribute('data-listen-bar'); };
  }, [shown, height]);
  if (!shown) return null;
  const open = () => {
    if (phone) choosePhoneView(ui, 'learn');
    if (ui.actions.openLearn) ui.actions.openLearn('listen');
  };
  const bar = (
    <Paper id="h5-listen-dock" role="region" aria-label={t('Listen player')} elevation={8} square
      sx={{
        position: 'fixed', left: phone ? 0 : NAV_WIDTH, right: 0, bottom: phone ? 'var(--h5-bnav-space, 0px)' : 0, height, zIndex: 1151,
        display: 'flex', alignItems: 'center', gap: 0.5, pr: 1, boxSizing: 'border-box',
      }}>
      <LinearProgress variant="determinate" value={value.progress} aria-hidden="true" sx={{ position: 'absolute', left: 0, right: 0, top: 0, height: 2 }} />
      <ButtonBase id="h5-listen-dock-open" onClick={open} {...named(t('Open Listen'))}
        sx={{ flex: '1 1 auto', minWidth: 0, height: '100%', justifyContent: 'flex-start', textAlign: 'left', px: 2 }}>
        <Box sx={{ minWidth: 0 }} translate="no">
          <Typography variant="overline" component="p" noWrap color="primary" sx={{ m: 0, lineHeight: 1.4 }}>{t('Listen')}</Typography>
          <Typography variant="body2" noWrap sx={{ fontWeight: 500 }} id="h5-listen-dock-title">{`${t('Track {1}').replace('{1}', value.index + 1)} · ${value.title}`}</Typography>
        </Box>
      </ButtonBase>
      <IconButton id="h5-listen-dock-play" onClick={() => dock.toggle()} {...named(value.playing ? t('Pause') : t('Play'))}>
        <Icon name={value.playing ? 'pause' : 'play'} size={24} />
      </IconButton>
      <IconButton id="h5-listen-dock-close" onClick={() => dock.close()} {...named(t('Close player'))}><Icon name="close" size={20} /></IconButton>
    </Paper>
  );
  return createPortal(bar, document.body);
}
