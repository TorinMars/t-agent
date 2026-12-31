import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { alpha, useTheme } from '@mui/material/styles';
import { Reveal, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { INPUT_INSIDE, failure } from './Form.jsx';
import { TOUCH, dense, PRESS } from './theme.mjs';

// Settings as rows ("Settings rows" in docs/design/settings-rows.md): a part is a small heading over one surface of rows (`SettingsPart`), a setting is
// one row (`SettingRow`) with its name, at most one dim line and one control; a choice is saved when it is made (`SwitchSettingRow`, `ChoiceRow`,
// with `useRowSave`), and `ListRow` is one line of a list. A service that is saved with a button is a row that opens its form in place (`more` of
// `SettingRow`, with `FormRows`, `FieldGrid`, `HowItWorks` and `FormActions`). Every number comes from `theme.settings`. Test hooks: `.h5-setting-part`, `.h5-row`.

// A phone: the name and the control share the first line, the dim line goes under them over the whole width.
const NARROW = '@media (max-width: 599.95px)';
const idOf = (sec, name) => (sec ? `h5-sec-${sec}` : `h5-rows-${name}`);

// The heading (an h3 with the id `<id>-title`: the index of a page lists them; a row's name is no heading), the surface and the hint under it. `sec`: a part of settings-tabs.mjs (the DOM id `h5-sec-<sec>`, the search and the links into it);
// `name` for a heading that holds several parts, each row of which has its own `sec`. A part with no row in this tab is not drawn.
export function SettingsPart({ sec = null, name = '', title, aside = null, hint = null, children }) {
  const id = idOf(sec, name);
  const { settings } = useTheme();
  return (
    <Box
      component="section" id={id} aria-labelledby={`${id}-title`} className="h5-setting-part"
      sx={{ display: 'flex', flexDirection: 'column', minWidth: 0, scrollMarginTop: 24, '&:not(:has(.h5-row))': { display: 'none' } }}
    >
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, px: 0.25, mb: 0.5 }}>
        <Typography
          id={`${id}-title`} component="h3" variant="overline" color="text.secondary" className="h5-setting-subheading"
          sx={theme => ({ lineHeight: `${theme.settings.headingLine}px`, overflowWrap: 'anywhere' })}
        >{t(title)}</Typography>
        {aside}
      </Box>
      <Card
        elevation={1} className="h5-setting-card"
        sx={{
          // Each row draws its own divider at its top, and the first one is pushed under the card's edge; a locked part (CoreLock) adds no room.
          '& > .h5-rows': { marginTop: '-1px' }, '& fieldset': { gap: 0 },
        }}
      >
        <Box className="h5-rows" sx={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>{children}</Box>
      </Card>
      {hint ? <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.25, px: 0.25, pt: `${settings.pointer.padY * 2}px`, '& > .h5-setting-hint': { ...dense({ typography: 'caption' }) } }}>{hint}</Box> : null}
    </Box>
  );
}

// The look shared by every row.
const rowSx = theme => ({
  borderTop: `1px solid ${theme.palette.divider}`, boxSizing: 'border-box', minWidth: 0,
  padding: `${theme.settings.touch.padY}px ${theme.settings.padRight}px ${theme.settings.touch.padY}px ${theme.settings.padLeft}px`,
  minHeight: theme.settings.touch.row,
  'fieldset.h5-main-locked &': { opacity: 0.72 },
});
const denseRow = theme => dense({ paddingTop: `${theme.settings.pointer.padY}px`, paddingBottom: `${theme.settings.pointer.padY}px`, minHeight: theme.settings.pointer.row });

// The opening and closing of a row's block (the details of a list row, the form of a form row): closed at first. `rowKey`: inside `FormRows` the
// rows share one open row, so opening one closes the other; else the state is the row's own and stored nowhere.
const OpenRow = createContext(null);
function useDisclosure(rowKey, id) {
  const group = useContext(OpenRow);
  const [own, setOwn] = useState(false);
  const ownId = useId();
  const shared = group && rowKey ? group : null;
  const open = shared ? shared.open === rowKey : own;
  const toggle = () => (shared ? shared.choose(open ? null : rowKey) : setOwn(value => !value));
  return { open, toggle, blockId: id || ownId };
}

// The form rows of one page: at most one is open. `request` ({ section, seq }, from `ui.actions.openSettings(id)`) opens the row named by the section
// when it is one of `keys`; another section leaves the rows as they are (the group brings it into view, Form.jsx).
export function FormRows({ keys, request = null, children }) {
  const [open, choose] = useState(null);
  const seen = useRef(null);
  useEffect(() => {
    if (!request || seen.current === request.seq) return;
    seen.current = request.seq;
    if (keys.includes(request.section)) choose(request.section);
  }, [request]); // eslint-disable-line react-hooks/exhaustive-deps -- `keys` is fixed
  return <OpenRow.Provider value={{ open, choose }}>{children}</OpenRow.Provider>;
}

// The chevron at the end of a row that opens: down when closed, up when open.
const Chevron = ({ open }) => <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', transform: open ? 'rotate(180deg)' : 'none' }}><Icon name="down" size={16} /></Box>;

// A row whose whole first line is the button that opens its form under it ("A row that opens a form" in docs/design/settings-rows.md). The form stays
// mounted while closed, so what was typed is kept; a closed row whose form has edits that are not saved (`unsaved`) says so instead of `state`.
function FormRow({ className, rowKey, title, titleId, side, desc, descId, state, unsaved, more, moreId, ...rowProps }) {
  const { open, toggle, blockId } = useDisclosure(rowKey, moreId);
  const stateId = `${titleId}-state`;
  const shownState = !open && unsaved ? <RowState tone="warning">{t('Not saved')}</RowState> : state;
  return (
    <Box className={['h5-row h5-form-row', className].filter(Boolean).join(' ')} {...rowProps} sx={theme => ({ borderTop: `1px solid ${theme.palette.divider}`, minWidth: 0 })}>
      <ButtonBase
        component="button" type="button" className="h5-row-line" aria-expanded={open} aria-controls={blockId}
        aria-labelledby={shownState ? `${titleId} ${stateId}` : titleId} aria-describedby={desc ? descId || `${titleId}-desc` : undefined} onClick={toggle}
        sx={[
          theme => ({
            ...rowSx(theme), borderTop: 0, width: '100%', textAlign: 'left', display: 'grid', columnGap: `${theme.settings.gap}px`, alignItems: 'center', alignContent: 'center',
            gridTemplateColumns: 'minmax(0, 1fr) auto auto', [NARROW]: { gridTemplateColumns: `minmax(${theme.settings.nameShare}, 1fr) minmax(0, auto) auto` },
            '&:hover': { backgroundColor: theme.palette.action.hover }, '&.Mui-focusVisible': { backgroundColor: theme.palette.action.focus },
            ...(desc ? { minHeight: theme.settings.touch.twoLines } : {}),
          }),
          theme => denseRow(theme), desc ? theme => dense({ minHeight: theme.settings.pointer.twoLines }) : false,
        ]}
      >
        <Box component="span" sx={{ gridColumn: 1, gridRow: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, minWidth: 0, minHeight: 24, ...dense({ minHeight: 20 }) }}>
          <Typography component="span" id={titleId} variant="body1" sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
          {side}
        </Box>
        {desc ? (
          <Typography
            component="span" id={descId || `${titleId}-desc`} variant="body2" color="text.secondary" className="h5-setting-hint"
            sx={{ gridColumn: 1, gridRow: 2, display: 'block', overflowWrap: 'anywhere', ...dense({ typography: 'caption', lineHeight: '18px' }), [NARROW]: { gridColumn: '1 / -1', mt: 0.25 } }}
          >{desc}</Typography>
        ) : null}
        <Box component="span" id={stateId} className="h5-row-state" sx={{ gridColumn: 2, gridRow: desc ? '1 / span 2' : 1, display: 'flex', justifyContent: 'flex-end', textAlign: 'right', minWidth: 0, [NARROW]: { gridRow: 1 } }}>{shownState}</Box>
        <Box component="span" sx={{ gridColumn: 3, gridRow: desc ? '1 / span 2' : 1, display: 'inline-flex', color: 'text.secondary', [NARROW]: { gridRow: 1 } }}><Chevron open={open} /></Box>
      </ButtonBase>
      <Reveal
        in={open} id={blockId} role="region" aria-labelledby={titleId} className="h5-row-form"
        sx={theme => ({ minWidth: 0, padding: `${theme.settings.form.gap}px ${theme.settings.padRight}px ${theme.settings.form.padBottom}px ${theme.settings.padLeft}px`, '&[hidden]': { display: 'none' } })}
      >{more}</Reveal>
    </Box>
  );
}

// Fields two beside each other with a pointer when the form is wide enough (`settings.form.twoColumns`), one a row otherwise. A field that takes the
// whole row has the class `h5-field-wide`.
export function FieldGrid({ children }) {
  return (
    <Box sx={{ containerType: 'inline-size', minWidth: 0 }}>
      <Box
        className="h5-field-grid"
        sx={theme => ({
          display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', alignItems: 'start', columnGap: `${theme.settings.form.columnGap}px`, rowGap: `${theme.settings.form.rowGap}px`,
          '& > *': { minWidth: 0 }, '& > .h5-field-wide': { gridColumn: '1 / -1' },
          ...dense({ [`@container (min-width: ${theme.settings.form.twoColumns}px)`]: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' } }),
        })}
      >{children}</Box>
    </Box>
  );
}

// The column of a form's parts. Locked by the main engine (SharedLock), it is dimmed as the cards are.
export function FormColumn({ children, ...rest }) {
  return <Box {...rest} sx={theme => ({ display: 'flex', flexDirection: 'column', minWidth: 0, gap: `${theme.settings.form.gap}px`, '& > p': { m: 0 }, 'fieldset.h5-main-locked &': { opacity: 0.72 } })}>{children}</Box>;
}

// "How it works": a text button that opens a dim block of explanation under it.
export function HowItWorks({ textId, children }) {
  const { open, toggle, blockId } = useDisclosure(null, textId);
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0 }}>
      <Button className="h5-how-button" aria-expanded={open} aria-controls={blockId} onClick={toggle} startIcon={<Chevron open={open} />} sx={{ ml: -1 }}>{t('How it works')}</Button>
      <Reveal in={open} id={blockId} sx={{ typography: 'body2', color: 'text.secondary', overflowWrap: 'anywhere', ...dense({ typography: 'caption' }) }}>{children}</Reveal>
    </Box>
  );
}

// The actions of a form: destructive text buttons (`start`) at the left end, the others at the right end; both wrap.
export function FormActions({ start = null, children }) {
  return (
    <Box className="h5-setting-actions" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, ml: -1 }}>{start}</Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 1, ml: 'auto' }}>{children}</Box>
    </Box>
  );
}

// The name, the dim line, the control and what goes under them, as a grid. `side` is drawn beside the name (a scope label). `error` is one sentence in
// the error colour under the dim line; `extra` is a full-width block under the row (a warning, a sync note). `rowProps` go to the row's element.
// With `more` (a form; `moreId` names its block) the row is a form row instead: its line is one button with a `state` at its end, and `rowKey` names it
// among the rows of `FormRows`; `control`, `error` and `extra` are not drawn there.
export function SettingRow(props) {
  return props.more ? <FormRow {...props} /> : <PlainRow {...props} />;
}

function PlainRow({ component = 'div', className, title, titleId, titleClassName, desc = null, descId, side = null, control = null, error = '', errorId, extra = null, disabled = false, sx, ...rowProps }) {
  return (
    <Box
      component={component} className={['h5-row', className].filter(Boolean).join(' ')} {...rowProps}
      sx={[
        theme => ({
          ...rowSx(theme), position: 'relative', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', columnGap: `${theme.settings.gap}px`, alignItems: 'center', alignContent: 'center',
          // A phone: the name keeps a share of the line, and a long value wraps inside its own part rather than squeeze the name to nothing.
          [NARROW]: { gridTemplateColumns: `minmax(${theme.settings.nameShare}, 1fr) minmax(0, auto)` },
          ...(desc ? { minHeight: theme.settings.touch.twoLines } : {}),
        }),
        theme => denseRow(theme), desc ? theme => dense({ minHeight: theme.settings.pointer.twoLines }) : false,
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      <Box component="span" sx={{ gridColumn: 1, gridRow: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, minWidth: 0, minHeight: 24, ...dense({ minHeight: 20 }) }}>
        <Typography component="span" id={titleId} variant="body1" className={titleClassName} color={disabled ? 'text.disabled' : 'text.primary'} sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
        {side}
      </Box>
      {desc ? (
        <Typography
          component="span" id={descId} variant="body2" color="text.secondary" className="h5-setting-hint"
          sx={{ gridColumn: 1, gridRow: 2, display: 'block', overflowWrap: 'anywhere', ...dense({ typography: 'caption', lineHeight: '18px' }), [NARROW]: { gridColumn: '1 / -1', mt: 0.25 } }}
        >{desc}</Typography>
      ) : null}
      {control ? (
        // On a phone the control's 44px touch area lies over the row's padding.
        <Box component="span" className="h5-row-control" sx={{ gridColumn: 2, gridRow: desc ? '1 / span 2' : 1, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 1, minWidth: 0, [NARROW]: { gridRow: 1, my: '-10px' } }}>{control}</Box>
      ) : null}
      {error ? <Typography component="span" id={errorId} role="alert" variant="body2" color="error" className="h5-row-error" sx={{ gridColumn: '1 / -1', display: 'block', overflowWrap: 'anywhere', ...dense({ typography: 'caption' }) }}>{error}</Typography> : null}
      {extra ? <Box component="div" sx={{ gridColumn: '1 / -1', minWidth: 0, '& > p': { m: 0 } }}>{extra}</Box> : null}
    </Box>
  );
}

// A part's anchor around one row (`h5-sec-<sec>`, the name has the id `…-title`): a link to the part or a search hit scrolls to it.
export function RowAnchor({ sec, children }) {
  return <Box component="section" id={`h5-sec-${sec}`} aria-labelledby={`h5-sec-${sec}-title`} sx={{ scrollMarginTop: 24, minWidth: 0 }}>{children}</Box>;
}

// What a row has to say after itself (a load that failed, "Copied to linked devices"), outside the row so a tap on it changes nothing. Draws no room
// while everything in it is hidden.
export function RowNotes({ children }) {
  return <Box sx={theme => ({ paddingLeft: `${theme.settings.padLeft}px`, paddingRight: `${theme.settings.padRight}px`, paddingBottom: `${theme.settings.pointer.padY * 2}px`, '& > p': { m: 0 }, '&:not(:has(> :not([hidden])))': { display: 'none' } })}>{children}</Box>;
}

// The saving of one row: `run(save)` calls `save` (which may return a promise; false means nothing was saved, a throw means it failed). While a
// promise is on its way `busy` is true; after a save `saved` is true for a moment; a failure is a sentence in `error`. Focus stays in `ref`.
export function useRowSave() {
  const [state, setState] = useState({ busy: false, saved: false, error: '' });
  const timer = useRef(null);
  const ref = useRef(null);
  const held = useRef(false);
  const { settings } = useTheme();
  useEffect(() => () => clearTimeout(timer.current), []);
  // A disabled control loses the focus: it gets it back when the save is done.
  useEffect(() => {
    if (state.busy || !held.current) return;
    held.current = false;
    if (document.activeElement && document.activeElement !== document.body) return;
    const control = ref.current && ref.current.querySelector('input:not([aria-hidden="true"]), [role="combobox"], button');
    if (control) control.focus({ preventScroll: true });
  }, [state.busy]);
  const run = async save => {
    clearTimeout(timer.current);
    let result;
    try {
      result = save();
      if (result && typeof result.then === 'function') {
        held.current = Boolean(ref.current && ref.current.contains(document.activeElement));
        setState({ busy: true, saved: false, error: '' });
        result = await result;
      }
    } catch (error) { setState({ busy: false, saved: false, error: failure(error) }); return false; }
    if (result === false) { setState({ busy: false, saved: false, error: '' }); return false; }
    setState({ busy: false, saved: true, error: '' });
    timer.current = setTimeout(() => setState(current => ({ ...current, saved: false })), settings.savedMs);
    return true;
  };
  return { ...state, ref, run };
}

// "Saved", beside the control for a moment. Always there, so a screen reader hears it change (politely).
export function SavedMark({ id, shown }) {
  return <Typography component="span" id={id} role="status" variant="caption" color="success.main" className="h5-row-saved" sx={theme => ({
    whiteSpace: 'nowrap', '&:empty': { display: 'none' },
    // A phone: over the row's top padding, so nothing on the line moves when it comes and goes.
    [NARROW]: { position: 'absolute', top: 0, right: `${theme.settings.padRight}px`, lineHeight: '12px', fontSize: theme.settings.savedPhoneFont },
  })}>{shown ? t('Saved') : ''}</Typography>;
}

// An option that takes effect at once: the whole row is the switch's <label>. `save(on)` stores it (see useRowSave); without it, `onChange(on)`.
export function SwitchSettingRow({ inputId, inputClassName, className, title, titleId, desc = null, side = null, checked, disabled = false, save, inputLabel, extra = null, errorId, ...rest }) {
  const row = useRowSave();
  const [pending, setPending] = useState(null);
  const descId = desc ? `${inputId}-desc` : undefined;
  const off = disabled || row.busy;
  const change = event => {
    const on = event.target.checked;
    setPending(on);
    void row.run(() => save(on)).then(() => setPending(null));
  };
  return (
    <SettingRow
      component="label" ref={row.ref} className={['h5-switch-row', className].filter(Boolean).join(' ')} title={title} titleId={titleId} titleClassName="h5-switch-label" desc={desc} descId={descId} side={side}
      error={row.error} errorId={errorId || `${inputId}-error`} extra={extra} disabled={disabled} sx={{ cursor: off ? 'default' : 'pointer', ...PRESS }} {...rest}
      control={(
        <>
          <SavedMark id={`${inputId}-saved`} shown={row.saved} />
          <Switch
            checked={pending === null ? checked : pending} disabled={off} onChange={change}
            slotProps={{ input: { id: inputId, className: inputClassName, 'aria-label': inputLabel || (typeof title === 'string' ? title : undefined), 'aria-describedby': descId, style: INPUT_INSIDE } }}
          />
        </>
      )}
    />
  );
}

export const selectSx = theme => ({
  width: theme.settings.selectWidth, maxWidth: '100%', fontSize: theme.typography.body2.fontSize,
  height: theme.settings.touch.control, minHeight: theme.settings.touch.control,
  ...dense({ height: theme.settings.pointer.control, minHeight: theme.settings.pointer.control }),
  [TOUCH]: { height: theme.settings.touch.control, [NARROW]: { height: 'auto' } },
  // The value fills the control, so the whole height opens the list.
  '& .MuiSelect-select.MuiInputBase-input': {
    display: 'flex', alignItems: 'center', alignSelf: 'stretch', boxSizing: 'border-box', minHeight: '100%', minWidth: 0, paddingTop: 0, paddingBottom: 0, paddingLeft: '10px',
  },
  '& .MuiSelect-select.MuiSelect-outlined': { paddingRight: '26px' },
  // A phone: a plain value in the primary colour, no box, as wide as its text; a long one wraps.
  [NARROW]: {
    width: 'auto', height: 'auto', color: theme.palette.primary.main, '&.Mui-error': { color: theme.palette.error.main },
    '& .MuiOutlinedInput-notchedOutline, &.Mui-error .MuiOutlinedInput-notchedOutline': { borderColor: 'transparent' },
    '& .MuiSelect-select.MuiInputBase-input': {
      display: 'block', width: '100%', minHeight: theme.settings.touch.control, lineHeight: '20px', whiteSpace: 'normal', textAlign: 'right', textOverflow: 'clip',
      paddingTop: '12px', paddingBottom: '12px', paddingLeft: '4px', paddingRight: '26px',
    },
  },
});

// A row with a select that saves when a value is chosen. `options`: [[value, English text]] (the text is translated); `save(value)` as useRowSave.
// `extra(shown)` draws what goes under the row for the value shown; `errorValue` is the value drawn in the error colour (and its option).
export function ChoiceRow({ id, sec = null, title, desc = null, descId, side = null, value, options, save, disabled = false, disabledValues = undefined, errorValue, extra = null, errorId, savedId, after = null, keepWords = false, sx }) {
  const row = useRowSave();
  const [pending, setPending] = useState(null);
  const shown = pending === null ? value : pending;
  const titleId = sec ? `h5-sec-${sec}-title` : `${id}-title`;
  const describedBy = desc ? descId || `${id}-desc` : undefined;
  const choose = next => {
    if (next === shown) return;
    setPending(next);
    void row.run(() => save(next)).then(() => setPending(null));
  };
  return (
    <SettingRow
      ref={row.ref} title={title} titleId={titleId} desc={desc} descId={describedBy} side={side} error={row.error} errorId={errorId || `${id}-error`} sx={sx}
      extra={extra ? extra(shown) : null}
      control={(
        <>
          <SavedMark id={savedId || `${id}-saved`} shown={row.saved} />
          <Select
            size="small" displayEmpty value={shown} disabled={disabled || row.busy} onChange={event => choose(event.target.value)}
            error={errorValue !== undefined && shown === errorValue} labelId={titleId} SelectDisplayProps={{ id, 'aria-describedby': describedBy }}
            // `keepWords`: a long value wraps at its spaces only, also in Chinese.
            sx={[selectSx, keepWords ? { '& .MuiSelect-select': { wordBreak: 'keep-all' } } : false, errorValue !== undefined && shown === errorValue ? { color: 'error.main' } : false]}
          >
            {options.map(([option, text]) => (
              <MenuItem key={option || 'none'} value={option} data-value={option} disabled={disabledValues && disabledValues.includes(option)} sx={errorValue !== undefined && option === errorValue ? { color: 'error.main' } : undefined}>{t(text)}</MenuItem>
            ))}
          </Select>
          {after}
        </>
      )}
    />
  );
}

// A row whose control is one text button (and whatever `control` adds before it).
export function ButtonRow({ buttonId, buttonLabel, onClick, disabled = false, control = null, ...rest }) {
  return (
    <SettingRow
      {...rest}
      control={(
        <>
          {control}
          <Button id={buttonId} disabled={disabled} onClick={onClick} sx={{ whiteSpace: 'nowrap', ...dense({ minHeight: 28, paddingTop: 0, paddingBottom: 0 }) }}>{buttonLabel}</Button>
        </>
      )}
    />
  );
}

// A state with a small dot, in the success, warning or disabled colour.
export function RowState({ tone = 'default', className, children, ...rest }) {
  return (
    <Box component="span" className={className} {...rest} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, minWidth: 0, typography: 'caption', color: tone === 'default' ? 'text.secondary' : 'text.primary' }}>
      <Box component="span" aria-hidden="true" sx={theme => ({ flex: 'none', width: theme.settings.dot, height: theme.settings.dot, borderRadius: '50%', bgcolor: tone === 'default' ? 'text.disabled' : `${tone}.main` })} />
      {children}
    </Box>
  );
}

// One line of a list: the name (in the terminal's font), a dim text cut with an ellipsis (the whole text as its `title`), the state and an action
// button. On a phone the dim text is the second line. `children` is a block under the line that always shows (why something did not work). `more`:
// the row's quiet details ("A list row's details" in docs/design/settings-rows.md), closed at first, opened by the chevron button or by a press on
// the line; `moreId` is the id of the block.
export function ListRow({ title, detail, detailTitle, detailClassName, state = null, action = null, children = null, more = null, moreId, className, ...rest }) {
  const { open, toggle, blockId } = useDisclosure(null, moreId);
  // A press on the line itself; its controls and the blocks under it keep their own presses (their text can be selected).
  const press = event => { if (!event.target.closest('button, a, input, label, .h5-list-under')) toggle(); };
  return (
    <Box
      className={['h5-row', className].filter(Boolean).join(' ')} {...rest} onClick={more ? press : undefined}
      sx={[theme => ({
        ...rowSx(theme), display: 'grid', alignItems: 'center', alignContent: 'center', columnGap: 1, cursor: more ? 'pointer' : 'auto',
        // The row tints while its line is pressed, not for a press on a control or on the block under it.
        ...(more ? { ...PRESS, '&:active:has(button:active, a:active, input:active, .h5-list-under:active)': { backgroundImage: 'none' } } : null),
        gridTemplateColumns: 'auto minmax(0, 1fr) auto auto auto', gridTemplateAreas: '"name detail state action more"',
        // The name keeps room for a short word; a long state wraps.
        [NARROW]: { columnGap: 0.5, gridTemplateColumns: 'minmax(min(12ch, 40%), 1fr) minmax(0, auto) auto auto', gridTemplateAreas: '"name state action more" "detail detail action more"' },
      }), theme => denseRow(theme)]}
    >
      <Typography component="span" variant="body2" translate="no" className="h5-list-name" sx={{ gridArea: 'name', fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{title}</Typography>
      <Typography component="span" variant="caption" color="text.secondary" translate="no" title={detailTitle} className={detailClassName} sx={{ gridArea: 'detail', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{detail}</Typography>
      <Box component="span" sx={{ gridArea: 'state', display: 'flex', minWidth: 0 }}>{state}</Box>
      <Box component="span" sx={{ gridArea: 'action', display: 'flex', justifyContent: 'flex-end', minWidth: 0 }}>{action}</Box>
      {more ? (
        <IconButton
          className="h5-list-more" aria-expanded={open} aria-controls={blockId} aria-label={t('Details')} title={t('Details')} onClick={toggle}
          sx={theme => ({
            gridArea: 'more', padding: 0, width: theme.settings.touch.control, height: theme.settings.touch.control, marginRight: -1,
            ...dense({ width: theme.settings.pointer.control, height: theme.settings.pointer.control }),
          })}
        ><Chevron open={open} /></IconButton>
      ) : null}
      {children ? <Box className="h5-list-under" sx={{ gridColumn: '1 / -1', minWidth: 0 }}>{children}</Box> : null}
      {more ? (
        <Reveal in={open} id={blockId} className="h5-list-under h5-list-details" sx={{ gridColumn: '1 / -1', minWidth: 0, typography: 'caption', color: 'text.secondary', overflowWrap: 'anywhere', userSelect: 'text', cursor: 'auto', '& > p': { margin: 0 } }}>{more}</Reveal>
      ) : null}
    </Box>
  );
}

// ---- Lists of things ("Lists of things" in docs/design/settings-rows.md): a row is one thing (a passkey, a device, a token), not one setting. ----

// One thing: `icon` (optional), its `name` with `chips`, the dim line `desc` (beside the name, under it on a phone), `actions` (text buttons; on a phone
// they stay beside it, or with `stack`, take a line of their own) and `menu` (the "⋯" button, always at the right of the first line). `tone` 'warning': a thing that needs a look, with
// a faint tint. `note` is what the thing says after itself (an error, an answer), over the whole width under the line. `nameProps` / `descProps` go to those elements.
// `onPress`: the whole row is a button (a thing that opens its own page); it then takes no `actions` or `menu`.
export function ThingRow({ icon = null, name, nameProps = {}, chips = null, desc = null, descProps = {}, actions = null, stack = false, menu = null, tone = null, note = null, onPress = null, className, ...rest }) {
  // Without an icon there is no column for it, so the name starts where the other rows' titles do.
  const noteLine = note ? ` "${icon ? 'note note note note' : 'note note note'}"` : '';
  const areas = `${icon ? '"icon text actions menu"' : '"text actions menu"'}${noteLine}`;
  const Root = onPress ? ButtonBase : Box;
  return (
    <Root
      className={['h5-row', 'h5-thing-row', className].filter(Boolean).join(' ')} {...rest}
      {...(onPress ? { type: 'button', onClick: onPress } : {})}
      sx={[theme => ({
        ...rowSx(theme), display: 'grid', alignItems: 'center', alignContent: 'center', columnGap: 1,
        ...(onPress ? { width: '100%', textAlign: 'left', fontFamily: 'inherit', '&.Mui-focusVisible, &:hover': { backgroundColor: theme.palette.action.hover } } : {}),
        gridTemplateColumns: icon ? 'auto minmax(0, 1fr) auto auto' : 'minmax(0, 1fr) auto auto', gridTemplateAreas: areas,
        ...(stack ? { [NARROW]: { gridTemplateAreas: `${icon ? '"icon text text menu" "icon actions actions actions"' : '"text text menu" "actions actions actions"'}${noteLine}` } } : {}),
        ...(tone ? { backgroundColor: alpha(theme.palette[tone].main, theme.settingsLists.warnTint) } : {}),
      }), theme => denseRow(theme)]}
    >
      {icon ? <Box component="span" aria-hidden="true" sx={{ gridArea: 'icon', display: 'inline-flex', color: tone ? `${tone}.main` : 'text.secondary' }}>{icon}</Box> : null}
      <Box sx={{ gridArea: 'text', display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5, minWidth: 0 }}>
        <Box component="span" sx={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.5, minWidth: 0 }}>
          <Typography component="span" variant="body1" translate="no" {...nameProps} sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{name}</Typography>
          {chips}
        </Box>
        {desc ? (
          <Typography
            component="span" variant="body2" color="text.secondary" {...descProps}
            sx={{ minWidth: 0, overflowWrap: 'anywhere', ...dense({ typography: 'caption' }), [NARROW]: { flexBasis: '100%' } }}
          >{desc}</Typography>
        ) : null}
      </Box>
      {actions ? <Box sx={{ gridArea: 'actions', display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 0.5, minWidth: 0, ...(stack ? { [NARROW]: { justifyContent: 'flex-start', marginLeft: -1 } } : {}) }}>{actions}</Box> : null}
      {menu ? <Box component="span" sx={{ gridArea: 'menu', display: 'flex', justifyContent: 'flex-end', marginRight: -1 }}>{menu}</Box> : null}
      {note ? <Box className="h5-thing-note" sx={{ gridArea: 'note', minWidth: 0, overflowWrap: 'anywhere', '& > p': { m: 0 } }}>{note}</Box> : null}
    </Root>
  );
}

// A row that opens a page of its own: the whole row is a button, with the name (`side` beside it), one dim line under it, the state and a chevron at its end.
export function LinkRow({ title, side = null, desc = null, descProps = {}, state = null, className, ...rest }) {
  return (
    <ButtonBase
      component="button" type="button" className={['h5-row', 'h5-link-row', className].filter(Boolean).join(' ')} {...rest}
      sx={[theme => ({
        ...rowSx(theme), width: '100%', textAlign: 'left', fontFamily: 'inherit', display: 'grid', alignItems: 'center', alignContent: 'center', columnGap: `${theme.settings.gap}px`,
        gridTemplateColumns: 'minmax(0, 1fr) auto auto', '&:hover': { backgroundColor: theme.palette.action.hover }, '&.Mui-focusVisible': { backgroundColor: theme.palette.action.focus },
        ...(desc ? { minHeight: theme.settings.touch.twoLines } : {}),
      }), theme => denseRow(theme), desc ? theme => dense({ minHeight: theme.settings.pointer.twoLines }) : false]}
    >
      <Box component="span" sx={{ gridColumn: 1, gridRow: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, minWidth: 0 }}>
        <Typography component="span" variant="body1" sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
        {side}
      </Box>
      {desc ? <Typography component="span" variant="body2" color="text.secondary" {...descProps} sx={{ gridColumn: 1, gridRow: 2, display: 'block', overflowWrap: 'anywhere', ...dense({ typography: 'caption', lineHeight: '18px' }) }}>{desc}</Typography> : null}
      <Box component="span" className="h5-row-state" sx={{ gridColumn: 2, gridRow: desc ? '1 / span 2' : 1, display: 'flex', justifyContent: 'flex-end', minWidth: 0 }}>{state}</Box>
      <Box component="span" aria-hidden="true" sx={{ gridColumn: 3, gridRow: desc ? '1 / span 2' : 1, display: 'inline-flex', color: 'text.secondary' }}><Icon name="treeChevron" size={16} /></Box>
    </ButtonBase>
  );
}

// The last row of a list: a row that is a button, with a plus, its title in the primary colour and a dim line (`desc`).
export function AddRow({ id, title, desc = null, disabled = false, onClick }) {
  return (
    <ButtonBase
      id={id} className="h5-add-row h5-row" disabled={disabled} onClick={onClick}
      sx={[theme => ({
        ...rowSx(theme), display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: 1, width: '100%', textAlign: 'left', fontFamily: 'inherit',
        color: theme.palette.primary.main, '&.Mui-disabled': { color: theme.palette.action.disabled }, '&.Mui-focusVisible, &:hover': { backgroundColor: theme.palette.action.hover },
      }), theme => denseRow(theme)]}
    >
      <Box component="span" aria-hidden="true" sx={{ display: 'inline-flex', flex: 'none' }}><Icon name="add" size={16} /></Box>
      <Box component="span" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1.5, minWidth: 0, [NARROW]: { flexDirection: 'column', alignItems: 'flex-start' } }}>
        <Typography component="span" variant="body1" sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
        {desc ? <Typography component="span" variant="body2" color="text.secondary" className="h5-setting-hint" sx={{ overflowWrap: 'anywhere', ...dense({ typography: 'caption' }) }}>{desc}</Typography> : null}
      </Box>
    </ButtonBase>
  );
}

// A row that only says something (the note of a part that is set on another device's own page).
// `tight`: the row holds one control of the full row height, so it takes no space of its own above and below.
export function NoteRow({ tight = false, children }) {
  return <Box className="h5-row h5-note-row" sx={[theme => ({ ...rowSx(theme), display: 'flex', flexDirection: 'column', justifyContent: 'center' }), theme => denseRow(theme), tight ? { paddingTop: 0, paddingBottom: 0 } : {}]}>{children}</Box>;
}

// A small heading inside a surface (an `h4`: the index of a page lists only `h3`).
export function SubHead({ id, children }) {
  return (
    <Box className="h5-row h5-subhead" sx={theme => ({ borderTop: `1px solid ${theme.palette.divider}`, padding: `${theme.settings.touch.padY}px ${theme.settings.padRight}px 0 ${theme.settings.padLeft}px` })}>
      <Typography id={id} component="h4" variant="caption" color="text.secondary" className="h5-setting-subheading" sx={{ m: 0, display: 'block' }}>{children}</Typography>
    </Box>
  );
}

// One line of a log: the `time`, `what` happened and `who` (dim; under them on a phone).
export function LogRow({ time, what, whatProps = {}, who, whoProps = {}, className, ...rest }) {
  return (
    <Box
      className={['h5-row', 'h5-log-row', className].filter(Boolean).join(' ')} {...rest}
      sx={[theme => ({
        ...rowSx(theme), minHeight: 0, display: 'grid', alignItems: 'baseline', alignContent: 'center', columnGap: 1,
        gridTemplateColumns: `${theme.settingsLists.eventTime}px ${theme.settingsLists.eventWhat}px minmax(0, 1fr)`, gridTemplateAreas: '"time what who"',
        [NARROW]: { gridTemplateColumns: 'auto minmax(0, 1fr)', gridTemplateAreas: '"time what" "who who"', paddingTop: `${theme.settingsLists.eventPad}px`, paddingBottom: `${theme.settingsLists.eventPad}px` },
      }), theme => dense({ paddingTop: `${theme.settings.pointer.padY}px`, paddingBottom: `${theme.settings.pointer.padY}px` })]}
    >
      <Typography component="span" variant="caption" color="text.secondary" sx={{ gridArea: 'time', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{time}</Typography>
      <Typography component="span" variant="body2" {...whatProps} sx={{ gridArea: 'what', minWidth: 0, overflowWrap: 'anywhere' }}>{what}</Typography>
      <Typography component="span" variant="caption" color="text.secondary" {...whoProps} sx={{ gridArea: 'who', minWidth: 0, overflowWrap: 'anywhere' }}>{who}</Typography>
    </Box>
  );
}
