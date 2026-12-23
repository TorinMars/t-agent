import { useEffect, useRef } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { api, errorText, named, t, tfill, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import { TOUCH } from './theme.mjs';
import { matchParts, previewReplacement, replaceInFiles, runSearch, sameQuery, searchOf, setSearch, undoReplace } from './editor-search.mjs';
import { settleUnsaved } from './editor-controller.mjs';
import { baseName, parentOf } from './editor-util.mjs';
import { MONO } from './editor-cm.mjs';

const UNDO_MS = 10000;
const ERRORS = { SEARCH_PATTERN_INVALID: 'This is not a valid regular expression', FILE_PATH_INVALID: 'A file pattern is not valid' };
const FIELD = { '& .MuiInputBase-input': { fontSize: 13, py: 0.5 }, [TOUCH]: { '& .MuiInputBase-input': { fontSize: 16, py: 1.25 } } };
const ROW = { display: 'flex', alignItems: 'center', width: '100%', minHeight: 22, textAlign: 'left', '&:hover, &.Mui-focusVisible': { bgcolor: 'action.hover' }, [TOUCH]: { minHeight: 44 } };

function Toggle({ id, on, label, text, onClick }) {
  return (
    <ButtonBase id={id} aria-pressed={on} {...named(label)} onClick={onClick} sx={{ flex: '0 0 auto', minWidth: 24, height: 24, px: 0.5, borderRadius: 1, fontFamily: MONO, fontSize: 12, border: 1, borderColor: on ? 'primary.main' : 'transparent', color: on ? 'primary.main' : 'text.secondary', [TOUCH]: { minWidth: 44, height: 44 } }}>{text}</ButtonBase>
  );
}

// Search in the whole folder, grouped by file, with replace in one file or in all of them ("Search and replace" in docs/design/file-editor.md).
export function EditorSearch({ editor, workspace: ws }) {
  const state = searchOf(ws);
  const field = useRef(null);
  const set = patch => setSearch(ws, api, patch);
  const run = () => void runSearch(ws, api);
  // A request to search from the keyboard or the menu focuses the field.
  useEffect(() => {
    if (state.focus && state.focus !== state.focused) { state.focused = state.focus; field.current?.focus(); field.current?.select(); }
  }, [state.focus]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ws.caps.search) return <Typography id="h5-editor-search-note" variant="body2" color="text.secondary" sx={{ px: 1.5, py: 1 }}>{t('This engine is older and cannot do this')}</Typography>;

  const results = state.results;
  const current = { q: state.q, regex: state.regex, matchCase: state.matchCase, word: state.word, include: state.include.trim(), exclude: state.exclude.trim() };
  const stale = !results || !sameQuery(results.query, current);
  const canReplace = ws.writable && !stale && !state.busy && !state.replacing && results.total > 0;

  const replace = async paths => {
    const ui = editor.ui;
    const { query } = results;
    const replacement = state.replace;
    const chosen = results.groups.filter(group => paths.includes(group.path));
    const count = chosen.reduce((sum, group) => sum + group.matches.length, 0);
    const ok = await ui.confirm({
      title: chosen.length === 1 ? t('Replace in this file?') : t('Replace in all these files?'), confirmLabel: t('Replace'),
      body: [
        tfill('Matches to replace: {1}. Files: {2}.', count, chosen.length),
        ...(chosen.length === 1 ? [{ raw: chosen[0].path }] : []),
        ...(results.truncated && chosen.length > 1 ? [t('The search stopped early: only the files listed are changed.')] : []),
      ],
    });
    if (!ok) return;
    // Unsaved text of these files is saved or given up first, so nothing typed is written over.
    if (!await settleUnsaved(ui, paths.map(path => ({ ws, path })))) return;
    state.replacing = true;
    ws.emit();
    const result = await replaceInFiles(ws, api, paths, query, replacement);
    state.replacing = false;
    run();
    if (result.failed.length) ui.notify(`${t('Could not replace in')} ${keep(result.failed.map(item => item.path).join(', '))}`, 'error');
    if (!result.done.length) return;
    ui.notify(tfill('Replaced: {1}. Files: {2}.', result.count, result.done.length), 'success', { ms: UNDO_MS, action: { label: 'Undo', run: () => {
      void undoReplace(ws, api, result.done).then(failed => {
        if (failed.length) ui.notify(`${t('Could not undo')}: ${keep(failed.join(', '))}`, 'error');
        run();
      });
    } } });
  };

  const toggleFile = path => {
    if (state.collapsed.has(path)) state.collapsed.delete(path); else state.collapsed.add(path);
    ws.emit();
  };
  const onEnter = event => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); run(); }
  };
  const input = (id, label, value, patch, extra = {}) => (
    <TextField
      id={id} size="small" fullWidth placeholder={label} value={value} onChange={event => set({ [patch]: event.target.value })} onKeyDown={onEnter} sx={FIELD}
      slotProps={{ htmlInput: { 'aria-label': label, autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false } }} {...extra}
    />
  );

  return (
    <Box id="h5-editor-search" sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <Box sx={{ flex: '0 0 auto', display: 'flex', flexDirection: 'column', gap: 0.5, px: 0.5, pt: 0.5 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
          <IconButton id="h5-editor-search-replace-toggle" size="small" aria-expanded={state.showReplace} {...named(t('Show replace'))} onClick={() => set({ showReplace: !state.showReplace })} sx={{ flex: '0 0 auto', p: 0.25, [TOUCH]: { minWidth: 32, minHeight: 44 } }}>
            <Box component="span" sx={{ display: 'inline-flex', transform: state.showReplace ? 'rotate(90deg)' : 'none' }}><Icon name="treeChevron" size={14} /></Box>
          </IconButton>
          {input('h5-editor-search-input', t('Search in files'), state.q, 'q', { inputRef: field })}
        </Box>
        {state.showReplace ? (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, pl: 2.5, [TOUCH]: { pl: 4.25 } }}>
            {input('h5-editor-search-replace', t('Replace with'), state.replace, 'replace')}
            <Button id="h5-editor-search-replace-all" size="small" disabled={!canReplace} onClick={() => void replace(results.groups.map(group => group.path))} sx={{ flex: '0 0 auto', minWidth: 0, px: 0.75 }}>{t('Replace all')}</Button>
          </Box>
        ) : null}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, pl: 2.5, [TOUCH]: { pl: 0 } }}>
          <Toggle id="h5-editor-search-case" on={state.matchCase} label={t('Match case')} text="Aa" onClick={() => set({ matchCase: !state.matchCase })} />
          <Toggle id="h5-editor-search-word" on={state.word} label={t('Whole word')} text={'\\b'} onClick={() => set({ word: !state.word })} />
          <Toggle id="h5-editor-search-regex" on={state.regex} label={t('Regular expression')} text=".*" onClick={() => set({ regex: !state.regex })} />
          <Box sx={{ flex: 1 }} />
          <Toggle id="h5-editor-search-filters" on={state.showFilters} label={t('Files to include or exclude')} text="…" onClick={() => set({ showFilters: !state.showFilters })} />
        </Box>
        {state.showFilters ? (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, pl: 2.5, [TOUCH]: { pl: 0 } }}>
            {input('h5-editor-search-include', t('Include, e.g. src/**, *.java'), state.include, 'include')}
            {input('h5-editor-search-exclude', t('Exclude, e.g. test, *.min.js'), state.exclude, 'exclude')}
          </Box>
        ) : null}
      </Box>
      <LinearProgress aria-label={t('Searching…')} sx={{ flex: '0 0 auto', height: 2, mt: 0.5, visibility: state.busy || state.replacing ? 'visible' : 'hidden' }} />
      <Box id="h5-editor-search-summary" role="status" sx={{ flex: '0 0 auto', px: 1.5, py: 0.25 }}>
        {state.error ? <Typography variant="caption" color="error.light">{ERRORS[state.error] ? t(ERRORS[state.error]) : errorText({ message: state.error })}</Typography> : null}
        {results ? (
          <Typography variant="caption" color="text.secondary" component="div">
            {results.total ? tfill('Results: {1}. Files: {2}.', results.total, results.groups.length) : t('No results')}
            {results.truncated ? ` ${t(results.limitedBy === 'matches' ? 'Only the first results are shown.' : 'The search stopped early.')}` : ''}
          </Typography>
        ) : null}
      </Box>
      <Box id="h5-editor-search-results" translate="no" sx={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', overscrollBehavior: 'contain', pb: 2, opacity: stale && results ? 0.6 : 1 }}>
        {(results ? results.groups : []).map(group => {
          const open = !state.collapsed.has(group.path);
          return (
            <Box key={group.path} className="h5-editor-search-file" data-path={group.path}>
              <Box sx={{ display: 'flex', alignItems: 'center', pr: 0.5 }}>
                <ButtonBase className="h5-editor-search-head" aria-expanded={open} title={group.path} onClick={() => toggleFile(group.path)} sx={{ ...ROW, flex: '1 1 auto', width: 'auto', minWidth: 0, gap: 0.5, pl: 0.75 }}>
                  <Box component="span" aria-hidden="true" sx={{ flex: '0 0 14px', display: 'inline-flex', color: 'text.secondary', transform: open ? 'rotate(90deg)' : 'none' }}><Icon name="treeChevron" size={14} /></Box>
                  <Typography component="span" noWrap sx={{ flex: '0 1 auto', minWidth: 0, fontSize: 13 }}>{baseName(group.path)}</Typography>
                  <Typography component="span" variant="caption" color="text.secondary" noWrap sx={{ flex: '1 1 0', minWidth: 0 }}>{parentOf(group.path)}</Typography>
                  <Typography component="span" variant="caption" color="text.secondary" sx={{ flex: '0 0 auto' }}>{group.matches.length}</Typography>
                </ButtonBase>
                {state.showReplace && ws.writable ? (
                  <IconButton className="h5-editor-search-replace-file" size="small" disabled={!canReplace} {...named(t('Replace in this file'))} onClick={() => void replace([group.path])} sx={{ p: 0.25, [TOUCH]: { minWidth: 44, minHeight: 44 } }}><Icon name="swap" size={16} /></IconButton>
                ) : null}
              </Box>
              {open ? group.matches.map(match => {
                const parts = matchParts(match);
                const replacing = state.showReplace && !stale;
                return (
                  <ButtonBase
                    key={`${match.line}:${match.column}`} className="h5-editor-search-match" data-line={match.line} data-column={match.column}
                    onClick={() => void editor.openFile(match.path, { line: match.line, column: match.column, length: match.length, preview: true })}
                    sx={{ ...ROW, gap: 0.75, pl: 3, pr: 1, justifyContent: 'flex-start' }}
                  >
                    <Typography component="span" variant="caption" color="text.disabled" sx={{ flex: '0 0 auto', minWidth: 24, textAlign: 'right' }}>{match.line}</Typography>
                    <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'pre', fontFamily: MONO, fontSize: 12 }}>
                      {parts.before}
                      <Box component="mark" sx={{ color: 'inherit', bgcolor: replacing ? 'rgba(242, 157, 168, 0.32)' : 'rgba(255, 183, 77, 0.32)', textDecoration: replacing ? 'line-through' : 'none' }}>{parts.hit}</Box>
                      {replacing ? <Box component="ins" sx={{ textDecoration: 'none', bgcolor: 'rgba(166, 217, 160, 0.28)' }}>{previewReplacement(match, results.query, state.replace)}</Box> : null}
                      {parts.after}
                    </Box>
                  </ButtonBase>
                );
              }) : null}
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}
