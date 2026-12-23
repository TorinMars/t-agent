import { useEffect, useMemo, useRef } from 'react';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import hljs from 'highlight.js/lib/core';
import cssLanguage from 'highlight.js/lib/languages/css';
import javascriptLanguage from 'highlight.js/lib/languages/javascript';
import xmlLanguage from 'highlight.js/lib/languages/xml';
import { named, t, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import { TOUCH } from './theme.mjs';
import { tf } from './prototype-words.mjs';
import { htmlOf, rangeOf, sizeOf, sizeText, toEditor } from './prototype-edit-model.mjs';

// The code editor of a prototype's edit mode ("Built: the code editor (P2)" in docs/design/prototype-editing.md): the source of the shown screen or the shared
// css in a plain <textarea>, with the colours of highlight.js drawn behind it. A textarea, not an editor library: it is what a phone's keyboard, selection and
// IME work with, and the repository bundles no editor. The only HTML put into the page is highlight.js's own output (escaped text and <span class> tags).
for (const [name, language] of [['xml', xmlLanguage], ['css', cssLanguage], ['javascript', javascriptLanguage]]) if (!hljs.getLanguage(name)) hljs.registerLanguage(name, language);

export const HIGHLIGHT_LIMIT = 80000; // characters; a longer file is shown without colours, so typing stays quick

const TEXT = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace', fontSize: 13, lineHeight: '20px', letterSpacing: 0, fontVariantLigatures: 'none',
  whiteSpace: 'pre', tabSize: 2, m: 0, p: '8px 12px', boxSizing: 'border-box',
  [TOUCH]: { fontSize: 16, lineHeight: '24px' }, // below 16px a phone zooms the page when the field takes the focus
};
const LAYER = { ...TEXT, position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none', pr: '40px', pb: '40px' };
const coarse = () => window.matchMedia('(pointer: coarse)').matches;

function Source({ edit, screenId, text }) {
  const field = useRef(null);
  const colors = useRef(null);
  const marks = useRef(null);
  const live = useRef(edit);
  live.current = edit;
  const language = edit.file === 'css' ? 'css' : 'xml';
  const painted = useMemo(() => (text.length > HIGHLIGHT_LIMIT ? null : `${hljs.highlight(text, { language, ignoreIllegals: true }).value}\n`), [text, language]);
  // The selected element's source, behind the text.
  const range = useMemo(() => (edit.file === 'html' && edit.eid ? rangeOf(text, edit.eid) : null), [text, edit.eid, edit.file]);
  const sync = () => {
    for (const layer of [colors.current, marks.current]) if (layer) { layer.scrollTop = field.current.scrollTop; layer.scrollLeft = field.current.scrollLeft; }
  };
  useEffect(sync);
  // The browser's own undo would leave the draft's history: the shared one is used instead.
  useEffect(() => {
    const node = field.current;
    const before = event => {
      if (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo') return;
      event.preventDefault();
      live.current.history(event.inputType === 'historyUndo' ? 'undo' : 'redo');
    };
    node.addEventListener('beforeinput', before);
    return () => node.removeEventListener('beforeinput', before);
  }, []);
  // Where the cursor is: the document's selectionchange (React's onSelect misses a selection that is set without a key or a pointer).
  useEffect(() => {
    const moved = () => { if (document.activeElement === field.current) live.current.cursorAt(field.current.selectionStart); };
    document.addEventListener('selectionchange', moved);
    return () => document.removeEventListener('selectionchange', moved);
  }, []);
  // Brings a place of the source into view (the selected element, an undone change). A finger's screen does not get a selection, which would open its keyboard.
  const seq = edit.reveal ? edit.reveal.seq : 0;
  useEffect(() => {
    const node = field.current;
    const place = edit.reveal;
    if (!place) return;
    if (!coarse()) node.setSelectionRange(place.start, place.collapse ? place.start : place.end);
    const lineHeight = parseFloat(window.getComputedStyle(node).lineHeight) || 20;
    const line = node.value.slice(0, place.start).split('\n').length - 1;
    node.scrollTop = Math.max(0, line * lineHeight - node.clientHeight / 3);
    node.scrollLeft = 0;
    sync();
  }, [seq]); // eslint-disable-line react-hooks/exhaustive-deps -- once per request

  const onKeyDown = event => {
    const key = event.key.toLowerCase();
    const mod = event.metaKey || event.ctrlKey;
    if (mod && (key === 'z' || key === 'y')) { event.preventDefault(); edit.history(key === 'y' || event.shiftKey ? 'redo' : 'undo'); }
    else if (mod && key === 's') { event.preventDefault(); edit.save(); }
    else if (key === 'escape') { event.preventDefault(); event.stopPropagation(); event.currentTarget.blur(); }
    else if (key === 'tab' && !event.shiftKey && !mod && !event.altKey) { // Shift+Tab and Escape leave the field
      event.preventDefault();
      const node = event.currentTarget;
      const at = node.selectionStart;
      node.setRangeText('  ', at, node.selectionEnd, 'end');
      edit.code(node.value, node.selectionStart);
    }
  };

  return (
    <Box sx={{ position: 'relative', flex: '1 1 auto', minHeight: 0 }}>
      {range ? (
        <Box component="pre" ref={marks} aria-hidden="true" sx={{ ...LAYER, color: 'transparent' }}>
          {text.slice(0, range.start)}
          <Box component="span" className="h5-proto-code-mark" sx={{ bgcolor: 'action.selected', boxShadow: theme => `inset 2px 0 0 ${theme.palette.primary.main}` }}>{text.slice(range.start, range.end)}</Box>
          {`${text.slice(range.end)}\n`}
        </Box>
      ) : null}
      {painted !== null ? <Box component="pre" ref={colors} className="h5-proto-code-colors" aria-hidden="true" sx={{ ...LAYER, color: 'text.primary' }} dangerouslySetInnerHTML={{ __html: painted }} /> : null}
      <Box component="textarea" ref={field} id="h5-proto-code-text" value={text} wrap="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off" translate="no"
        aria-label={edit.file === 'css' ? t('Shared CSS') : t('HTML of the screen')}
        onChange={event => edit.code(event.target.value, event.target.selectionStart)} onSelect={event => edit.cursorAt(event.target.selectionStart)}
        onScroll={sync} onKeyDown={onKeyDown}
        sx={{ ...TEXT, position: 'absolute', inset: 0, width: '100%', height: '100%', border: 0, borderRadius: 0, resize: 'none', overflow: 'auto', background: 'transparent',
          color: painted !== null ? 'transparent' : 'text.primary', caretColor: theme => theme.palette.text.primary, outline: 'none',
          '&:focus-visible': { boxShadow: theme => `inset 0 0 0 2px ${theme.palette.primary.main}` }, '&::selection': { background: 'rgba(144,202,249,0.3)' } }} />
    </Box>
  );
}

// `screen`: the shown screen ({ id, name }); `onPreview`: on a phone, shows the screen in place of the editor.
export function CodePane({ edit, screen, onPreview = null }) {
  const screenId = screen.id;
  const text = toEditor(edit.file === 'css' ? edit.draft.css : htmlOf(edit.draft, screenId));
  const { size, limit } = useMemo(() => sizeOf(edit.draft, edit.file, screenId), [edit.draft, edit.file, screenId]);
  return (
    <Box id="h5-proto-code" className="h5-proto-code" sx={{ flex: '1 1 auto', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1, py: 0.5, borderBottom: 1, borderColor: 'divider', flex: '0 0 auto' }}>
        <ToggleButtonGroup id="h5-proto-code-files" exclusive size="small" value={edit.file} aria-label={t('File')} onChange={(event, value) => { if (value) edit.setFile(value); }}>
          <ToggleButton id="h5-proto-code-html" value="html" sx={{ px: 1.5, textTransform: 'none', [TOUCH]: { minHeight: 44 } }}>{'HTML'}</ToggleButton>
          <ToggleButton id="h5-proto-code-css" value="css" sx={{ px: 1.5, textTransform: 'none', [TOUCH]: { minHeight: 44 } }}>{'CSS'}</ToggleButton>
        </ToggleButtonGroup>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="caption" component="div" noWrap>{edit.file === 'css' ? t('Shared CSS') : keep(screen.name)}</Typography>
          <Typography id="h5-proto-code-size" variant="caption" component="div" noWrap color={size > limit ? 'error.main' : 'text.secondary'}>{tf('{1} of {2}', sizeText(size), sizeText(limit))}</Typography>
        </Box>
        <IconButton id="h5-proto-code-reload" onClick={edit.reload} sx={{ [TOUCH]: { width: 44, height: 44 } }} {...named(t('Reload the preview and run its scripts'))}><Icon name="reload" size={20} /></IconButton>
        {onPreview ? <Button id="h5-proto-code-preview" size="small" variant="outlined" onClick={onPreview} sx={{ flex: '0 0 auto', [TOUCH]: { minHeight: 44 } }}>{t('Preview')}</Button> : null}
      </Box>
      <Source key={edit.file === 'css' ? 'css' : screenId} edit={edit} screenId={screenId} text={text} />
    </Box>
  );
}

// The bar between the editor and the screen on a computer: drag it, or Left and Right with it focused. `ratio`: the editor's share, in percent.
export function SplitHandle({ ratio, onRatio }) {
  const limit = value => Math.min(75, Math.max(25, Math.round(value)));
  const move = event => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const box = event.currentTarget.parentElement.getBoundingClientRect();
    onRatio(limit(((event.clientX - box.left) / box.width) * 100));
  };
  const onKeyDown = event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    onRatio(limit(ratio + (event.key === 'ArrowLeft' ? -5 : 5)));
  };
  return (
    <Box id="h5-proto-code-split" role="separator" aria-orientation="vertical" aria-valuenow={ratio} aria-valuemin={25} aria-valuemax={75} tabIndex={0} {...named(t('Resize the editor'))}
      onPointerDown={event => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); }} onPointerMove={move} onKeyDown={onKeyDown}
      sx={{ flex: '0 0 8px', cursor: 'col-resize', touchAction: 'none', display: 'flex', justifyContent: 'center', outline: 'none', bgcolor: 'background.paper',
        '&::before': { content: '""', width: '1px', alignSelf: 'stretch', bgcolor: 'divider' }, '&:hover::before, &:focus-visible::before': { width: '3px', bgcolor: 'primary.main' } }} />
  );
}
