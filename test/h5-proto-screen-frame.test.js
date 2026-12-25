// Every iframe of a prototype screen is a ScreenDocument (scripts/h5-shell/PrototypeFrame.jsx): a new element for every document, because a `srcdoc` replaced in
// place adds an entry to the tab's history, which back.mjs then walks instead of its own ("Sandbox" in docs/design/prototypes.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const shell = path.join(__dirname, '..', 'scripts', 'h5-shell');

test('no Prototypes file draws its own screen iframe', () => {
  const files = fs.readdirSync(shell).filter(name => /^(Prototype\w*|screen-prototypes)\.jsx$/.test(name));
  assert.ok(files.includes('Prototypes.jsx') && files.includes('PrototypeCanvas.jsx') && files.includes('PrototypeCompare.jsx'));
  for (const name of files) {
    if (name === 'PrototypeFrame.jsx') continue;
    const code = fs.readFileSync(path.join(shell, name), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /<iframe\b/, `${name}: use ScreenDocument`);
  }
});
