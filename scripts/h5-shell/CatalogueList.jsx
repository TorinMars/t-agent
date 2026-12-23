import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import Switch from '@mui/material/Switch';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import { Pill, named, t } from './common.jsx';
import { Hint, INPUT_INSIDE } from './Form.jsx';
import { Icon } from './Icons.jsx';
import './mail-icons.mjs'; // adds the envelope icons of the Mail app to the registry's icons ("UI icons" in docs/design/page-ui-icons.md)
import TextField from './TextField.jsx';
import { TOUCH } from './theme.mjs';
import { CATALOGUE_KINDS, KIND_WORD, catalogueCounts, tabItems } from './catalogue-model.mjs';

// The list of "Apps and plugins" ("Apps and plugins" in docs/design/plugin-market.md): the search, the kind chips with Refresh, the tabs Installed and Available,
// and one row shape for an app and a plugin. It only draws: PluginMarketGroup.jsx reads the data and does the changes. The list is its own size container, so a
// narrow page (a phone) leaves out the descriptions and shows one state chip at most.
const NARROW = '@container (max-width: 599px)';
const ROOMY = '@container (min-width: 600px)';
const CONTROL_SX = { flex: '0 0 auto', [TOUCH]: { minHeight: 44, minWidth: 44 } };

function Row({ item, tab, busy, locked, pluginLocked, onOpen, onSwitch, onTurnOn, onInstall }) {
  const app = item.type === 'app';
  const off = tab === 'installed' && !item.installed;
  const content = item.translate ? undefined : 'no';
  let control = null;
  if (app && tab === 'installed' && item.app.canDisable) {
    const inputId = `h5-app-switch-${item.app.id}`;
    // The label is the switch's touch target (44px in touch input mode).
    control = (
      <Box component="label" sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, [TOUCH]: { minWidth: 58, minHeight: 44 } }}>
        <Switch
          checked={item.installed} disabled={busy || locked} onChange={event => onSwitch(item, event.target.checked)}
          slotProps={{ input: { id: inputId, className: 'h5-app-switch', 'aria-label': item.title, style: INPUT_INSIDE } }}
        />
      </Box>
    );
  } else if (app && tab === 'available') {
    control = <Button size="small" className="h5-catalog-on" disabled={busy || locked} onClick={() => onTurnOn(item)} aria-label={t(`Turn on ${item.app.title}`)} sx={CONTROL_SX}>{t('Turn on')}</Button>;
  } else if (!app && tab === 'available' && item.installable) {
    control = <Button size="small" variant="outlined" className="h5-catalog-install" disabled={busy || pluginLocked} onClick={() => onInstall(item)} sx={{ ...CONTROL_SX, mr: 0.5 }}>{t('Install')}</Button>;
  }
  return (
    <Box
      component="li" className="h5-catalog-row" data-id={item.app ? item.app.id : item.entry.id} data-type={item.type} data-kind={item.kind} data-installed={item.installed ? 'true' : 'false'}
      sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minHeight: 40, minWidth: 0, borderBottom: 1, borderColor: 'divider', [TOUCH]: { minHeight: 48 } }}
    >
      <ButtonBase
        className="h5-catalog-open" onClick={() => onOpen(item.page)}
        sx={{ flex: '1 1 auto', minWidth: 0, alignSelf: 'stretch', justifyContent: 'flex-start', gap: 1, px: 1, textAlign: 'left', opacity: off ? 0.4 : 1, '&:hover': { bgcolor: 'action.hover' }, '&.Mui-focusVisible': { bgcolor: 'action.focus' } }}
      >
        <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', color: 'text.secondary', mr: 0.5 }}><Icon name={item.icon} size={18} /></Box>
        <Typography component="span" variant="body2" className="h5-catalog-name" translate={content} noWrap sx={{ flex: '0 1 auto', minWidth: 0, fontWeight: 500, [ROOMY]: { flex: '0 0 190px' } }}>{item.title}</Typography>
        <Typography component="span" variant="caption" color="text.secondary" className="h5-catalog-kind" noWrap sx={{ flex: '0 0 auto', [ROOMY]: { flexBasis: 112 } }}>{t(KIND_WORD[item.kind] || '')}</Typography>
        <Typography component="span" variant="body2" color="text.secondary" className="h5-catalog-desc" translate={content} noWrap sx={{ flex: '1 1 0', minWidth: 0, [NARROW]: { display: 'none' } }}>{item.description}</Typography>
        {item.chips.length ? (
          <Box component="span" className="h5-catalog-chips" sx={{ display: 'flex', gap: 0.5, flex: '0 1 auto', minWidth: 0, ml: 'auto', [NARROW]: { '& > :nth-of-type(n+2)': { display: 'none' } } }}>
            {item.chips.map(chip => <Pill key={chip.key} className="h5-plugin-chip" data-chip={chip.key} label={chip.label} tone={chip.tone} sx={{ minWidth: 0 }} />)}
          </Box>
        ) : null}
        {!app && tab === 'installed' ? <Box component="span" aria-hidden="true" className="h5-catalog-chevron" sx={{ display: 'inline-flex', flex: '0 0 auto', ml: item.chips.length ? 0 : 'auto', px: 1, color: 'text.secondary' }}><Icon name="treeChevron" size={16} /></Box> : null}
      </ButtonBase>
      {control}
    </Box>
  );
}

// What an empty list says when nothing is searched for: not that a search found nothing.
const emptyWords = (tab, kind) => {
  if (tab === 'available') return kind ? 'Nothing of this kind is left to install' : 'Everything is installed already';
  return kind ? 'Nothing of this kind is installed' : 'Nothing is installed yet';
};

export function CatalogueList({
  items, loaded, loading, opened, tab, setTab, kind, setKind, query, setQuery, kept, onRefresh, lockLine, appsFailed, busy, locked, pluginLocked,
  onOpen, onSwitch, onTurnOn, onInstall, errors, tools, notes, feedback,
}) {
  const counts = catalogueCounts(items);
  const shown = tabItems(items, { tab, kind, q: query, kept });
  const other = tab === 'installed' ? 'available' : 'installed';
  const elsewhere = shown.length || !query.trim() ? 0 : tabItems(items, { tab: other, kind, q: query }).length;
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, containerType: 'inline-size' }}>
      <TextField
        id="h5-market-search" type="search" size="small" fullWidth value={query} placeholder={t('Search by name or what it does')} autoComplete="off" onChange={event => setQuery(event.target.value)}
        slotProps={{
          htmlInput: { 'aria-label': t('Search by name or what it does'), autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false, enterKeyHint: 'search' },
          input: { startAdornment: <InputAdornment position="start"><Icon name="search" size={18} /></InputAdornment> },
        }}
      />
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
        <Box id="h5-market-kinds" role="group" aria-label={t('Kind')} sx={{ display: 'flex', flex: '1 1 auto', minWidth: 0, gap: 1, overflowX: 'auto', scrollbarWidth: 'none', py: 0.5, [TOUCH]: { py: 1 } }}>
          {CATALOGUE_KINDS.map(option => (
            <Chip
              key={option.key || 'all'} label={t(option.label)} className="h5-market-kind-filter" data-kind={option.key} aria-pressed={kind === option.key ? 'true' : 'false'}
              color={kind === option.key ? 'primary' : 'default'} variant={kind === option.key ? 'filled' : 'outlined'} onClick={() => setKind(option.key)} sx={{ flex: '0 0 auto', [TOUCH]: { height: 44, borderRadius: '22px' } }}
            />
          ))}
        </Box>
        <IconButton id="h5-plugins-refresh" disabled={loading || !opened} onClick={onRefresh} {...named(t('Refresh'))}><Icon name="reload" size={22} /></IconButton>
      </Box>
      {lockLine ? <Hint id="h5-plugins-locked">{lockLine}</Hint> : null}
      <Tabs value={tab} onChange={(_, value) => setTab(value)} aria-label={t('Apps and plugins')} variant="fullWidth" sx={{ minHeight: 48, borderBottom: 1, borderColor: 'divider', [ROOMY]: { '& .MuiTab-root': { flex: '0 0 auto' } } }}>
        <Tab value="installed" id="h5-plugins-tab-installed" aria-controls="h5-plugins-panel" label={t(`Installed (${counts.installed})`)} />
        <Tab value="available" id="h5-plugins-tab-available" aria-controls="h5-plugins-panel" label={t(`Available (${counts.available})`)} />
      </Tabs>
      {feedback}
      <Box id="h5-plugins-panel" role="tabpanel" aria-labelledby={`h5-plugins-tab-${tab}`} aria-busy={loading ? 'true' : 'false'} data-tab={tab} sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, containerType: 'inline-size' }}>
        {!loaded ? <Hint id="h5-plugins-loading">{t('Loading…')}</Hint> : (
          <>
            {appsFailed ? <Hint id="h5-apps-failed">{t('The apps could not be read.')}</Hint> : null}
            <Box component="ul" id={tab === 'installed' ? 'h5-plugins-installed' : 'h5-market-list'} aria-label={t(tab === 'installed' ? 'Installed' : 'Available')} sx={{ listStyle: 'none', m: 0, p: 0, mt: -1 }}>
              {shown.map(item => <Row key={item.key} item={item} tab={tab} busy={busy === item.key} locked={locked} pluginLocked={pluginLocked} onOpen={onOpen} onSwitch={onSwitch} onTurnOn={onTurnOn} onInstall={onInstall} />)}
            </Box>
            {!shown.length ? (
              <Box id="h5-catalog-empty" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
                <Hint>{t(query.trim() ? 'No apps or plugins match the search' : emptyWords(tab, kind))}</Hint>
                {elsewhere ? <Button size="small" id="h5-catalog-elsewhere" onClick={() => setTab(other)} sx={CONTROL_SX}>{t(other === 'installed' ? `${elsewhere} in Installed` : `${elsewhere} in Available`)}</Button> : null}
              </Box>
            ) : null}
            {tab === 'available' ? <>{errors}{tools}</> : null}
            {notes}
          </>
        )}
      </Box>
    </Box>
  );
}
