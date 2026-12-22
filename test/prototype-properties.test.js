'use strict';
// The properties panel's pure parts (scripts/h5-shell/prototype-properties.mjs) and the style writing under it (lib/prototype-edit.js). "The properties
// panel" in docs/design/prototype-editing.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const edit = require('../lib/prototype-edit.js');
const { BRIDGE } = require('../lib/prototype-doc.js');

const load = () => import('../scripts/h5-shell/prototype-properties.mjs');

test('numbers keep their unit, a bare one is px, and steps', async () => {
  const p = await load();
  assert.deepEqual(p.parseNumber(' -1.5em '), { n: -1.5, unit: 'em' });
  assert.equal(p.parseNumber('4px 8px'), null);
  assert.deepEqual(['12', '50%', '2rem', 'auto', '0', ''].map(value => p.normalizeValue(value)), ['12px', '50%', '2rem', 'auto', '0', '']);
  assert.equal(p.normalizeValue('1.5', ''), '1.5');
  assert.equal(p.stepValue('12px', 8), '20px');
  assert.equal(p.stepValue('50%', -1), '49%');
  assert.equal(p.stepValue('', 1, { fallback: '16px' }), '17px', 'an unset field starts from what is shown');
  assert.equal(p.stepValue('auto', 1), '1px');
  assert.equal(p.stepValue('1px', -5, { min: 0 }), '0px');
  assert.equal(p.stepValue('1.2', 0.1, { unit: '' }), '1.3');
});

test('colours are read in every usual form and written as hex or rgba', async () => {
  const p = await load();
  assert.deepEqual(p.parseColor('#FFF'), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(p.parseColor('#10203080'), { r: 16, g: 32, b: 48, a: 0.5 });
  assert.deepEqual(p.parseColor('rgb(1, 2, 3)'), { r: 1, g: 2, b: 3, a: 1 });
  assert.deepEqual(p.parseColor('rgb(1 2 3 / 25%)'), { r: 1, g: 2, b: 3, a: 0.25 });
  assert.deepEqual(p.parseColor('rgba(0, 0, 0, 0)'), p.parseColor('transparent'));
  assert.equal(p.parseColor('tomato'), null);
  assert.equal(p.formatColor(p.parseColor('rgb(255, 0, 128)')), '#ff0080');
  assert.equal(p.withOpacity('#ff0080', 40), 'rgba(255, 0, 128, 0.4)');
  assert.equal(p.withOpacity('rgba(255, 0, 128, 0.4)', 100), '#ff0080');
  assert.equal(p.percentOf(p.parseColor('rgba(0,0,0,0.33)')), 33);
});

test('Auto, Fill and Fixed, in a flex parent and outside one', async () => {
  const { sizeMode, sizeStyles } = await load();
  assert.equal(sizeMode({}, 'width'), 'auto');
  assert.equal(sizeMode({ width: '100%' }, 'width'), 'fill');
  assert.equal(sizeMode({ flex: '1 1 0' }, 'width', 'row'), 'fill');
  assert.equal(sizeMode({ flex: '1 1 0px' }, 'height', 'column'), 'fill');
  assert.equal(sizeMode({ flex: '1 1 0' }, 'height', 'row'), 'auto', 'flex fills the main axis only');
  assert.equal(sizeMode({ height: '40px' }, 'height', 'row'), 'fixed');
  assert.deepEqual(sizeStyles('fill', 'width'), { width: '100%' });
  assert.deepEqual(sizeStyles('fill', 'width', 'row'), { width: '', flex: '1 1 0' });
  assert.deepEqual(sizeStyles('fill', 'width', 'column'), { width: '100%' });
  assert.deepEqual(sizeStyles('fixed', 'width', 'row', { style: { flex: '1 1 0' }, computed: '120.4px' }), { width: '120px', flex: '' });
  assert.deepEqual(sizeStyles('auto', 'height', 'row', { style: { flex: '1 1 0' } }), { height: '' }, 'the flex of the other axis stays');
});

test('the alignment grid follows the direction', async () => {
  const { gridStyles, gridCell } = await load();
  assert.deepEqual(gridStyles('row', { x: 2, y: 1 }), { 'justify-content': 'flex-end', 'align-items': 'center' });
  assert.deepEqual(gridStyles('column', { x: 2, y: 1 }), { 'justify-content': 'center', 'align-items': 'flex-end' });
  assert.deepEqual(gridStyles('row-reverse', { x: 0, y: 2 }, true), { 'justify-content': 'space-between', 'align-items': 'flex-end' });
  assert.deepEqual(gridCell('row', 'flex-end', 'center'), { x: 2, y: 1, between: false });
  assert.deepEqual(gridCell('column', 'center', 'flex-end'), { x: 2, y: 1, between: false });
  assert.deepEqual(gridCell('row', 'normal', 'normal'), { x: 0, y: 0, between: false });
  assert.deepEqual(gridCell('column', 'space-between', 'center'), { x: 1, y: 0, between: true });
});

test('the shadows are the theme\'s elevations', async () => {
  const { ELEVATIONS, elevationOf } = await load();
  const { createTheme } = await import('@mui/material/styles');
  const { shadows } = createTheme({ palette: { mode: 'dark' } });
  assert.deepEqual(ELEVATIONS.map(level => elevationOf(shadows[level], shadows)), ['1', '2', '4', '8', '16', '24']);
  assert.equal(elevationOf(shadows[4].replace(/,/g, ', '), shadows), '4', 'spaces do not matter');
  assert.equal(elevationOf('', shadows), 'none');
  assert.equal(elevationOf('none', shadows), 'none');
  assert.equal(elevationOf('0 0 3px red', shadows), 'custom');
});

test('several share a value or are mixed, and align and distribute move free ones', async () => {
  const p = await load();
  assert.equal(p.shared(['1px', '1px']), '1px');
  assert.equal(p.shared(['1px', '2px']), p.MIXED);
  assert.equal(p.sidesDiffer('1px 2px', /[\d.]+px/g), true);
  const item = (eid, x, y, width, height) => ({ eid, rect: { x, y, width, height }, left: x - 10, top: y - 10 });
  const items = [item(1, 30, 30, 100, 40), item(2, 200, 100, 60, 20), item(3, 150, 200, 20, 20)];
  assert.deepEqual(p.alignStyles(items, 'left'), { 2: { left: '20px' }, 3: { left: '20px' } });
  assert.deepEqual(p.alignStyles(items, 'right'), { 1: { left: '150px' }, 3: { left: '230px' } });
  assert.deepEqual(p.alignStyles(items, 'top'), { 2: { top: '20px' }, 3: { top: '20px' } });
  assert.deepEqual(p.alignStyles(items, 'bottom'), { 1: { top: '170px' }, 2: { top: '190px' } });
  assert.deepEqual(p.alignStyles(items, 'center')[1], { left: '85px' });
  // Gaps: 260 - 30 - 180 = 50, over two.
  assert.deepEqual(p.distributeStyles(items, 'horizontal'), { 3: { left: '145px' } });
  assert.deepEqual(p.distributeStyles(items.slice(0, 2), 'horizontal'), {});
});

test('what the screen reports is bounded and only the known names', async () => {
  const p = await load();
  const data = {
    computed: { color: 'x'.repeat(1000), evil: 'y', width: 3 },
    all: [{ eid: 2, computed: { display: 'flex' }, container: 'yes', flow: 'diagonal', rect: [1, NaN, 1e12, -4], left: '3', top: 5 }, { eid: -1 }, null, ...Array.from({ length: 500 }, (_, i) => ({ eid: i + 3 }))],
  };
  const read = p.readSelection(data);
  assert.deepEqual(Object.keys(read.computed), ['color']);
  assert.equal(read.computed.color.length, 300);
  assert.ok(read.all.size <= p.ALL_LIMIT);
  assert.deepEqual(read.all.get(2), { computed: { display: 'flex' }, container: false, flow: '', rect: { x: 1, y: 0, width: 20000, height: 0 }, left: 0, top: 5 });
  const names = JSON.parse(BRIDGE.match(/var COMPUTED = (\[[^\]]*\]);/)[1].replace(/'/g, '"'));
  assert.deepEqual(names, p.COMPUTED, 'the screen computes what the page reads');
});

const set = (style, property, value) => {
  const out = edit.setStyle(`<div style="${style}">x</div>`, 1, property, value).html;
  return (/style="([^"]*)"/.exec(out) || [, null])[1];
};

test('a style is written over awkward attributes', () => {
  assert.equal(set('padding-left: 4px; color: red', 'padding', '8'), 'color: red; padding: 8px');
  assert.equal(set('padding: 8px; color: red', 'padding-left', '2'), 'padding: 8px; color: red; padding-left: 2px');
  assert.equal(set('padding-left: 2px; padding: 8px', 'padding-left', '4px'), 'padding: 8px; padding-left: 4px', 'the longhand goes after its shorthand');
  assert.equal(set('border-top: 1px solid red; border-left-color: blue; border-radius: 4px', 'border', '1px solid #000000'), 'border-radius: 4px; border: 1px solid #000000');
  assert.equal(set('border-top-left-radius: 2px', 'border-radius', '6'), 'border-radius: 6px');
  assert.equal(set('row-gap: 2px', 'gap', '8'), 'gap: 8px');
  assert.equal(set('flex-grow: 2', 'flex', '1 1 0'), 'flex: 1 1 0');
  assert.equal(set('COLOR: red !important; Padding: 2px', 'color', 'blue'), 'color: blue !important; padding: 2px');
  assert.equal(set('padding: 2px !important', 'padding-top', '4'), 'padding: 2px !important; padding-top: 4px !important');
  assert.equal(set('color: red; /* a; note: here */ margin: 0', 'opacity', '0.5'), 'color: red; margin: 0; opacity: 0.5');
  assert.equal(set('width: 10px', 'gap', '4'), 'width: 10px; gap: 4px', 'no trailing semicolon is needed');
  assert.equal(set("background: url('a;b.png'); font-family: serif", 'line-height', '1.5'), "background: url('a;b.png'); font-family: serif; line-height: 1.5");
  assert.equal(set('color: red', 'color', ''), null, 'the last property takes the attribute with it');
});

test('bare numbers get px only where a length is meant', () => {
  for (const name of ['gap', 'padding-left', 'margin-top', 'border-width', 'border-top-left-radius', 'min-width', 'max-height', 'left', 'letter-spacing']) assert.equal(edit.cleanValue(name, '4'), '4px', name);
  for (const name of ['opacity', 'line-height', 'flex', 'font-weight']) assert.equal(edit.cleanValue(name, '4'), '4', name);
});
