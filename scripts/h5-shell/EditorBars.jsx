import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import { insertBracket } from '@codemirror/autocomplete';
import { indentMore, redo, undo } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { openSearchPanel } from '@codemirror/search';
import { named, t, tfill } from './common.jsx';
import { Icon } from './Icons.jsx';
import { TOUCH } from './theme.mjs';

// The bar above the editor when the file on disk is not what was read ("Changes on disk" in docs/design/file-editor.md).
export function DiskBar({ doc, onCompare, onReload, onKeep }) {
  if (!doc || !doc.disk || doc.dismissed) return null;
  const deleted = doc.disk === 'deleted';
  return (
    <Box id="h5-editor-disk" role="status" data-disk={doc.disk} sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5, px: 1.5, py: 0.5, borderBottom: 1, borderColor: 'divider', borderLeft: 3, borderLeftColor: 'warning.main', bgcolor: 'background.paper' }}>
      <Box component="span" sx={{ display: 'inline-flex', color: 'warning.main' }}><Icon name="warning" size={18} /></Box>
      <Typography variant="body2" sx={{ flex: '1 1 160px' }}>{t(deleted ? 'This file was deleted on disk. Saving creates it again.' : 'This file changed on disk')}</Typography>
      {deleted ? null : <Button id="h5-editor-disk-compare" size="small" onClick={onCompare}>{t('Compare')}</Button>}
      {deleted ? null : <Button id="h5-editor-disk-reload" size="small" onClick={onReload}>{t('Reload')}</Button>}
      <Button id="h5-editor-disk-keep" size="small" onClick={onKeep}>{t(deleted ? 'Keep the text' : 'Keep mine')}</Button>
    </Box>
  );
}

const Item = ({ children, id }) => <Typography id={id} component="span" variant="caption" noWrap sx={{ flex: '0 0 auto' }}>{children}</Typography>;
export function StatusBar({ status, doc, language, saveState, wrap, onWrap, onGoLine, onBack, onDefinition, phone }) {
  if (!doc || doc.status !== 'ready') return null;
  const indent = doc.indent || { tabs: false, width: 2 };
  return (
    <Box id="h5-editor-status" sx={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 2, px: 1.5, minHeight: 24, overflowX: 'auto', borderTop: 1, borderColor: 'divider', bgcolor: 'background.paper', color: 'text.secondary', whiteSpace: 'nowrap' }}>
      {onBack ? (
        <ButtonBase id="h5-editor-back" onClick={onBack} {...named(t('Back'))} sx={{ flex: '0 0 auto', [TOUCH]: { minHeight: 44, minWidth: 44 } }}><Icon name="chevronLeft" size={14} /></ButtonBase>
      ) : null}
      {onDefinition ? (
        <ButtonBase id="h5-editor-definition" onClick={onDefinition} sx={{ flex: '0 0 auto', color: 'primary.light', [TOUCH]: { minHeight: 44, minWidth: 44 } }}><Item>{t('Definition')}</Item></ButtonBase>
      ) : null}
      <ButtonBase id="h5-editor-position" onClick={onGoLine} {...named(t('Go to line'))} sx={{ flex: '0 0 auto', [TOUCH]: { minHeight: 44 } }}>
        <Item>{tfill('Ln {1}, Col {2}', status.line, status.column)}{status.selected ? ` ${tfill('({1} selected)', status.selected)}` : ''}</Item>
      </ButtonBase>
      <Box component="span" translate="no" sx={{ flex: '0 0 auto', display: 'flex' }}><Item id="h5-editor-language">{language}</Item></Box>
      <Item id="h5-editor-eol">{doc.eol === '\r\n' ? 'CRLF' : 'LF'}</Item>
      {phone ? null : <Item id="h5-editor-indent">{indent.tabs ? t('Tabs') : tfill('Spaces: {1}', indent.width)}</Item>}
      {phone ? null : (
        <ButtonBase id="h5-editor-wrap" onClick={onWrap} aria-pressed={wrap} sx={{ flex: '0 0 auto' }}><Item>{wrap ? t('Word wrap: on') : t('Word wrap: off')}</Item></ButtonBase>
      )}
      {doc.large ? <Item id="h5-editor-large">{t('Large file: highlighting and completion are off')}</Item> : null}
      <Box sx={{ flex: '1 1 auto' }} />
      <Item id="h5-editor-state">{saveState}</Item>
    </Box>
  );
}

const KEYS = ['(', ')', '{', '}', '[', ']', '"', '\'', ';', ':', '=', '<', '>', ','];
// The keys a phone keyboard hides, above it. A press keeps the focus in the text, so the keyboard stays up.
export function KeyboardBar({ viewOf }) {
  const run = command => () => { const view = viewOf(); if (view) command(view); };
  const tab = view => {
    if (!view.state.selection.main.empty) { indentMore(view); return; }
    view.dispatch(view.state.replaceSelection(view.state.facet(indentUnit)), { userEvent: 'input' });
  };
  const type = char => view => {
    const bracket = insertBracket(view.state, char);
    view.dispatch(bracket || { ...view.state.replaceSelection(char), userEvent: 'input.type' });
  };
  const key = (id, label, content, action) => (
    <ButtonBase key={id} id={id} {...(label ? named(label) : {})} onPointerDown={event => event.preventDefault()} onMouseDown={event => event.preventDefault()} onClick={run(action)}
      sx={{ flex: '0 0 auto', minWidth: 44, height: 44, px: 1, borderRadius: 1, fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 16, color: 'text.primary' }}>
      {content}
    </ButtonBase>
  );
  return (
    <Box id="h5-editor-keys" role="toolbar" aria-label={t('Editing keys')} sx={{ flex: '0 0 auto', display: 'flex', overflowX: 'auto', borderTop: 1, borderColor: 'divider', bgcolor: 'background.paper', scrollbarWidth: 'none' }}>
      {key('h5-editor-key-tab', t('Tab key'), <Icon name="keyTab" size={22} />, tab)}
      {key('h5-editor-key-undo', t('Undo'), <Icon name="undo" size={20} />, undo)}
      {key('h5-editor-key-redo', t('Redo'), <Icon name="redo" size={20} />, redo)}
      {key('h5-editor-key-find', t('Find'), <Icon name="search" size={20} />, openSearchPanel)}
      {KEYS.map(char => key(`h5-editor-key-${char.charCodeAt(0)}`, '', char, type(char)))}
    </Box>
  );
}
