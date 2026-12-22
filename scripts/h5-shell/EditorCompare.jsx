import { useEffect, useRef } from 'react';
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
import { editorTheme } from './editor-cm.mjs';
import { textChange } from './editor-util.mjs';
import { applyTo } from './EditorPane.jsx';

// The merge view of the file on disk (read only) against the person's text (editable): side by side on a wide screen, one column on a phone
// ("Saving and conflicts" in docs/design/file-editor.md). Edits of the person's side go into the open file at once.
export function EditorCompare({ ws, path, phone, onOverwrite, onReload, onClose }) {
  const host = useRef(null);
  const theme = useTheme();
  const doc = ws.doc(path);
  const disk = doc && doc.conflict && doc.conflict.content;
  useEffect(() => {
    if (!host.current || disk === null || disk === undefined) return undefined;
    const mine = doc.state.doc.toString();
    const common = [lineNumbers(), editorTheme(theme)];
    const follow = EditorView.updateListener.of(update => {
      if (!update.docChanged) return;
      const change = textChange(doc.state.doc.toString(), update.state.doc.toString());
      if (change) { applyTo(doc, { changes: change }); ws.emit(); }
    });
    const editable = [history(), keymap.of([...defaultKeymap, ...historyKeymap]), follow];
    let view;
    if (phone) {
      view = new EditorView({ parent: host.current, state: EditorState.create({ doc: mine, extensions: [common, editable, unifiedMergeView({ original: disk, mergeControls: false })] }) });
    } else {
      view = new MergeView({
        parent: host.current,
        a: { doc: disk, extensions: [common, EditorState.readOnly.of(true), EditorView.editable.of(false)] },
        b: { doc: mine, extensions: [common, editable] },
        collapseUnchanged: { margin: 3, minSize: 6 },
      });
    }
    return () => view.destroy();
  }, [path, disk, phone]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Box id="h5-editor-compare" sx={{ position: 'absolute', inset: 0, zIndex: 3, display: 'flex', flexDirection: 'column', bgcolor: 'background.default' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5, px: 1.5, py: 0.5, borderBottom: 1, borderColor: 'divider' }}>
        <Typography variant="subtitle2" sx={{ flex: '1 1 auto', minWidth: 0 }} noWrap>{phone ? t('Compare') : `${t('On disk')}  /  ${t('Yours')}`}</Typography>
        <Button id="h5-editor-compare-reload" size="small" onClick={onReload}>{t('Reload from disk')}</Button>
        <Button id="h5-editor-compare-overwrite" size="small" onClick={onOverwrite}>{t('Overwrite')}</Button>
        <IconButton id="h5-editor-compare-close" {...named(t('Close'))} onClick={onClose}><Icon name="close" size={22} /></IconButton>
      </Box>
      <Box ref={host} translate="no" sx={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', '& .cm-mergeView': { height: '100%' }, '& .cm-mergeViewEditors': { minHeight: '100%' }, '& .cm-editor': { height: 'auto' }, '& .cm-changedLine': { backgroundColor: 'rgba(144, 202, 249, 0.14) !important' }, '& .cm-deletedChunk': { backgroundColor: 'rgba(242, 157, 168, 0.14)' } }} />
    </Box>
  );
}
