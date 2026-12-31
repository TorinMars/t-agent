// The check of the person's message under it, or for a message written in Chinese how to say it in English ("English learning mode" in
// docs/design/claude-chat-page.md): a quiet block with a rule at its left, no bubble and no card. The numbers are `theme.chat.learn`.
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { alpha } from '@mui/material/styles';
import { t, tfill } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { TOUCH } from '../theme.mjs';
import { arrive } from '../motion.mjs';
import { tintParts } from './learn-mode-model.mjs';
import { checks } from './learn-mode-store.mjs';

export const useCheck = text => useSyncExternalStore(checks.subscribe, () => (text ? checks.get(text) : null));

// The better sentence with its changed words in the primary colour.
export function Better({ written, better }) {
  return (
    <Box component="span" translate="no" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {tintParts(written, better).map((part, index) => (part.tint
        // eslint-disable-next-line react/no-array-index-key
        ? <Box key={index} component="span" className="h5-chat-check-tint" sx={theme => ({ color: 'primary.main', fontWeight: theme.chat.learn.tintWeight })}>{part.text}</Box>
        : part.text))}
    </Box>
  );
}

const button = pressed => theme => {
  const set = theme.chat.learn;
  return {
    position: 'relative', minWidth: 0, height: set.button, px: 0.75, fontSize: set.text, fontWeight: 600, lineHeight: `${set.line}px`, whiteSpace: 'nowrap',
    [TOUCH]: { height: set.buttonTouch, minWidth: set.buttonTouch, my: -1 },
    ...(pressed ? { '&::after': { content: '""', position: 'absolute', inset: '3px 0', borderRadius: `${set.pressedRadius}px`, backgroundColor: alpha(theme.palette.primary.main, 0.16), pointerEvents: 'none' }, [`@media (pointer: coarse)`]: { '&::after': { inset: `${set.pressedInset}px 0` } } } : null),
  };
};
const Dot = () => <Box component="span" aria-hidden="true" sx={{ px: 0.25 }}>&middot;</Box>;

export function CheckBlock({ text, explained, onExplain, onAsk }) {
  const entry = useCheck(text);
  const node = useRef(null);
  const waited = useRef(false); // it came while the message was on the screen: it fades in once
  if (entry && entry.status === 'busy') waited.current = true;
  const check = entry && entry.status === 'done' && entry.check.checked ? entry.check : null;
  useLayoutEffect(() => {
    if (check && waited.current) { waited.current = false; arrive(node.current); }
  }, [check]);
  if (!check) return null;
  const ask = check.asked ? tfill('Ask about it ({1})', check.asked) : t('Ask about it');
  const askButton = <Button size="small" className="h5-chat-check-ask" onClick={() => onAsk(check, text)} sx={button(false)}>{ask}</Button>;
  const changes = check.changes || [];
  const translation = check.kind === 'translation';
  return (
    <Box ref={node} className="h5-chat-check" data-ok={check.ok || undefined} data-kind={check.kind} sx={theme => {
      const set = theme.chat.learn;
      return { width: 'fit-content', maxWidth: set.max, ml: 'auto', mt: 0.5, borderLeft: `${set.rule}px solid`, borderColor: 'primary.main', pl: `${set.inset}px`, fontSize: set.text, lineHeight: `${set.line}px`, color: 'text.disabled', textAlign: 'left' };
    }}>
      {translation ? (
        <>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
            <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex' }}><Icon name="translate" size={12} /></Box>
            <span>{t('In English')}</span>
          </Box>
          <Box className="h5-chat-check-better" translate="no" sx={{ typography: 'chat', color: 'text.primary', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{check.better}</Box>
          <Box className="h5-chat-check-row" sx={{ display: 'flex', alignItems: 'center', whiteSpace: 'nowrap', ml: -0.75 }}>{askButton}</Box>
        </>
      ) : check.ok ? (
        <>
          <Box className="h5-chat-check-row" sx={{ display: 'flex', alignItems: 'center', whiteSpace: 'nowrap' }}>
            <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', mr: 0.5 }}><Icon name="check" size={12} /></Box>
            <span>{t('Correct English')}</span>
            <Dot />
            {askButton}
          </Box>
          {check.also ? (
            <Box className="h5-chat-check-also">{t('You could also say:')} <Box component="span" translate="no" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>{check.also}</Box></Box>
          ) : null}
        </>
      ) : (
        <>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
            <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex' }}><Icon name="edit" size={12} /></Box>
            <span>{t('A more natural way to say it')}</span>
          </Box>
          <Box className="h5-chat-check-better" sx={{ typography: 'chat', color: 'text.primary' }}><Better written={check.text || text} better={check.better} /></Box>
          <Box className="h5-chat-check-row" sx={{ display: 'flex', alignItems: 'center', whiteSpace: 'nowrap' }}>
            <span>{tfill('Changes: {1}', changes.length)}</span>
            <Dot />
            <Button size="small" className="h5-chat-check-explain" aria-expanded={explained} onClick={onExplain} sx={button(explained)}>{t('Explain')}</Button>
            <Dot />
            {askButton}
          </Box>
          {explained ? (
            <Box className="h5-chat-check-notes">
              {changes.map((change, index) => (
                // eslint-disable-next-line react/no-array-index-key
                <Box key={index} className="h5-chat-check-note" translate="no" sx={{ py: '1px', overflowWrap: 'anywhere' }}>
                  {change.from ? <Box component="s">{change.from}</Box> : null}
                  {' \u2192 '}
                  {change.to ? <Box component="b" sx={{ fontWeight: 500, color: 'text.primary' }}>{change.to}</Box> : null}
                  {change.why ? ` \u00b7 ${change.why}` : null}
                </Box>
              ))}
            </Box>
          ) : null}
        </>
      )}
    </Box>
  );
}
