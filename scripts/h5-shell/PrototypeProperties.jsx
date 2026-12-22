import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import Switch from '@mui/material/Switch';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import { named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import TextField from './TextField.jsx';
import {
  ELEVATIONS, MIXED, alignStyles, camel, distributeStyles, elevationOf, formatColor, gridCell, gridStyles, hexOf, normalizeValue, parseColor, parseNumber, percentOf,
  shared, sidesDiffer, sizeMode, sizeStyles, stepValue, withOpacity,
} from './prototype-properties.mjs';

// The properties panel of a computer ("The properties panel" in docs/design/prototype-editing.md): EditPanel (PrototypeEdit.jsx) draws it under the element's
// name and actions. Every change goes into the element's inline style through useProtoEdit, one undo step per action (typing: one per visit of a field); with
// several elements selected a field shows what they share and writes to all.

const SCRUB_SLOP = 2; // px before a press on a field's mark is a drag

// What the sections read and write. `values(property)`: what each selected element says, inline first, else computed.
function useProps(edit) {
  const several = edit.eids.length > 1;
  const items = several ? edit.now().items : [edit.about];
  const report = edit.report;
  const of = item => report.all.get(item.eid) || { computed: item.eid === edit.eid ? report.computed : {}, container: false, flow: '', rect: null, left: 0, top: 0 };
  // A shorthand that a side or corner of its own overrides no longer says what is shown: the computed value does.
  const inlineOf = item => {
    const style = { ...item.style, ...(edit.dragged && (several ? edit.dragged[item.eid] : edit.dragged)) };
    for (const [shorthand, longhand] of [['padding', /^padding-/], ['border-radius', /^border-.+-radius$/]]) if (Object.keys(style).some(name => longhand.test(name))) delete style[shorthand];
    return style;
  };
  const inline = property => shared(items.map(item => inlineOf(item)[property] || ''));
  const effective = property => shared(items.map(item => inlineOf(item)[property] || of(item).computed[camel(property)] || ''));
  const styles = patch => (several ? Object.fromEntries(items.map(item => [item.eid, typeof patch === 'function' ? patch(item) : patch])) : typeof patch === 'function' ? patch(items[0]) : patch);
  // `visit`: the steps of one visit of a field join.
  const write = (patch, visit = '') => {
    const join = visit ? { group: visit, within: Number.MAX_SAFE_INTEGER } : undefined;
    if (several) edit.operateMany({ op: 'styles', styles: styles(patch), ...join });
    else edit.restyle(styles(patch), join);
  };
  const preview = patch => { if (several) edit.previewMany(patch ? styles(patch) : null); else edit.preview(patch ? styles(patch) : {}); };
  return { several, items, of, inlineOf, inline, effective, write, preview };
}

let visits = 0;
// A field of a number with its unit, or of any text (`free`). Arrow keys step it (Shift: 8), a drag on its label or mark scrubs it.
// `patch(value)`: the styles a value writes; `value`: what the field holds ('' when none or mixed); `shown`: the placeholder.
function Field({ props, id, label, mark, value, shown, mixed, patch, unit = 'px', min = 0, scale = 1, free = false, select = null, sx }) {
  const [text, setText] = useState(value);
  const visit = useRef('');
  const scrub = useRef(null);
  const focused = useRef(false);
  useEffect(() => { setText(previous => (focused.current && normalizeValue(previous, unit) === value ? previous : value)); }, [value, unit]);
  const hint = mixed ? t('Mixed') : shown;
  const commit = next => { setText(next); props.write(patch(free ? next : normalizeValue(next, unit)), visit.current); };
  const stepped = (from, delta) => stepValue(from, delta * scale, { fallback: shown, min, unit });
  const keys = event => {
    if (free || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    commit(stepped(text, (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 8 : 1)));
  };
  const stop = () => { scrub.current = null; window.removeEventListener('keydown', escape, true); };
  function escape(event) {
    if (event.key !== 'Escape' || !scrub.current) return;
    event.preventDefault();
    event.stopPropagation();
    props.preview(null);
    setText(scrub.current.text);
    stop();
  }
  const down = event => {
    if (free || event.button !== 0 || !event.target.closest('label, .h5-proto-scrub')) return;
    event.preventDefault();
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* the pointer is gone */ }
    scrub.current = { id: event.pointerId, x: event.clientX, text, next: null };
    window.addEventListener('keydown', escape, true);
  };
  const move = event => {
    const drag = scrub.current;
    if (!drag || event.pointerId !== drag.id) return;
    const dx = Math.round(event.clientX - drag.x);
    if (drag.next === null && Math.abs(dx) < SCRUB_SLOP) return;
    drag.next = stepped(drag.text, dx * (event.shiftKey ? 8 : 1));
    setText(drag.next);
    props.preview(patch(drag.next));
  };
  const up = event => {
    const drag = scrub.current;
    if (!drag || event.pointerId !== drag.id) return;
    stop();
    if (drag.next === null) return;
    if (event.type === 'pointerup') props.write(patch(drag.next)); else props.preview(null);
  };
  return (
    <Box onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} sx={{ display: 'flex', minWidth: 0, ...(free ? {} : { '& label': { cursor: 'ew-resize', pointerEvents: 'auto' } }), ...sx }}>
      <TextField id={id} size="small" fullWidth label={label} value={text} placeholder={hint} onChange={event => commit(event.target.value)} onKeyDown={keys}
        onFocus={() => { focused.current = true; visits += 1; visit.current = `field-${visits}`; }} onBlur={() => { focused.current = false; visit.current = ''; setText(value); }}
        slotProps={{
          inputLabel: { shrink: true }, htmlInput: { maxLength: 200, autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false },
          input: {
            ...(mark ? { startAdornment: <InputAdornment position="start" className="h5-proto-scrub" aria-hidden="true" sx={{ mr: 0.5, cursor: 'ew-resize', userSelect: 'none', '& span': { typography: 'caption' } }}><span>{mark}</span></InputAdornment> } : {}),
            ...(select ? { endAdornment: select } : {}),
          },
        }} />
    </Box>
  );
}

// A field of one style property.
function Prop({ props, property, label, id = `h5-proto-style-${property}`, ...more }) {
  const inline = props.inline(property);
  const effective = props.effective(property);
  return <Field props={props} id={id} label={label} value={inline === MIXED || effective === MIXED ? '' : inline} shown={effective === MIXED ? '' : effective} mixed={effective === MIXED}
    patch={value => ({ [property]: value })} {...more} />;
}

function Choice({ id, label, value, mixed, onChange, options }) {
  return (
    <TextField id={id} select size="small" fullWidth label={label} value={mixed ? 'mixed' : value} onChange={event => onChange(event.target.value)} slotProps={{ inputLabel: { shrink: true } }}>
      {mixed ? <option value="mixed">{t('Mixed')}</option> : null}
      {options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </TextField>
  );
}

function Section({ id, title, children, action }) {
  return (
    <Box component="section" id={`h5-proto-section-${id}`} aria-label={title} sx={{ display: 'flex', flexDirection: 'column', gap: 1, pb: 1.5 }}>
      <Divider sx={{ mx: -2 }} />
      <Box sx={{ display: 'flex', alignItems: 'center', minHeight: 32 }}>
        <Typography variant="overline" component="h3" color="text.secondary" sx={{ flex: 1 }}>{title}</Typography>
        {action}
      </Box>
      {children}
    </Box>
  );
}
const Row = ({ children }) => <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 1 }}>{children}</Box>;
const More = ({ id, label, open, onClick }) => <IconButton id={id} size="small" aria-expanded={open} color={open ? 'primary' : 'default'} onClick={onClick} {...named(label)}><Icon name="taskMore" size={18} /></IconButton>;

const toggle = { textTransform: 'none', py: 0.5 };
function Toggles({ id, label, value, options, onChange }) {
  return (
    <ToggleButtonGroup id={id} exclusive fullWidth size="small" value={value === MIXED ? null : value} aria-label={label} onChange={(event, next) => onChange(next || '')}>
      {options.map(([key, name]) => <ToggleButton key={key} value={key} sx={toggle}>{name}</ToggleButton>)}
    </ToggleButtonGroup>
  );
}

// A colour: the swatch, the text (hex, rgb() or a name) and how opaque it is. `clear`: what takes it away.
function Color({ props, property, label, clear = null }) {
  const effective = props.effective(property);
  const color = effective === MIXED ? null : parseColor(effective);
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
      <Box component="input" type="color" id={`h5-proto-style-${property}-swatch`} {...named(label)} value={hexOf(color)} onChange={event => props.write({ [property]: formatColor({ ...parseColor(event.target.value), a: color && color.a > 0 ? color.a : 1 }) }, `swatch-${property}-${props.items.map(item => item.eid).join()}`)}
        sx={{ flex: '0 0 auto', width: 40, height: 40, p: 0.25, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'transparent', cursor: 'pointer' }} />
      <Prop props={props} property={property} label={label} free sx={{ flex: 1 }} />
      <Field props={props} id={`h5-proto-style-${property}-opacity`} label="%" unit="" value={color ? String(percentOf(color)) : ''} shown="" mixed={effective === MIXED} sx={{ width: 80, flex: '0 0 auto' }}
        patch={value => (parseNumber(value) ? { [property]: withOpacity(effective === MIXED ? '' : effective, parseNumber(value).n) } : {})} />
      {clear ? <IconButton id={`h5-proto-style-${property}-clear`} size="small" onClick={clear} {...named(t('Remove'))}><Icon name="close" size={18} /></IconButton> : null}
    </Box>
  );
}

const SIDES = [['top', 'T'], ['right', 'R'], ['bottom', 'B'], ['left', 'L']];
const CORNERS = [['top-left', 'TL'], ['top-right', 'TR'], ['bottom-left', 'BL'], ['bottom-right', 'BR']];

// Width or height: its way (Auto, Fill, Fixed) and its number.
function Size({ props, axis, label, mark }) {
  const mode = shared(props.items.map(item => sizeMode(props.inlineOf(item), axis, props.of(item).flow)));
  const patch = next => item => sizeStyles(next, axis, props.of(item).flow, { style: props.inlineOf(item), computed: props.of(item).computed[axis] });
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
      <Prop props={props} property={axis} label={label} mark={mark} />
      <Choice id={`h5-proto-mode-${axis}`} label={t('Sizing')} value={mode} mixed={mode === MIXED} onChange={next => { if (next !== 'mixed') props.write(patch(next)); }}
        options={[['auto', t('Auto')], ['fill', t('Fill')], ['fixed', t('Fixed')]]} />
    </Box>
  );
}

const ALIGN_SELF = () => [['', t('Auto')], ['flex-start', t('Start')], ['center', t('Center')], ['flex-end', t('End')], ['stretch', t('Stretch')]];

function Layout({ props }) {
  const [limits, setLimits] = useState(false);
  const placed = props.items.every(item => ['absolute', 'fixed'].includes(props.inlineOf(item).position || props.of(item).computed.position));
  const inFlex = props.items.every(item => props.of(item).flow);
  const self = props.inline('align-self');
  return (
    <Section id="layout" title={t('Layout')} action={<More id="h5-proto-more-size" label={t('Minimum and maximum width')} open={limits} onClick={() => setLimits(!limits)} />}>
      {placed ? <Row><Prop props={props} property="left" label="X" min={-10000} /><Prop props={props} property="top" label="Y" min={-10000} /></Row> : null}
      <Row><Size props={props} axis="width" label={t('Width')} mark="W" /><Size props={props} axis="height" label={t('Height')} mark="H" /></Row>
      {limits ? <Row><Prop props={props} property="min-width" label={t('Min width')} /><Prop props={props} property="max-width" label={t('Max width')} /></Row> : null}
      <Row>
        <Prop props={props} property="margin" label={t('Margin')} min={-10000} />
        {inFlex ? <Choice id="h5-proto-style-align-self" label={t('Align self')} value={self} mixed={self === MIXED} onChange={value => { if (value !== 'mixed') props.write({ 'align-self': value }); }} options={ALIGN_SELF()} /> : <span />}
      </Row>
    </Section>
  );
}

const CELLS = [0, 1, 2].flatMap(y => [0, 1, 2].map(x => ({ x, y })));
const CELL_NAMES = () => [[t('Top left'), t('Top'), t('Top right')], [t('Left'), t('Center'), t('Right')], [t('Bottom left'), t('Bottom'), t('Bottom right')]];
const FLEX_PROPERTIES = ['flex-direction', 'flex-wrap', 'gap', 'justify-content', 'align-items'];

// Padding: one field, or the four sides.
function Padding({ props }) {
  const [sides, setSides] = useState(false);
  return (
    <>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Prop props={props} property="padding" label={t('Padding')} sx={{ flex: 1 }} />
        <More id="h5-proto-more-padding" label={t('Each side')} open={sides} onClick={() => setSides(!sides)} />
      </Box>
      {sides ? <Row>{SIDES.map(([side, mark]) => <Prop key={side} props={props} property={`padding-${side}`} label={mark} />)}</Row> : null}
    </>
  );
}

function AutoLayout({ props }) {
  const effective = property => props.effective(property);
  const display = effective('display');
  const on = display !== MIXED && display.includes('flex');
  const direction = effective('flex-direction') === MIXED ? 'row' : effective('flex-direction') || 'row';
  const column = direction.startsWith('column');
  const justify = effective('justify-content');
  const align = effective('align-items');
  const cell = gridCell(direction, justify === MIXED ? '' : justify, align === MIXED ? '' : align);
  const wrap = effective('flex-wrap');
  const names = CELL_NAMES();
  const switched = next => props.write(item => (next ? { display: 'flex' } : {
    display: props.inlineOf(item).display ? '' : 'block', ...Object.fromEntries(FLEX_PROPERTIES.map(name => [name, ''])),
  }));
  return (
    <Section id="auto" title={t('Auto layout')} action={<Switch id="h5-proto-auto" size="small" checked={on} onChange={event => switched(event.target.checked)} slotProps={{ input: { 'aria-label': t('Auto layout') } }} />}>
      {on ? (
        <>
          <Toggles id="h5-proto-direction" label={t('Direction')} value={column ? 'column' : 'row'} options={[['row', t('Row')], ['column', t('Column')]]} onChange={value => { if (value) props.write({ 'flex-direction': value }); }} />
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
            <Box id="h5-proto-grid" role="group" aria-label={t('Alignment')} sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, 24px)', gap: 0.5, p: 0.5, border: 1, borderColor: 'divider', borderRadius: 1, flex: '0 0 auto' }}>
              {CELLS.map(({ x, y }) => {
                const chosen = justify !== MIXED && align !== MIXED && (cell.between ? (column ? cell.x === x : cell.y === y) : cell.x === x && cell.y === y);
                return (
                  <ButtonBase key={`${x}${y}`} data-cell={`${x}${y}`} aria-pressed={chosen} {...named(names[y][x])} onClick={() => props.write(gridStyles(direction, { x, y }, cell.between))} sx={{ width: 24, height: 24, borderRadius: 0.5, '&:hover': { bgcolor: 'action.hover' } }}>
                    <Box sx={{ width: chosen ? 12 : 4, height: chosen ? 12 : 4, borderRadius: chosen ? 0.5 : '50%', bgcolor: chosen ? 'primary.main' : 'text.disabled' }} />
                  </ButtonBase>
                );
              })}
            </Box>
            <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
              <Prop props={props} property="gap" label={t('Gap')} />
              <Box component="label" sx={{ display: 'flex', alignItems: 'center', typography: 'caption' }}>
                <Switch id="h5-proto-wrap" size="small" checked={wrap === 'wrap'} onChange={event => props.write({ 'flex-wrap': event.target.checked ? 'wrap' : '' })} />{t('Wrap')}
              </Box>
              <Box component="label" sx={{ display: 'flex', alignItems: 'center', typography: 'caption' }}>
                <Switch id="h5-proto-between" size="small" checked={cell.between} onChange={event => props.write(gridStyles(direction, { x: cell.x, y: cell.y }, event.target.checked))} />{t('Space between')}
              </Box>
            </Box>
          </Box>
        </>
      ) : null}
      <Padding props={props} />
    </Section>
  );
}

// Clearing what the element says itself removes it; what a style sheet gives is overridden.
const clearing = (props, property, none) => () => props.write(item => ({ [property]: props.inlineOf(item)[property] ? '' : none }));

function Stroke({ props }) {
  const part = (name, pattern) => { const value = props.effective(name); return value === MIXED || sidesDiffer(value, pattern) ? MIXED : value; };
  const width = part('border-width', /[\d.]+[a-z%]*/g);
  const style = part('border-style', /[a-z]+/g);
  const color = part('border-color', /rgba?\([^)]*\)|#[0-9a-f]+|\b[a-z]+\b(?!\()/gi);
  const none = style === 'none' || style === '';
  const border = patch => item => {
    const computed = props.of(item).computed;
    const first = (text, pattern) => (String(text || '').match(pattern) || [''])[0];
    // What the element says itself is newer than what the screen last computed.
    const own = String(props.inlineOf(item).border || '').replace(/\s*!important$/i, '');
    const width_ = first(own, /[\d.]+[a-z]+/i) || first(computed.borderWidth, /[\d.]+px/);
    const style_ = first(own, /\b(solid|dashed|dotted|double)\b/i) || first(computed.borderStyle, /[a-z]+/);
    const color_ = first(own, /#[0-9a-f]+|rgba?\([^)]*\)/i) || first(computed.borderColor, /rgba?\([^)]*\)/);
    const had = !['', 'none'].includes(style_);
    const next = { width: had ? width_ : '1px', style: had ? style_ : 'solid', color: had ? color_ : '#000000', ...patch };
    return { border: `${next.width || '1px'} ${next.style} ${next.color || '#000000'}` };
  };
  return (
    <Section id="stroke" title={t('Stroke')} action={none ? null : <IconButton id="h5-proto-stroke-clear" size="small" onClick={clearing(props, 'border', 'none')} {...named(t('Remove'))}><Icon name="close" size={18} /></IconButton>}>
      <Row>
        <Field props={props} id="h5-proto-style-border-width" label={t('Border width')} value="" shown={width === MIXED ? '' : none ? '0px' : width} mixed={width === MIXED}
          patch={value => (parseNumber(value) ? border({ width: value }) : {})} />
        <Choice id="h5-proto-style-border-style" label={t('Border style')} value={none ? 'none' : style} mixed={style === MIXED} onChange={value => { if (value === 'none') clearing(props, 'border', 'none')(); else if (value !== 'mixed') props.write(border({ style: value })); }}
          options={[['none', t('None')], ['solid', t('Solid')], ['dashed', t('Dashed')], ['dotted', t('Dotted')]]} />
      </Row>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Box component="input" type="color" id="h5-proto-style-border-color-swatch" {...named(t('Border color'))} value={hexOf(color === MIXED ? null : parseColor(color))} onChange={event => props.write(border({ color: event.target.value }), `swatch-border-${props.items.map(item => item.eid).join()}`)}
          sx={{ flex: '0 0 auto', width: 40, height: 40, p: 0.25, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'transparent', cursor: 'pointer' }} />
        <Field props={props} id="h5-proto-style-border-color" label={t('Border color')} free value="" shown={color === MIXED || none ? '' : color} mixed={color === MIXED} sx={{ flex: 1 }}
          patch={value => (parseColor(value) || /^[a-z]{3,20}$/i.test(value) ? border({ color: value }) : {})} />
      </Box>
    </Section>
  );
}

function Radius({ props }) {
  const [corners, setCorners] = useState(false);
  return (
    <Section id="radius" title={t('Corner radius')} action={<More id="h5-proto-more-radius" label={t('Each corner')} open={corners} onClick={() => setCorners(!corners)} />}>
      <Prop props={props} property="border-radius" label={t('Corner radius')} />
      {corners ? <Row>{CORNERS.map(([corner, mark]) => <Prop key={corner} props={props} property={`border-${corner}-radius`} label={mark} />)}</Row> : null}
    </Section>
  );
}

function Effects({ props, container }) {
  const shadows = useTheme().shadows;
  const shadow = props.effective('box-shadow');
  const level = shadow === MIXED ? MIXED : elevationOf(props.inline('box-shadow') || shadow, shadows);
  const [custom, setCustom] = useState(false);
  const choice = custom ? 'custom' : level;
  const opacity = props.effective('opacity');
  const pick = value => {
    setCustom(value === 'custom');
    if (value === 'none') clearing(props, 'box-shadow', 'none')();
    else if (value !== 'custom' && value !== 'mixed') props.write({ 'box-shadow': shadows[Number(value)] });
  };
  return (
    <Section id="effects" title={t('Effects')}>
      <Row>
        <Choice id="h5-proto-shadow" label={t('Shadow')} value={choice} mixed={choice === MIXED} onChange={pick} options={[['none', t('None')], ...ELEVATIONS.map(n => [String(n), `${t('Elevation')} ${n}`]), ['custom', t('Custom')]]} />
        <Field props={props} id="h5-proto-style-opacity" label={t('Opacity %')} unit="" value={props.inline('opacity') === MIXED || !props.inline('opacity') ? '' : String(Math.round(props.inline('opacity') * 100))}
          shown={opacity === MIXED || opacity === '' ? '100' : String(Math.round(opacity * 100))} mixed={opacity === MIXED} patch={value => ({ opacity: parseNumber(value) ? String(Math.min(100, Math.max(0, parseNumber(value).n)) / 100) : '' })} />
      </Row>
      {choice === 'custom' ? <Prop props={props} property="box-shadow" label={t('Custom')} free /> : null}
      {container ? (
        <Box component="label" sx={{ display: 'flex', alignItems: 'center', typography: 'body2' }}>
          <Switch id="h5-proto-clip" size="small" checked={props.effective('overflow') === 'hidden'} onChange={event => { if (event.target.checked) props.write({ overflow: 'hidden' }); else clearing(props, 'overflow', 'visible')(); }} />{t('Clip content')}
        </Box>
      ) : null}
    </Section>
  );
}

const WEIGHTS = ['300', '400', '500', '600', '700', '800'];
const FAMILIES = () => [['system-ui, sans-serif', t('System font')], ['serif', t('Serif')], ['monospace', t('Monospace')]];

function Text({ props, content }) {
  const family = props.effective('font-family');
  const families = [...FAMILIES(), ...(family !== MIXED && /roboto/i.test(family) ? [['Roboto, sans-serif', 'Roboto']] : [])];
  const own = props.inline('font-family');
  if (own && own !== MIXED && !families.some(([key]) => key === own)) families.push([own, own.slice(0, 40)]);
  const weight = props.effective('font-weight');
  const align = props.inline('text-align');
  const decoration = props.inline('text-decoration');
  return (
    <Section id="text" title={t('Text')}>
      {content}
      <Choice id="h5-proto-style-font-family" label={t('Font')} value={own} mixed={own === MIXED} onChange={value => { if (value !== 'mixed') props.write({ 'font-family': value }); }} options={[['', t('Default')], ...families]} />
      <Row>
        <Prop props={props} property="font-size" label={t('Font size')} min={1} />
        <Choice id="h5-proto-style-font-weight" label={t('Font weight')} value={props.inline('font-weight')} mixed={weight === MIXED} onChange={value => { if (value !== 'mixed') props.write({ 'font-weight': value }); }}
          options={[['', t('Default')], ...[...new Set([...WEIGHTS, props.inline('font-weight')].filter(value => value && value !== MIXED))].map(value => [value, value])]} />
      </Row>
      <Row>
        <Prop props={props} property="line-height" label={t('Line height')} unit="" />
        <Prop props={props} property="letter-spacing" label={t('Letter spacing')} min={-100} />
      </Row>
      <Color props={props} property="color" label={t('Text color')} />
      <Toggles id="h5-proto-align" label={t('Alignment')} value={align} options={[['left', t('Left')], ['center', t('Center')], ['right', t('Right')], ['justify', t('Justify')]]} onChange={value => props.write({ 'text-align': value })} />
      <Toggles id="h5-proto-decoration" label={t('Decoration')} value={decoration} options={[['none', t('None')], ['underline', t('Underline')], ['line-through', t('Line through')]]} onChange={value => props.write({ 'text-decoration': value })} />
    </Section>
  );
}

// Several: line them up, or space them evenly. Only freely placed ones move by it.
function Arrange({ props }) {
  const places = props.items.map(item => ({ eid: item.eid, ...props.of(item), position: props.inlineOf(item).position || props.of(item).computed.position }));
  const free = places.every(item => item.rect && (item.position === 'absolute' || item.position === 'fixed'));
  const run = patch => { if (Object.keys(patch).length) props.write(item => patch[item.eid] || {}); };
  const button = (id, name, action, more) => <Button key={id} id={`h5-proto-arrange-${id}`} size="small" variant="outlined" color="inherit" disabled={!free} onClick={() => run(action(places))} sx={{ minWidth: 0, px: 0.5 }} {...more}>{name}</Button>;
  return (
    <Section id="arrange" title={t('Align')}>
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 1 }}>
        {[['left', t('Left')], ['center', t('Center')], ['right', t('Right')], ['top', t('Top')], ['middle', t('Middle')], ['bottom', t('Bottom')]].map(([id, name]) => button(id, name, list => alignStyles(list, id)))}
      </Box>
      <Typography variant="caption" color="text.secondary">{t('Distribute')}</Typography>
      <Row>{button('horizontal', t('Horizontal'), list => distributeStyles(list, 'horizontal'))}{button('vertical', t('Vertical'), list => distributeStyles(list, 'vertical'))}</Row>
      {free ? null : <Typography id="h5-proto-arrange-help" variant="caption" color="text.secondary">{t("Elements in the flow are aligned by their parent's auto layout")}</Typography>}
    </Section>
  );
}

export default function PrototypeProperties({ edit, content }) {
  const props = useProps(edit);
  const container = props.items.every(item => props.of(item).container);
  const texted = !props.several && edit.about.text !== null;
  const text = texted || container || props.several;
  return (
    <Box className="h5-proto-properties" sx={{ display: 'flex', flexDirection: 'column' }}>
      {props.several ? <Arrange props={props} /> : null}
      <Layout props={props} />
      {container ? <AutoLayout props={props} /> : null}
      <Section id="fill" title={t('Fill')}><Color props={props} property="background-color" label={t('Background')} clear={clearing(props, 'background-color', 'transparent')} /></Section>
      <Stroke props={props} />
      <Radius props={props} />
      <Effects props={props} container={container} />
      {text ? <Text props={props} content={texted ? content : null} /> : null}
      {container ? null : <Section id="spacing" title={t('Spacing')}><Padding props={props} /></Section>}
    </Box>
  );
}
