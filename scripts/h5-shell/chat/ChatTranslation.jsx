// The whole translation under a reply and its button, offered with reading help on or off ("Reading help" in docs/design/claude-chat-page.md). `Markdown` is the chat's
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
import { hasLines, translatable, translations } from './chat-translate.mjs';
import { LineTranslation } from './LineTranslation.jsx';
import { PRESSED } from './ReadingHelp.jsx';

// The translation of one reply as the row needs it. `key` is null for an answer that has no actions.
export function useTranslation(key, source) {
  const entry = useSyncExternalStore(translations.subscribe, () => (key ? translations.get(key) : null));
  const can = useMemo(() => Boolean(key) && translatable(source), [key, source]);
  const busy = Boolean(entry && entry.status === 'busy');
  const shown = Boolean(entry && entry.shown && (entry.status === 'done' || (entry.status === 'failed' && hasLines(entry))));
  return {
    key, can, entry, busy, shown,
    label: busy ? 'Translating\u2026' : shown ? 'Hide translation' : 'Whole translation',
    toggle: () => { void translations.toggle(key, source); },
    dismiss: () => translations.dismiss(key),
  };
}

// `label` is what the button is called; without one it says what a press does now.
export function TranslateButton({ translation, size = 16, sx, label = translation.label }) {
  return (
    <IconButton size="small" className="h5-chat-translate" aria-pressed={translation.shown} aria-busy={translation.busy || undefined} {...named(t(label))}
      onClick={translation.toggle} sx={[{ color: 'text.secondary' }, sx || null, translation.shown ? PRESSED : null]}>
      {translation.busy ? <CircularProgress size={size} thickness={5} /> : <Icon name="translate" size={size} />}
    </IconButton>
  );
}

const LINE = { display: 'flex', alignItems: 'center', gap: 1, minHeight: 32, mt: 0.5, fontSize: 12, lineHeight: '20px', [TOUCH]: { minHeight: 44 } };
const ACTION = { flex: '0 0 auto', minWidth: 0, [TOUCH]: { minWidth: 44, minHeight: 44 } };

// Under the reply's text: the translation (as far as it has come), that it runs, or why there is none.
export function Translation({ translation, onSetup, touch, Markdown }) {
  const { entry } = translation;
  if (!entry) return null;
  if (entry.status === 'setup') {
    return (
      <Box className="h5-chat-translate-setup" role="status" sx={{ ...LINE, color: 'text.secondary' }}>
        <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0 }}>{t('Translation service not configured yet')}</Box>
        <Button size="small" className="h5-chat-translate-settings" onClick={onSetup} sx={ACTION}>{t('Open settings')}</Button>
        <IconButton size="small" className="h5-chat-translate-dismiss" {...named(t('Dismiss'))} onClick={translation.dismiss} sx={{ color: 'text.secondary', [TOUCH]: { width: 44, height: 44 } }}><Icon name="close" size={16} /></IconButton>
      </Box>
    );
  }
  const lines = hasLines(entry);
  if (lines && !entry.shown) return null;
  return (
    <>
      {lines ? (
        <Box className="h5-chat-translation" sx={{ mt: 1, pl: 1.25, borderLeft: 2, borderColor: 'primary.main', minWidth: 0 }}>
          <Box sx={{ mb: 0.5, typography: 'caption', color: 'text.disabled' }}>
            <Box component="span" sx={{ color: 'primary.main' }}>{t('Chinese translation')}</Box>
            {' \u00b7 '}<Box component="span">{t('Machine translation; the original counts')}</Box>
          </Box>
          <LineTranslation turn={translation.key} parts={entry.parts} touch={touch} Markdown={Markdown} />
        </Box>
      ) : null}
      {entry.status === 'busy' && entry.shown ? <Box className="h5-chat-translating" role="status" sx={{ ...LINE, color: 'text.disabled' }}>{t('Translating\u2026')}</Box> : null}
      {entry.status === 'failed' ? (
        <Box className="h5-chat-translate-failed" role="alert" sx={{ ...LINE, color: 'error.light' }}>
          <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' }}>{entry.message ? tfill('Translation failed: {1}', t(entry.message)) : t('Translation failed')}</Box>
          <Button size="small" className="h5-chat-translate-retry" onClick={translation.toggle} sx={ACTION}>{t('Retry')}</Button>
        </Box>
      ) : null}
    </>
  );
}
