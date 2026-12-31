// The rule file and the index file that every agent session loads stay small ("Design document" in AGENTS.md and "How to use it" in DESIGN.md).
// Detail belongs in the topic files under docs/design. The size of the version notes in DESIGN.md is checked by test/version-notes.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const bytes = file => fs.statSync(path.join(ROOT, file)).size;

// The rows of the "Topic files" tables: | [name](docs/design/name) | description | size |
function topicRows() {
  const text = read('DESIGN.md');
  const start = text.indexOf('\n## Topic files');
  const section = text.slice(start, text.indexOf('\n## ', start + 4));
  return section.split('\n').filter(line => line.startsWith('| [')).map(line => {
    const match = /^\| \[([^\]]+)\]\((docs\/design\/[^)]+)\) \| (.*?) \| (\d+ KB) \|$/.exec(line);
    assert.ok(match, `a row of "Topic files" is "| [name](docs/design/name) | description | size |": ${line.slice(0, 120)}`);
    return { name: match[1], file: match[2], description: match[3] };
  });
}

test('AGENTS.md is at most 36,000 bytes', () => {
  assert.ok(bytes('AGENTS.md') <= 36000, `AGENTS.md is ${bytes('AGENTS.md')} bytes: move detail into a file under docs/design`);
});

test('DESIGN.md is at most 48,000 bytes', () => {
  assert.ok(bytes('DESIGN.md') <= 48000, `DESIGN.md is ${bytes('DESIGN.md')} bytes: keep its rows short and move detail into a file under docs/design`);
});

test('every row of the topic tables is short, unique and names a file that exists', () => {
  const rows = topicRows();
  const long = rows.filter(row => row.description.length > 140).map(row => `${row.name} (${row.description.length})`);
  assert.deepEqual(long, [], 'a description is at most 140 characters; put the detail in the file\'s "In this file" paragraph');
  const twice = rows.map(row => row.file).filter((file, index, all) => all.indexOf(file) !== index);
  assert.deepEqual(twice, [], 'no topic file is listed twice');
  assert.deepEqual(rows.filter(row => !fs.existsSync(path.join(ROOT, row.file))).map(row => row.file), [], 'the file of every row exists');
});

test('every file under docs/design has a row', () => {
  const listed = new Set(topicRows().map(row => row.file));
  const missing = fs.readdirSync(path.join(ROOT, 'docs', 'design')).filter(name => name.endsWith('.md')).map(name => `docs/design/${name}`)
    .filter(file => !listed.has(file));
  assert.deepEqual(missing, [], 'add a row to the table of DESIGN.md');
});
