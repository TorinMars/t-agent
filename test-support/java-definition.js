// Helpers for the tests of the Java "Go to Definition" of plugins/vscode/t-agent-vscode: a workspace of invented sources in a temp folder. In a
// source, `@@` marks the cursor and `[[1:name]]`, `[[2:name]]`, ... mark the places a jump may land.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const JAVA = path.join(__dirname, '..', 'plugins', 'vscode', 't-agent-vscode', 'java');
const { createPathIndex, isIndexed } = require(path.join(JAVA, 'index.js'));
const { createFileCache } = require(path.join(JAVA, 'files.js'));
const { createResolver } = require(path.join(JAVA, 'resolve.js'));

function unmark(source, file) {
  let text = '';
  let cursor = null;
  const marks = {};
  const pattern = /@@|\[\[(\w+):|\]\]/g;
  const open = [];
  let from = 0;
  for (let m = pattern.exec(source); m; m = pattern.exec(source)) {
    // `]]` closes a mark only when one is open (Java has `a[b[0]]`).
    if (m[0] === ']]' && !open.length) continue;
    text += source.slice(from, m.index);
    from = pattern.lastIndex;
    if (m[0] === '@@') cursor = text.length;
    else if (m[0] === ']]') {
      const mark = open.pop();
      marks[mark.key] = { path: file, text: text.slice(mark.at), at: mark.at };
    } else open.push({ key: m[1], at: text.length });
  }
  text += source.slice(from);
  return { text, cursor, marks };
}

const lineAndColumn = (text, offset) => {
  const before = text.slice(0, offset).split('\n');
  return { line: before.length - 1, character: before[before.length - 1].length };
};

// files: { 'relative/path.java': source }. -> { jump(), targets(...keys), root, cleanup }
function createJavaWorkspace(files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tjava-')));
  const index = createPathIndex();
  const parsed = {};
  let current = null;
  const marks = {};
  for (const [relative, source] of Object.entries(files)) {
    const file = path.join(root, relative);
    const one = unmark(source, file);
    parsed[file] = one;
    Object.assign(marks, one.marks);
    if (one.cursor !== null) current = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, one.text);
    if (isIndexed(relative)) index.add(file);
  }
  const cache = createFileCache({ onMissing: file => index.remove(file) });
  const resolver = createResolver({ findTypes: async name => index.get(name), load: file => cache.load(file) });

  async function jump(file = current, offset = parsed[file].cursor) {
    return resolver.definition({ path: file, text: parsed[file].text }, offset);
  }
  // The answer as mark names, or `path:line:character` for a place without a mark.
  async function targets() {
    const found = await jump();
    return found.map((spot) => {
      const key = Object.keys(marks).find((name) => {
        const mark = marks[name];
        if (mark.path !== spot.path) return false;
        const start = lineAndColumn(parsed[spot.path].text, mark.at);
        const end = lineAndColumn(parsed[spot.path].text, mark.at + mark.text.length);
        return start.line === spot.start.line && start.character === spot.start.character && end.line === spot.end.line && end.character === spot.end.character;
      });
      return key || `${path.relative(root, spot.path)}:${spot.start.line}:${spot.start.character}`;
    }).sort();
  }
  return { root, targets, jump, index, cache, resolver, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

module.exports = { createJavaWorkspace, unmark, JAVA };
