// The translation under a reply and the button that asks for it ("Translating a reply" in docs/design/claude-chat-page.md). `Markdown` is the chat's
// own (chat-rows.jsx), handed in so that the two files do not import each other.
import { useMemo, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import { alpha } from '@mui/material/styles';
import { named, t, tfill } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { TOUCH } from '../theme.mjs';
import { translatable, translations } from './chat-translate.mjs';

// The translation of one reply as the row needs it. `key` is null for an answer that has no actions.
export function useTranslation(key, source) {
  const entry = useSyncExternalStore(translations.subscribe, () => (key ? translations.get(key) : null));
  const can = useMemo(() => Boolean(key) && translatable(source), [key, source]);
  const busy = Boolean(entry && entry.status === 'busy');
  const shown = Boolean(entry && entry.status === 'done' && entry.shown);
  return {
    can, entry, busy, shown,
    label: busy ? 'Translating\u2026' : shown ? 'Hide translation' : 'Translate',
    toggle: () => { void translations.toggle(key, source); },
    dismiss: () => translations.dismiss(key),
  };
}

// Pressed while the translation is on the screen: the primary colour on a tint inside the button's box.
const PRESSED = theme => ({
  position: 'relative', color: 'primary.main',
  '&::after': { content: '""', position: 'absolute', inset: 2, borderRadius: '6px', backgroundColor: alpha(theme.palette.primary.main, 0.16), pointerEvents: 'none' },
  [TOUCH]: { '&::after': { inset: '10px 4px' } },
});

export function TranslateButton({ translation, size = 16, sx }) {
  return (
    <IconButton size="small" className="h5-chat-translate" aria-pressed={translation.shown} aria-busy={translation.busy || undefined} {...named(t(translation.label))}
      onClick={translation.toggle} sx={[{ color: 'text.secondary' }, sx || null, translation.shown ? PRESSED : null]}>
      {translation.busy ? <CircularProgress size={size} thickness={5} /> : <Icon name="translate" size={size} />}
    </IconButton>
  );
}

const LINE = { display: 'flex', alignItems: 'center', gap: 1, minHeight: 32, mt: 0.5, fontSize: 12, lineHeight: '20px', [TOUCH]: { minHeight: 44 } };
const ACTION = { flex: '0 0 auto', minWidth: 0, [TOUCH]: { minWidth: 44, minHeight: 44 } };

// Under the reply's text: the translation, that it runs, or why there is none.
export function Translation({ translation, onSetup, Markdown }) {
  const { entry } = translation;
  if (!entry) return null;
  if (entry.status === 'busy') return <Box className="h5-chat-translating" role="status" sx={{ ...LINE, color: 'text.disabled' }}>{t('Translating\u2026')}</Box>;
  if (entry.status === 'failed') {
    return (
      <Box className="h5-chat-translate-failed" role="alert" sx={{ ...LINE, color: 'error.light' }}>
        <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' }}>{entry.message ? tfill('Translation failed: {1}', t(entry.message)) : t('Translation failed')}</Box>
        <Button size="small" className="h5-chat-translate-retry" onClick={translation.toggle} sx={ACTION}>{t('Retry')}</Button>
      </Box>
    );
  }
  if (entry.status === 'setup') {
    return (
      <Box className="h5-chat-translate-setup" role="status" sx={{ ...LINE, color: 'text.secondary' }}>
        <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0 }}>{t('Translation service not configured yet')}</Box>
        <Button size="small" className="h5-chat-translate-settings" onClick={onSetup} sx={ACTION}>{t('Open settings')}</Button>
        <IconButton size="small" className="h5-chat-translate-dismiss" {...named(t('Dismiss'))} onClick={translation.dismiss} sx={{ color: 'text.secondary', [TOUCH]: { width: 44, height: 44 } }}><Icon name="close" size={16} /></IconButton>
      </Box>
    );
  }
  if (!entry.shown) return null;
  return (
    <Box className="h5-chat-translation" sx={{ mt: 1, pl: 1.25, borderLeft: 2, borderColor: 'primary.main', minWidth: 0 }}>
      <Box sx={{ mb: 0.5, typography: 'caption', color: 'text.disabled' }}>
        <Box component="span" sx={{ color: 'primary.main' }}>{t('Chinese translation')}</Box>
        {' \u00b7 '}<Box component="span">{t('Machine translation; the original counts')}</Box>
      </Box>
      {entry.parts.map((part, index) => (part.type === 'code' ? (
        // eslint-disable-next-line react/no-array-index-key
        <Box key={index} className="h5-chat-translation-code" sx={{ typography: 'caption', color: 'text.disabled', my: 0.5 }}>
          {t('Code block not translated; see the original above')}{part.lang ? <Box component="span" translate="no">{` (${part.lang})`}</Box> : null}
        </Box>
      ) : (
        // eslint-disable-next-line react/no-array-index-key
        <Box key={index} sx={{ mb: 1, '&:last-child': { mb: 0 } }}><Markdown text={part.text} /></Box>
      )))}
    </Box>
  );
}
