// A Dialog that fills the screen comes down from the top and goes back up ("Dialogs that fill the screen" in docs/design/page-motion.md): one shared piece,
// screen-dialog.mjs, checked in the sources of the page's shell.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'scripts', 'h5-shell');
// PanelPage.jsx: a page over Settings, which moves into Settings' own layer; it appears at once.
const EXCEPTIONS = new Set(['PanelPage.jsx']);

const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map(line => line.replace(/(^|[^:'"`\\])\/\/.*$/, '$1')).join('\n');
// The opening tags `<Dialog ...>` of a source: up to the first `>` outside braces.
function dialogTags(source) {
  const tags = [];
  for (const match of source.matchAll(/<Dialog(?=[\s>])/g)) {
    let depth = 0;
    let end = match.index;
    for (; end < source.length; end += 1) {
      const c = source[end];
      if (c === '{') depth += 1;
      else if (c === '}') depth -= 1;
      else if (c === '>' && depth === 0) break;
    }
    tags.push(source.slice(match.index, end + 1));
  }
  return tags;
}
// What is wrong with the full-screen dialogs of one source.
function problems(source) {
  const code = strip(source);
  const found = [];
  // `fullScreen` as a JSX attribute or a property of an object handed to a Dialog.
  if (dialogTags(code).some(tag => /\bfullScreen\b/.test(tag)) || /\bfullScreen\s*:\s*[^,}\s]/.test(code)) found.push('names fullScreen itself instead of spreading screenDialog()');
  for (const tag of dialogTags(code)) {
    if (tag.includes('...screenDialog(') && /\b(transitionDuration|slots|TransitionComponent)\s*=/.test(tag)) found.push('gives a screenDialog() dialog a motion of its own');
  }
  return found;
}

test('every full-screen dialog uses the shared transition', () => {
  const files = fs.readdirSync(DIR).filter(name => /\.(jsx|mjs)$/.test(name) && name !== 'screen-dialog.mjs');
  let users = 0;
  for (const name of files) {
    const source = fs.readFileSync(path.join(DIR, name), 'utf8');
    if (source.includes('...screenDialog(')) users += 1;
    if (!EXCEPTIONS.has(name)) assert.deepEqual(problems(source), [], name);
  }
  assert.ok(users >= 10, `the dialogs are found (${users})`);
});

test('the rule sees what breaks it', () => {
  assert.equal(problems('<Dialog open fullScreen onClose={() => close()}>').length, 1);
  assert.equal(problems('<Dialog open fullScreen={!wide} transitionDuration={0}>').length, 1);
  assert.equal(problems('<Dialog\n open={a > 1} fullScreen\n>').length, 1);
  assert.equal(problems('<Dialog open {...{ fullScreen: true }}>').length, 1);
  assert.equal(problems('<Dialog {...screenDialog(!wide)} transitionDuration={0}>').length, 1);
  assert.equal(problems('<Dialog {...screenDialog(true)} open onClose={() => a > 1}>').length, 0);
  assert.equal(problems('const styles = { paperFullScreen: { margin: 0 } }; // a fullScreen dialog').length, 0);
});
