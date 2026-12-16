import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import { t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { launcherItems } from './layers-model.mjs';
import { openLayerById } from './layers-actions.mjs';
import { TopLayer } from './TopLayer.jsx';

// The layers launcher ("The layers" in docs/design/page-navigation.md): a small top sheet (the same frame as a layer, as tall as its content) with the four layers as tiles, from the header's
// Layers button and a tap on the pull tab. A tile opens its layer (one at a time) and the launcher closes; the one used last is marked. A layer that is off (an app turned off in Settings, Learn
// while "English learning" is off) is not listed.
export function LayerLauncher({ state, ui }) {
  const open = Boolean(state.layerLauncher);
  const close = () => ui.actions.closeLayers && ui.actions.closeLayers();
  const items = launcherItems({ learnEnabled: state.learnEnabled });
  return (
    <TopLayer id="h5-layers-launcher" surface="layers" open={open} wide={Boolean(state.wide)} onClose={close} title={t('Layers')} titleId="h5-layers-title" closeId="h5-layers-close" paperSx={{ height: 'auto' }}>
      <Box role="group" aria-labelledby="h5-layers-title" sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1, p: 1 }}>
        {items.map(item => (
          <ButtonBase key={item.id} id={`h5-layer-${item.id}`} className="h5-layer-tile" data-layer={item.id} onClick={() => openLayerById(ui, item.id)}
            sx={theme => ({ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', justifyContent: 'center', gap: 1, minHeight: 88, p: 2, borderRadius: 1, bgcolor: 'action.hover', textAlign: 'left', color: 'text.primary',
              '&.Mui-focusVisible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 } })}>
            <Box component="span" sx={{ display: 'inline-flex', color: 'primary.light' }}><Icon name={item.icon} size={24} /></Box>
            <Typography component="span" variant="subtitle1" sx={{ fontWeight: 500 }}>{t(item.title)}</Typography>
            {state.lastLayer === item.id ? <Typography component="span" variant="caption" color="text.secondary">{t('Used last')}</Typography> : null}
          </ButtonBase>
        ))}
      </Box>
      <Typography variant="caption" component="p" color="text.secondary" sx={{ px: 2, pb: 1, m: 0 }}>{t('Apps you turn off in Settings are not listed.')}</Typography>
    </TopLayer>
  );
}
