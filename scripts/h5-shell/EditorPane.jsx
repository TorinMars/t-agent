import { useEffect, useRef } from 'react';
import Box from '@mui/material/Box';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { languageSlot, extraSlot, readOnlyExtension, readOnlySlot, wrapExtension, wrapSlot } from './editor-cm.mjs';
import { loadLanguage } from './editor-languages.mjs';
import { extensionsFor } from './editor-extensions.mjs';
import { editorLanguageOf } from './file-kinds.mjs';

export const applyTo = (doc, spec) => { if (doc.view) doc.view.dispatch(spec); else if (doc.state) doc.state = doc.state.update(spec).state; };

// Puts the cursor at a place (lines and columns count from 1) and scrolls it to the middle.
export function revealPlace(view, { line, column, length = 0 }) {
  const target = view.state.doc.line(Math.min(Math.max(1, line || 1), view.state.doc.lines));
  const at = Math.min(target.to, target.from + Math.max(0, (column || 1) - 1));
  view.dispatch({ selection: { anchor: at, head: Math.min(target.to, at + Math.max(0, length)) }, effects: EditorView.scrollIntoView(at, { y: 'center' }) });
}

async function setLanguage(doc, ws, editor) {
  const language = editorLanguageOf(doc.path);
  const tag = `${doc.path}|${language}`;
  if (doc.languageFor === tag) return;
  doc.languageFor = tag;
  const support = doc.large || !language ? null : await loadLanguage(language);
  if (doc.languageFor !== tag) return; // renamed meanwhile
  applyTo(doc, { effects: [languageSlot.reconfigure(support || []), extraSlot.reconfigure(extensionsFor({ path: doc.path, language, workspace: ws, editor }))] });
}

// The one CodeMirror view: it shows the state of the active file and keeps each file's state and scroll position when another is shown.
export function EditorPane({ ws, doc, editor, wrap, readOnly, onStatus, onEdit, onBlur }) {
  const host = useRef(null);
  const view = useRef(null);
  const shown = useRef(null);
  const live = useRef({});
  live.current = { ws, onStatus, onEdit, onBlur, wrap, readOnly, editor };

  useEffect(() => {
    const created = new EditorView({
      parent: host.current,
      state: EditorState.create({}),
      dispatchTransactions: (transactions, target) => {
        target.update(transactions);
        const open = shown.current;
        if (!open) return;
        const edited = transactions.some(item => item.docChanged);
        live.current.ws.update(open, target.state, edited);
        if (edited || transactions.some(item => item.selection)) live.current.onStatus(open, target.state);
        if (edited) live.current.onEdit(open);
      },
    });
    view.current = created;
    const blur = () => setTimeout(() => { if (!created.hasFocus) live.current.onBlur(); }, 0);
    created.contentDOM.addEventListener('blur', blur);
    return () => { if (shown.current) shown.current.scroll = created.scrollSnapshot(); created.destroy(); view.current = null; };
  }, []);

  const ready = Boolean(doc && doc.status === 'ready');
  useEffect(() => {
    const node = view.current;
    if (!node || !ready) return undefined;
    shown.current = doc;
    doc.view = node;
    node.setState(doc.state);
    node.dispatch({ effects: [wrapSlot.reconfigure(wrapExtension(live.current.wrap)), readOnlySlot.reconfigure(readOnlyExtension(live.current.readOnly)), ...(doc.scroll ? [doc.scroll] : [])] });
    if (doc.reveal) { revealPlace(node, doc.reveal); doc.reveal = null; }
    void setLanguage(doc, ws, live.current.editor);
    live.current.onStatus(doc, node.state);
    return () => {
      // The view may be gone already (the layer closed).
      if (view.current) doc.scroll = view.current.scrollSnapshot();
      doc.view = null;
      shown.current = null;
    };
  }, [ws, doc, ready, doc && doc.path]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (view.current && shown.current) view.current.dispatch({ effects: [wrapSlot.reconfigure(wrapExtension(wrap)), readOnlySlot.reconfigure(readOnlyExtension(readOnly))] });
  }, [wrap, readOnly]);

  useEffect(() => {
    editor.view = view;
    return () => { if (editor.view === view) editor.view = null; };
  }, [editor]);

  return <Box ref={host} id="h5-editor-text" translate="no" data-path={ready ? doc.path : undefined} sx={{ flex: '1 1 auto', minHeight: 0, minWidth: 0, display: ready ? 'block' : 'none', '& .cm-editor': { height: '100%' } }} />;
}
