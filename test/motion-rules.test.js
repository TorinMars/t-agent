// The rules of the page's motion, checked in its sources ("Motion" in docs/design/page-motion.md): nothing loops forever, and no transition
// or animation changes a property that costs layout or a large paint each frame (sizes, places, margins, shadows, filters). Motion animates transform
// and opacity, which the compositor draws alone. The few exceptions are named below with their reason; a new one needs a reason too.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SOURCES = ['scripts/h5-shell', 'public/css/h5.css'];

// Allowed exceptions: the file, a piece of the line, the reason.
const LOOPS = [
  ['public/css/h5.css', 'animation: h5-glow', 'a progress indicator: the glow of the draft box while a translation is made and of the microphone while it listens (opacity)'],
  ['public/css/h5.css', 'animation: h5-ind-turn 1.6s linear infinite', 'a progress indicator: the arc around the tile of a running session'],
  // The one loop that is not a progress indicator (the owner's request, 2026-12-23): the breathing light of a session that waits for the person.
  ['public/css/h5.css', 'animation: h5-ind-breathe 1.8s ease-in-out infinite', 'the breathing border of a session that waits for the person (opacity)'],
  ['scripts/h5-shell/theme.mjs', 'linear infinite', 'the progress spinner of the reduced-motion theme: it turns only while work goes on'],
];
const HEAVY = [
  ['scripts/h5-shell/list-drag.jsx', 'box-shadow ${SETTLE_MS}ms', 'the one dragged row settling: its lift shadow goes as it lands (an MD2 elevation change of a single row, once)'],
  ['public/css/h5.css', '.vo-meter i', 'the microphone level bars follow the voice while recording (direct feedback, 3px wide), not an animation of ours'],
];

const LAYOUT = /\b(width|height|min-width|min-height|max-width|max-height|top|left|right|bottom|inset|margin(?:-\w+)?|padding(?:-\w+)?|box-shadow|filter|backdrop-filter|font-size|line-height|border-width|flex(?:-basis|-grow)?|gap)\b/;
const CAMEL = { maxHeight: 'max-height', maxWidth: 'max-width', minHeight: 'min-height', minWidth: 'min-width', boxShadow: 'box-shadow', backdropFilter: 'backdrop-filter', marginTop: 'margin-top', marginBottom: 'margin-bottom', fontSize: 'font-size' };

function walk(entry) {
  const full = path.join(ROOT, entry);
  if (!fs.existsSync(full)) return [];
  if (fs.statSync(full).isFile()) return [entry];
  return fs.readdirSync(full, { withFileTypes: true }).flatMap(item => (item.isDirectory() ? walk(`${entry}/${item.name}`) : /\.(js|mjs|jsx|css)$/.test(item.name) ? [`${entry}/${item.name}`] : []));
}
// Code without comments, lines kept.
const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, block => block.replace(/[^\n]/g, ' ')).split('\n').map(line => line.replace(/(^|[^:'"`\\])\/\/.*$/, '$1')).join('\n');
const allowed = (list, file, line) => list.find(([name, piece]) => name === file && line.includes(piece));

// The property names a line animates: the values of `transition` (CSS, sx, inline style), the names given to `transitions.create`, the properties of
// `@keyframes` / `keyframes(...)` blocks and of `.animate([...])` frames.
function animated(file, text) {
  const found = [];
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    const at = `${file}:${index + 1}`;
    for (const match of line.matchAll(/transition(?:Property)?\s*[:=]\s*(['"`])([^'"`]*)\1/g)) found.push({ at, line, what: match[2] });
    for (const match of line.matchAll(/(?:^|[;{\s])transition(?:-property)?\s*:\s*([^;}]*)/g)) if (file.endsWith('.css')) found.push({ at, line, what: match[1] });
    for (const match of line.matchAll(/transitions\.create\(\s*(\[[^\]]*\]|'[^']*'|"[^"]*")/g)) found.push({ at, line, what: match[1] });
    for (const match of line.matchAll(/\.animate\(\s*\[([^\]]*)\]/g)) found.push({ at, line, what: match[1].replace(/:[^,}]*/g, ' ').replace(/[A-Z]/g, c => `-${c.toLowerCase()}`) });
  });
  // Keyframe blocks: CSS `@keyframes name { ... }` and emotion's keyframes({ ... }) or keyframes`...`.
  const blocks = [...text.matchAll(/@keyframes\s+[\w-]+\s*\{((?:[^{}]*\{[^{}]*\})*[^{}]*)\}/g), ...text.matchAll(/keyframes\s*(?:\(\s*\{|`)([\s\S]*?)(?:\}\s*\)|`)/g)];
  for (const block of blocks) {
    const before = text.slice(0, block.index);
    const lineNo = before.split('\n').length;
    const line = lines[lineNo - 1];
    const names = [...block[1].matchAll(/([a-zA-Z-]+)\s*:/g)].map(match => CAMEL[match[1]] || match[1].replace(/[A-Z]/g, c => `-${c.toLowerCase()}`));
    found.push({ at: `${file}:${lineNo}`, line, what: names.join(' ') });
  }
  return found;
}

test('no animation or transition of the page loops forever, except the named progress indicators and the waiting light of a session', () => {
  const bad = [];
  for (const file of SOURCES.flatMap(walk)) {
    strip(fs.readFileSync(path.join(ROOT, file), 'utf8')).split('\n').forEach((line, index) => {
      if (/\binfinite\b|iterations\s*:\s*Infinity/.test(line) && !allowed(LOOPS, file, line)) bad.push(`${file}:${index + 1}: ${line.trim().slice(0, 140)}`);
    });
  }
  assert.deepEqual(bad, [], 'Motion runs once and ends; only a progress indicator may loop while work goes on (add it to LOOPS with its reason).');
});

test('transitions and animations change only transform and opacity (and colours of small controls), never layout, shadows or filters', () => {
  const bad = [];
  for (const file of SOURCES.flatMap(walk)) {
    for (const { at, line, what } of animated(file, strip(fs.readFileSync(path.join(ROOT, file), 'utf8')))) {
      const heavy = what.match(LAYOUT);
      if (heavy && !allowed(HEAVY, file, line)) bad.push(`${at}: ${heavy[1]} in "${what.trim().slice(0, 100)}"`);
    }
  }
  assert.deepEqual(bad, [], 'Animate transform and opacity only (FLIP for a size change: list-motion.mjs); add a real exception to HEAVY with its reason.');
});

test('every exception still exists, so the lists do not outlive their reasons', () => {
  for (const [file, piece, reason] of [...LOOPS, ...HEAVY]) {
    assert.ok(reason, `${file}: a reason`);
    assert.ok(fs.readFileSync(path.join(ROOT, file), 'utf8').includes(piece), `${file} still has "${piece}"`);
  }
});
