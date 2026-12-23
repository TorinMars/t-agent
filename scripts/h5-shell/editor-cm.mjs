// CodeMirror 6 as the Editor app uses it: the extensions of one file's state, its dark theme built from the MUI theme (the code colours are the file
// viewer's, public/css/h5.css, so a file looks the same in both), the phrases of its panels in the page's language and the indentation of the file
// ("The editor" in docs/design/file-editor.md).
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, crosshairCursor, drawSelection, dropCursor, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, rectangularSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { HighlightStyle, bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { gotoLine, highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { autocompletion, closeBrackets, closeBracketsKeymap, completeAnyWord, completionKeymap } from '@codemirror/autocomplete';
import { tags } from '@lezer/highlight';
import { t } from './common.jsx';
import { detectIndent } from './editor-util.mjs';

const CODE = { comment: '#a0afc4', keyword: '#c5a5ff', string: '#a6d9a0', number: '#f1bd86', title: '#91caff', builtin: '#80d4d4', tag: '#f29da8' };
const HIGHLIGHT = HighlightStyle.define([
  { tag: [tags.comment, tags.quote], color: CODE.comment, fontStyle: 'italic' },
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword, tags.controlKeyword, tags.moduleKeyword, tags.bool, tags.null, tags.atom, tags.self], color: CODE.keyword },
  { tag: [tags.string, tags.special(tags.string), tags.regexp, tags.inserted], color: CODE.string },
  { tag: [tags.number, tags.attributeName, tags.variableName, tags.special(tags.variableName), tags.labelName], color: CODE.number },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.heading, tags.definition(tags.typeName)], color: CODE.title },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.macroName, tags.meta, tags.standard(tags.name)], color: CODE.builtin },
  { tag: [tags.tagName, tags.deleted, tags.invalid], color: CODE.tag },
  { tag: tags.propertyName, color: CODE.title },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: 'bold' },
  { tag: tags.link, textDecoration: 'underline' },
]);

export const codeHighlight = syntaxHighlighting(HIGHLIGHT);
export const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

export function editorTheme(theme) {
  const { palette } = theme;
  const panelButton = {
    backgroundImage: 'none', backgroundColor: 'transparent', border: '0', borderRadius: '8px', color: palette.primary.main, fontFamily: theme.typography.fontFamily,
    fontSize: '13px', fontWeight: 500, padding: '6px 10px', cursor: 'pointer', margin: '0', textTransform: 'none',
  };
  return EditorView.theme({
    '&': { height: '100%', fontSize: '13px', color: palette.text.primary, backgroundColor: palette.background.default },
    'html[data-input="touch"] &': { fontSize: '16px' }, // below 16px a phone zooms the page when the field takes the focus
    '.cm-scroller': { fontFamily: MONO, lineHeight: '20px', overscrollBehavior: 'contain' },
    'html[data-input="touch"] & .cm-scroller': { lineHeight: '24px' },
    '.cm-content': { caretColor: palette.primary.main, fontVariantLigatures: 'none', padding: '8px 0' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: palette.primary.main, borderLeftWidth: '2px' },
    '&.cm-focused': { outline: 'none' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'rgba(144, 202, 249, 0.28)' },
    '.cm-activeLine': { backgroundColor: 'rgba(255, 255, 255, 0.05)' },
    '.cm-gutters': { backgroundColor: palette.background.default, color: palette.text.disabled, border: '0' },
    '.cm-activeLineGutter': { backgroundColor: 'rgba(255, 255, 255, 0.08)', color: palette.text.secondary },
    '.cm-selectionMatch': { backgroundColor: 'rgba(255, 255, 255, 0.12)' },
    '&.cm-focused .cm-matchingBracket, .cm-matchingBracket': { backgroundColor: 'rgba(144, 202, 249, 0.24)', outline: '1px solid rgba(144, 202, 249, 0.5)' },
    '.cm-searchMatch': { backgroundColor: 'rgba(255, 183, 77, 0.32)' },
    '.cm-searchMatch-selected': { backgroundColor: 'rgba(255, 183, 77, 0.6)' },
    '.cm-foldPlaceholder': { backgroundColor: 'rgba(255, 255, 255, 0.12)', border: '0', color: palette.text.secondary, padding: '0 6px' },
    '.cm-tooltip': { backgroundColor: '#2c2c2c', color: palette.text.primary, border: `1px solid ${palette.divider}`, borderRadius: '4px', boxShadow: theme.shadows[4] },
    '.cm-tooltip-autocomplete ul li': { padding: '4px 12px !important' },
    '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'rgba(144, 202, 249, 0.16) !important', color: `${palette.text.primary} !important` },
    '.cm-panels': { backgroundColor: palette.background.paper, color: palette.text.primary },
    '.cm-panels-top': { borderBottom: `1px solid ${palette.divider}` },
    '.cm-panel.cm-search, .cm-panel.cm-gotoLine': { padding: '8px 40px 8px 12px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px', fontFamily: theme.typography.fontFamily },
    '.cm-panel.cm-search br': { flexBasis: '100%', height: '0', content: '""' },
    '.cm-panel input.cm-textfield': {
      backgroundColor: 'transparent', color: palette.text.primary, border: `1px solid ${palette.text.disabled}`, borderRadius: '4px', fontSize: '14px', padding: '6px 10px', margin: '0', minWidth: '0', width: '220px',
    },
    '.cm-panel input.cm-textfield:focus': { outline: 'none', borderColor: palette.primary.main },
    'html[data-input="touch"] & .cm-panel input.cm-textfield': { fontSize: '16px', minHeight: '44px', width: '100%' },
    '.cm-panel button.cm-button': panelButton,
    '.cm-panel button.cm-button:hover': { backgroundColor: 'rgba(144, 202, 249, 0.08)' },
    'html[data-input="touch"] & .cm-panel button.cm-button': { minHeight: '44px', minWidth: '44px' },
    '.cm-panel.cm-search label': { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '13px', color: palette.text.secondary, margin: '0' },
    'html[data-input="touch"] & .cm-panel.cm-search label': { minHeight: '44px' },
    '.cm-panel.cm-search input[type="checkbox"]': { accentColor: palette.primary.main, width: '16px', height: '16px', margin: '0' },
    '.cm-panel [name="close"]': { position: 'absolute', top: '8px', right: '8px', color: palette.text.secondary, fontSize: '20px', background: 'transparent', border: '0', cursor: 'pointer', width: '28px', height: '28px' },
    'html[data-input="touch"] & .cm-panel [name="close"]': { width: '44px', height: '44px', top: '4px', right: '0' },
  }, { dark: true });
}

// The words CodeMirror's panels show, in the page's language. In English its buttons and boxes get sentence case (CodeMirror writes them in lower case).
const CONTROLS = new Set(['next', 'previous', 'all', 'match case', 'regexp', 'by word', 'replace', 'replace all', 'go']);
function phrases() {
  const words = ['Find', 'Replace', 'next', 'previous', 'all', 'match case', 'regexp', 'by word', 'replace', 'replace all', 'close', 'Go to line', 'go', 'Fold line', 'Unfold line',
    'folded code', 'unfold', 'current match', 'on line', 'replaced match on line $', 'replaced $ matches', 'to'];
  // Kept under `editor panel: <word>`: the bare words ("to", "all") would be translated wherever they stand alone on the page.
  const english = word => (CONTROLS.has(word) ? word[0].toUpperCase() + word.slice(1) : word);
  return EditorState.phrases.of(Object.fromEntries(words.map(word => [word, t(`editor panel: ${word}`) === `editor panel: ${word}` ? english(word) : t(`editor panel: ${word}`)])));
}

export const wrapSlot = new Compartment();
export const languageSlot = new Compartment();
export const readOnlySlot = new Compartment();
export const extraSlot = new Compartment();

export const wrapExtension = on => (on ? EditorView.lineWrapping : []);
export const readOnlyExtension = on => (on ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []);

export function indentExtension(indent) {
  return [indentUnit.of(indent.tabs ? '\t' : ' '.repeat(indent.width)), EditorState.tabSize.of(indent.width)];
}

// The extensions of a new state of `doc` (editor-workspace.mjs): `theme` the MUI theme, `text` the file's content.
export function fileExtensions({ doc, text, theme, wrap, readOnly, onIndent }) {
  const indent = detectIndent(text);
  doc.indent = indent;
  if (onIndent) onIndent(indent);
  const heavy = !doc.large;
  return [
    lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), history(), drawSelection(), dropCursor(),
    EditorState.allowMultipleSelections.of(true), rectangularSelection(), crosshairCursor(), highlightActiveLine(),
    heavy ? [foldGutter(), indentOnInput(), bracketMatching(), closeBrackets(), autocompletion({ override: [completeAnyWord] }), highlightSelectionMatches(), codeHighlight] : [],
    search({ top: true }),
    keymap.of([
      { key: 'Mod-g', run: gotoLine, preventDefault: true }, { key: 'Ctrl-g', run: gotoLine, preventDefault: true },
      ...closeBracketsKeymap, ...searchKeymap.filter(item => !['Mod-g', 'Mod-Alt-g'].includes(item.key)), ...completionKeymap,
      ...defaultKeymap, ...historyKeymap, ...foldKeymap, indentWithTab,
    ]),
    phrases(),
    indentExtension(indent),
    editorTheme(theme),
    EditorView.contentAttributes.of({ 'aria-label': doc.path, autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' }),
    wrapSlot.of(wrapExtension(wrap)),
    readOnlySlot.of(readOnlyExtension(readOnly)),
    languageSlot.of([]),
    extraSlot.of([]),
  ];
}
