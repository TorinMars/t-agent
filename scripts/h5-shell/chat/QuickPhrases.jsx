// The quick phrases of the chat view ("Quick phrases" in docs/design/claude-chat-composer.md; the owner's approved prototype pr-26k9se7shi): one row of
// chips over the input box, the menu of a held chip, and the editor (a bottom sheet on a phone, the side panel's place on a computer). The person's
// text is never translated.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Portal from '@mui/material/Portal';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import TextField from '@mui/material/TextField';
import { useTheme } from '@mui/material/styles';
import { BottomSheet } from '../BottomSheet.jsx';
import { named, t } from '../common.jsx';
import { Icon } from '../Icons.jsx';
import { arrive } from '../motion.mjs';
import { useStore } from '../use-store.mjs';
import { TOUCH } from '../theme.mjs';
import { PHRASE_MAX, PHRASE_TEXT_MAX, newPhraseId, nextOrder, phrasePiece, phrasesFor, taskIdentity } from '../quick-phrases-model.mjs';
import { changePhrases, knownSources, phraseEditor, usePhraseEditor, usePhrases } from '../quick-phrases-state.mjs';
import { useOver, useSidePanelEscape } from './ChatPanel.jsx';

const HOLD_MS = 500;
const HOLD_SLOP = 8;

// The task of the shown session, as the page can name it, and its title.
function useTaskOfSession(ui) {
  const target = useStore(ui, state => state.shownTarget);
  return taskIdentity(target, knownSources());
}

// Puts the phrase into the box at the caret, never sends it. `focus`: a computer's field takes the focus; a touch screen keeps the focus where it was,
// so the keyboard neither opens nor closes.
function insertPhrase(text, focus) {
  const input = document.getElementById('h5-translate-input');
  if (!input) return;
  const from = input.selectionStart == null ? input.value.length : input.selectionStart;
  const to = input.selectionEnd == null ? from : input.selectionEnd;
  input.setRangeText(phrasePiece(input.value.slice(0, from), text), from, to, 'end');
  input.dispatchEvent(new Event('input', { bubbles: true })); // autosize, the layout and the draft kept across devices follow
  if (focus) input.focus({ preventScroll: true });
}

function removePhrase(ui, entry) {
  changePhrases([{ id: entry.id, gone: true }]);
  ui.notify(entry.text, 'info', { key: `phrase-delete:${entry.id}`, lead: 'Phrase deleted', action: { label: 'Undo', run: () => changePhrases([entry]) } });
}

function Chip({ entry, task, onTap, onMenu, fresh }) {
  const node = useRef(null);
  const hold = useRef({ timer: 0, x: 0, y: 0, held: false });
  useEffect(() => () => clearTimeout(hold.current.timer), []);
  useLayoutEffect(() => { if (fresh && node.current) arrive(node.current); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, when it appears
  const stop = () => clearTimeout(hold.current.timer);
  const open = () => { hold.current.held = true; stop(); onMenu(entry, node.current); };
  return (
    <ButtonBase ref={node} className="h5-phrase-chip" data-track="h5-phrase-chip" data-scope={task ? 'task' : 'all'} title={entry.text} translate="no"
      onMouseDown={event => event.preventDefault()}
      onPointerDown={event => {
        hold.current = { timer: 0, x: event.clientX, y: event.clientY, held: false };
        if (event.pointerType !== 'mouse') hold.current.timer = setTimeout(open, HOLD_MS);
      }}
      onPointerMove={event => { if (Math.abs(event.clientX - hold.current.x) > HOLD_SLOP || Math.abs(event.clientY - hold.current.y) > HOLD_SLOP) stop(); }}
      onPointerUp={stop} onPointerCancel={stop} onPointerLeave={stop}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation(); open(); }}
      onClick={() => { if (hold.current.held) { hold.current.held = false; return; } onTap(entry); }}
      sx={theme => ({
        flex: '0 0 auto', height: theme.chat.phrases.row, maxWidth: theme.chat.phrases.max, userSelect: 'none', WebkitTouchCallout: 'none', font: 'inherit',
        [TOUCH]: { height: theme.chat.phrases.tap },
        '&:hover .h5-phrase-pill, &:active .h5-phrase-pill': { bgcolor: 'action.hover' },
      })}>
      <Box component="span" className="h5-phrase-pill" sx={theme => ({
        display: 'block', boxSizing: 'border-box', height: theme.chat.phrases.chip, lineHeight: `${theme.chat.phrases.chip - 2}px`, maxWidth: '100%', px: '10px',
        border: 1, borderColor: task ? theme.chat.phrases.taskBorder : 'divider', color: task ? theme.chat.phrases.taskText : 'text.primary',
        borderRadius: `${theme.chat.phrases.radius}px`, fontSize: theme.chat.phrases.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        [TOUCH]: { height: theme.chat.phrases.chipTouch, lineHeight: `${theme.chat.phrases.chipTouch - 2}px` },
      })}>{entry.text}</Box>
    </ButtonBase>
  );
}

// The row. `hidden`: not drawn (a request card, a browser question or find on a phone). `block`: the input line is on (the box is the chat's card);
// else the classic composer. While the "/" list is open the row keeps its room and is not seen, so that nothing moves while typing.
export function PhraseRow({ ui, hidden, touch, block }) {
  const list = usePhrases();
  const task = useTaskOfSession(ui);
  const slash = useStore(ui, state => Boolean(state.slashOpen));
  const [menu, setMenu] = useState(null); // { entry, x, y }
  const seen = useRef(null); // the ids drawn before, so that a phrase that arrives later fades in
  const groups = phrasesFor(list, task);
  const shown = [...groups.task.map(entry => [entry, true]), ...groups.all.map(entry => [entry, false])];
  const known = seen.current;
  seen.current = new Set([...(known || []), ...shown.map(([entry]) => entry.id)]);
  if (hidden || !shown.length) return null;
  const tap = entry => insertPhrase(entry.text, !touch);
  const openMenu = (entry, node) => { const box = node.getBoundingClientRect(); setMenu({ entry, x: box.left, y: box.top }); };
  const run = action => () => { const { entry } = menu; setMenu(null); action(entry); };
  return (
    <Box className="h5-phrases" role="group" aria-label={t('Quick phrases')} data-slash={slash ? '' : undefined}
      sx={theme => ({
        display: 'flex', alignItems: 'center', boxSizing: 'border-box', mx: 'auto', height: theme.chat.phrases.row, position: 'relative', visibility: slash ? 'hidden' : 'visible',
        width: block ? `calc(100% - ${2 * theme.chat.box.side}px)` : '100%', maxWidth: theme.chat.column,
        [TOUCH]: { height: theme.chat.phrases.rowTouch, width: block ? `calc(100% - ${2 * theme.chat.box.sideTouch}px)` : '100%', maxWidth: block ? theme.chat.column - 2 * theme.chat.box.sideTouch : theme.chat.column - 2 * theme.chat.gutterTouch },
      })}>
      <Box className="h5-phrases-run" sx={theme => ({
        flex: '1 1 0', minWidth: 0, display: 'flex', alignItems: 'center', gap: `${theme.chat.phrases.gap}px`, overflowX: 'auto', overflowY: 'hidden', scrollbarWidth: 'none', '&::-webkit-scrollbar': { display: 'none' },
        // The tap areas are 44px high; the row takes 36 and they reach over its edges.
        [TOUCH]: { height: theme.chat.phrases.tap, my: `${(theme.chat.phrases.rowTouch - theme.chat.phrases.tap) / 2}px` },
        maskImage: `linear-gradient(90deg, #000 calc(100% - ${theme.chat.phrases.fade}px), transparent)`,
      })}>
        {shown.map(([entry, own]) => <Chip key={entry.id} entry={entry} task={own} onTap={tap} onMenu={openMenu} fresh={Boolean(known) && !known.has(entry.id)} />)}
      </Box>
      <IconButton className="h5-phrases-edit" data-track="h5-phrases-edit" {...named(t('Edit quick phrases'))} onMouseDown={event => event.preventDefault()} onClick={() => phraseEditor.open('')}
        sx={theme => ({ flex: `0 0 ${theme.chat.phrases.pencil}px`, width: theme.chat.phrases.pencil, height: theme.chat.phrases.pencil, color: 'text.secondary', [TOUCH]: { flexBasis: theme.chat.phrases.tap, width: theme.chat.phrases.tap, height: theme.chat.phrases.tap, my: `${(theme.chat.phrases.rowTouch - theme.chat.phrases.tap) / 2}px` } })}>
        <Icon name="edit" size={18} />
      </IconButton>
      <Menu id="h5-phrase-menu" open={Boolean(menu)} onClose={() => setMenu(null)} anchorReference="anchorPosition" anchorPosition={menu ? { left: menu.x, top: menu.y } : undefined}
        transformOrigin={{ vertical: 'bottom', horizontal: 'left' }} autoFocus={false} slotProps={{ list: { 'aria-label': t('Quick phrase') } }}>
        {menu ? [
          <MenuItem key="send" id="h5-phrase-send" onClick={run(entry => { void ui.actions.chatSendSuggestion(entry.text); })} sx={{ [TOUCH]: { minHeight: 48 } }}>{t('Send now')}</MenuItem>,
          <MenuItem key="edit" id="h5-phrase-edit" onClick={run(entry => phraseEditor.open(entry.id))} sx={{ [TOUCH]: { minHeight: 48 } }}>{t('Edit')}</MenuItem>,
          <MenuItem key="delete" id="h5-phrase-delete" onClick={run(entry => removePhrase(ui, entry))} sx={{ [TOUCH]: { minHeight: 48 } }}>{t('Delete')}</MenuItem>,
        ] : null}
      </Menu>
    </Box>
  );
}

const HEADING = { px: 2, pt: 1.25, pb: 0.5, fontSize: 11, color: 'text.secondary', textTransform: 'uppercase' };
const ROW = { display: 'flex', alignItems: 'center', gap: 0.5, pl: 2, pr: 0.5, minHeight: 32, borderTop: 1, borderColor: 'divider', fontSize: 13, [TOUCH]: { minHeight: 44 } };
const ACT = { color: 'text.secondary', [TOUCH]: { width: 36, height: 44 } };

// The form of one phrase: the text and whom it is for.
function Form({ entry, task, onSave, onCancel }) {
  const [text, setText] = useState(entry ? entry.text : '');
  const [scope, setScope] = useState(entry && entry.task ? 'task' : 'all');
  const input = useRef(null);
  useEffect(() => { input.current?.focus(); }, []);
  const save = event => {
    event.preventDefault();
    if (text.trim()) onSave(text.trim(), scope);
  };
  return (
    <Box component="form" className="h5-phrase-form" onSubmit={save} sx={{ px: 2, py: 1, borderTop: 1, borderColor: 'divider' }}>
      <TextField inputRef={input} className="h5-phrase-text" fullWidth multiline minRows={2} maxRows={6} size="small" value={text} label={t('Phrase')}
        onChange={event => setText(event.target.value)} slotProps={{ htmlInput: { maxLength: PHRASE_TEXT_MAX, translate: 'no' } }} />
      <RadioGroup value={scope} onChange={event => setScope(event.target.value)} aria-label={t('For which sessions')}>
        <FormControlLabel value="all" control={<Radio size="small" />} label={t('All sessions')} />
        <FormControlLabel value="task" disabled={!task} control={<Radio size="small" />} label={t('This task only')} />
      </RadioGroup>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, '& button': { [TOUCH]: { minHeight: 44 } } }}>
        <Button id="h5-phrase-cancel" onClick={onCancel}>{t('Cancel')}</Button>
        <Button id="h5-phrase-save" type="submit" variant="contained" disabled={!text.trim()}>{t('Save')}</Button>
      </Box>
    </Box>
  );
}

function Editor({ ui, edit }) {
  const list = usePhrases();
  const task = useTaskOfSession(ui);
  const taskName = useStore(ui, state => state.taskName || '');
  const [form, setForm] = useState(edit); // '' closed, 'new', or a phrase id
  useEffect(() => { setForm(edit); }, [edit]);
  const groups = phrasesFor(list, task);
  const entry = list.find(item => item.id === form) || null;
  const save = (text, scope) => {
    const own = scope === 'task' && task ? task : { instance: '', task: '' };
    if (entry) {
      // Moved to the other group: to its end.
      const moved = Boolean(entry.task) !== Boolean(own.task);
      changePhrases([{ id: entry.id, text, instance: own.instance, task: own.task, order: moved ? nextOrder(list) : entry.order }]);
    } else {
      if (list.length >= PHRASE_MAX) return;
      changePhrases([{ id: newPhraseId(), text, instance: own.instance, task: own.task, order: nextOrder(list) }]);
    }
    setForm('');
  };
  const up = item => {
    const order = window.TAPageState.phraseOrder(list, item.id, 'up');
    if (order !== null) changePhrases([{ ...item, order }]);
  };
  const rows = (items, empty) => (items.length ? items.map((item, index) => (
    <Box key={item.id} className="h5-phrase-row" data-id={item.id} sx={ROW}>
      <Box component="span" translate="no" sx={{ flex: '1 1 auto', minWidth: 0, py: 0.75, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{item.text}</Box>
      <IconButton size="small" className="h5-phrase-up" {...named(t('Move up'))} disabled={!index} onClick={() => up(item)} sx={ACT}><Icon name="arrowUp" size={18} /></IconButton>
      <IconButton size="small" className="h5-phrase-change" {...named(t('Edit'))} onClick={() => setForm(item.id)} sx={ACT}><Icon name="edit" size={18} /></IconButton>
      <IconButton size="small" className="h5-phrase-remove" {...named(t('Delete'))} onClick={() => removePhrase(ui, item)} sx={ACT}><Icon name="close" size={18} /></IconButton>
    </Box>
  )) : <Box sx={{ ...ROW, color: 'text.disabled' }}>{t(empty)}</Box>);
  return (
    <>
      {task ? (
        <>
          <Box component="h3" sx={{ ...HEADING, m: 0, fontWeight: 400 }}>{t('This task')}{taskName ? <span translate="no">{` · ${taskName}`}</span> : null}</Box>
          {rows(groups.task, 'No phrases for this task')}
        </>
      ) : null}
      <Box component="h3" sx={{ ...HEADING, m: 0, fontWeight: 400 }}>{t('All sessions')}</Box>
      {rows(groups.all, 'No phrases yet')}
      <ButtonBase id="h5-phrase-add" disabled={list.length >= PHRASE_MAX} onClick={() => setForm('new')} sx={{ ...ROW, width: '100%', justifyContent: 'flex-start', gap: 1, color: 'primary.main', borderBottom: 0 }}>
        <Icon name="add" size={18} />{t('Add phrase')}
      </ButtonBase>
      {form ? <Form key={form} entry={entry} task={task} onSave={save} onCancel={() => setForm('')} /> : null}
      <Box sx={{ px: 2, py: 1, fontSize: 11, color: 'text.secondary' }}>{t('You can also ask an agent to add a phrase. The list is the same on every device.')}</Box>
    </>
  );
}

function Head({ onClose, height }) {
  return (
    <Box data-sheet-grip="" data-window-drag sx={{ flex: '0 0 auto', height, display: 'flex', alignItems: 'center', pl: 2, pr: 1, borderBottom: 1, borderColor: 'divider' }}>
      <Box component="h2" sx={{ flex: '1 1 auto', minWidth: 0, m: 0, fontSize: 16, fontWeight: 500 }}>{t('Quick phrases')}</Box>
      <Button id="h5-phrase-done" onClick={onClose} sx={{ [TOUCH]: { minHeight: 44 } }}>{t('Done')}</Button>
    </Box>
  );
}
const BODY = { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', pb: 1 };

export function PhraseEditor({ ui, phone }) {
  const state = usePhraseEditor();
  const open = Boolean(state);
  const { side, sideRoom } = useTheme().chat;
  const over = useOver(open && !phone, side, sideRoom);
  useSidePanelEscape(open && !phone, phraseEditor.close, 'aside#h5-phrase-editor');
  const beside = open && !phone && !over;
  useLayoutEffect(() => {
    if (!beside) return undefined;
    document.documentElement.setAttribute('data-chat-panel', '');
    return () => document.documentElement.removeAttribute('data-chat-panel');
  }, [beside]);
  useEffect(() => () => phraseEditor.close(), []); // the chat is left
  if (!open) return null;
  const body = <Box sx={BODY}><Editor ui={ui} edit={state.edit} /></Box>;
  if (phone) {
    return (
      <BottomSheet open onClose={phraseEditor.close} slotProps={{ paper: { id: 'h5-phrase-editor', role: 'dialog', 'aria-label': t('Quick phrases'), sx: { maxHeight: '82dvh', display: 'flex', flexDirection: 'column', pb: 'env(safe-area-inset-bottom)' } } }}>
        <Head onClose={phraseEditor.close} height={48} />
        {body}
      </BottomSheet>
    );
  }
  return (
    <Portal>
      <Box component="aside" id="h5-phrase-editor" aria-label={t('Quick phrases')}
        sx={theme => ({ position: 'fixed', top: over ? over.top : 0, right: 0, bottom: 0, width: theme.chat.side, zIndex: theme.zIndex.appBar - 1, display: 'flex', flexDirection: 'column', bgcolor: theme.chat.code, borderLeft: 1, borderColor: 'divider', color: 'text.primary', ...(over ? { boxShadow: theme.shadows[8] } : null) })}>
        <Head onClose={phraseEditor.close} height={40} />
        {body}
      </Box>
    </Portal>
  );
}
