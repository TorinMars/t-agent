import { useEffect, useMemo, useRef } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import { MergeView, unifiedMergeView } from '@codemirror/merge';
import { EditorState } from '@codemirror/state';
import { EditorView, lineNumbers, keymap } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { codeHighlight, editorTheme } from './editor-cm.mjs';
import { loadLanguage } from './editor-languages.mjs';
import { editorLanguageOf } from './file-kinds.mjs';
import { LARGE_FILE } from './editor-workspace.mjs';
import { textChange } from './editor-util.mjs';
import { applyTo } from './EditorPane.jsx';

// Two texts against each other: side by side on a wide screen, one column on a phone. `original` is read only; `modified` is editable when `onModified`
// is given. Coloured by the language of `path` when the file is not too large.
export function MergePane({ original, modified, path, phone, onModified }) {
  const host = useRef(null);
  const theme = useTheme();
  const follow = useRef(onModified);
  follow.current = onModified;
  const editable = Boolean(onModified);
  useEffect(() => {
    let view = null;
    let gone = false;
    const language = modified.length + original.length > LARGE_FILE ? null : editorLanguageOf(path);
    void Promise.resolve(language ? loadLanguage(language) : null).catch(() => null).then(support => {
      if (gone || !host.current) return;
      const common = [lineNumbers(), editorTheme(theme), codeHighlight, support || []];
      const readOnly = [EditorState.readOnly.of(true), EditorView.editable.of(false)];
      const own = editable
        ? [history(), keymap.of([...defaultKeymap, ...historyKeymap]), EditorView.updateListener.of(update => { if (update.docChanged) follow.current(update.state.doc.toString()); })]
        : readOnly;
      if (phone) {
        view = new EditorView({ parent: host.current, state: EditorState.create({ doc: modified, extensions: [common, own, unifiedMergeView({ original, mergeControls: false })] }) });
      } else {
        view = new MergeView({ parent: host.current, a: { doc: original, extensions: [common, readOnly] }, b: { doc: modified, extensions: [common, own] }, collapseUnchanged: { margin: 3, minSize: 6 } });
      }
    });
    return () => { gone = true; if (view) view.destroy(); };
  }, [path, original, phone]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Box ref={host} translate="no" sx={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', '& .cm-mergeView': { height: '100%' }, '& .cm-mergeViewEditors': { minHeight: '100%' }, '& .cm-editor': { height: 'auto' }, '& .cm-changedLine': { backgroundColor: 'rgba(144, 202, 249, 0.14) !important' }, '& .cm-deletedChunk': { backgroundColor: 'rgba(242, 157, 168, 0.14)' } }} />
  );
}

// The merge view of the file on disk (read only) against the person's text (editable) ("Saving and conflicts" in docs/design/file-editor.md). Edits of the
// person's side go into the open file at once.
export function EditorCompare({ ws, path, phone, onOverwrite, onReload, onClose }) {
  const doc = ws.doc(path);
  const disk = doc && doc.conflict && doc.conflict.content;
  // The text the view starts with; later edits come from the view itself.
  const mine = useMemo(() => doc.state.doc.toString(), [path, disk]); // eslint-disable-line react-hooks/exhaustive-deps
  const follow = text => {
    const change = textChange(doc.state.doc.toString(), text);
    if (change) { applyTo(doc, { changes: change }); ws.emit(); }
  };
  // The focus goes into the view, so the keys (Escape first) reach it and not the editor under it. In an effect: the conflict dialog that opened the view
  // gives the focus back as it closes, before this runs.
  const closeButton = useRef(null);
  useEffect(() => { closeButton.current?.focus(); }, []);
  const onKeyDown = event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
    event.stopPropagation();
    onClose();
  };
  return (
    <Box id="h5-editor-compare" onKeyDown={onKeyDown} sx={{ position: 'absolute', inset: 0, zIndex: 3, display: 'flex', flexDirection: 'column', bgcolor: 'background.default' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5, px: 1.5, py: 0.5, borderBottom: 1, borderColor: 'divider' }}>
        <Typography variant="subtitle2" sx={{ flex: '1 1 auto', minWidth: 0 }} noWrap>{phone ? t('Compare') : `${t('On disk')}  /  ${t('Yours')}`}</Typography>
        <Button id="h5-editor-compare-reload" size="small" onClick={onReload}>{t('Reload from disk')}</Button>
        <Button id="h5-editor-compare-overwrite" size="small" onClick={onOverwrite}>{t('Overwrite')}</Button>
        <IconButton id="h5-editor-compare-close" ref={closeButton} {...named(t('Close'))} onClick={onClose}><Icon name="close" size={22} /></IconButton>
      </Box>
      {disk === null || disk === undefined ? null : <MergePane original={disk} modified={mine} path={path} phone={phone} onModified={follow} />}
    </Box>
  );
}
