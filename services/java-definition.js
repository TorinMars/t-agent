// "Go to Definition" for the Java sources of a working directory ("Java definition" in docs/design/file-editor-api.md). The parser and the resolver
// are those of the VS Code extension (plugins/vscode/t-agent-vscode/java/, one source for both); here they get a workspace that reads only real
// files inside the working directory, with limits. `definition` runs `resolveDefinition` in scripts/file-tools-child.js.
const fs = require('node:fs');
const path = require('node:path');
const { MAX_TEXT_BYTES, failure, inspectBuffer } = require('./file-content');
const { resolvePath, linkFree } = require('./task-files');
const { runTool } = require('./file-tool-run');

const JAVA_DIR = '../plugins/vscode/t-agent-vscode/java';
const TIME_MS = 10_000;
const MAX_LISTED_DIRS_MS = 6000;
const MAX_LOADS = 1500;
const MAX_JAVA_BYTES = 2 * 1024 * 1024;

const KINDS = { method: 'method', ctor: 'constructor', field: 'field', enumconst: 'enum-constant', component: 'record-component' };

// The kind of the declaration whose name starts at `offset`; a name that is no declaration of a type or a member is a local variable or a parameter.
function kindAt(unit, offset) {
  const seen = new Set();
  const visit = node => {
    if (!node || typeof node !== 'object' || seen.has(node)) return null;
    seen.add(node);
    if (!Array.isArray(node) && node.ns === offset) {
      if (node.members) return node.kind || 'class';
      if (KINDS[node.kind] && node.name !== undefined) return KINDS[node.kind];
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'parent' || !value || typeof value !== 'object') continue;
      const found = visit(value);
      if (found) return found;
    }
    return null;
  };
  return visit(unit.types) || 'variable';
}

function safeText(root, relative) {
  if (!linkFree(root, relative)) return null;
  let descriptor;
  try {
    descriptor = fs.openSync(path.join(root, relative), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile() || stat.size > MAX_JAVA_BYTES) return null;
    return fs.readFileSync(descriptor, 'utf8').replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  } catch { return null; }
  finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
}

// In the child. -> { definitions, limited_by? }
async function resolveDefinition(root, { path: file, line, column, content, timeMs = TIME_MS, maxLoads = MAX_LOADS }) {
  const { createResolver, Cancelled } = require(`${JAVA_DIR}/resolve`);
  const { parse } = require(`${JAVA_DIR}/parse`);
  const { createPathIndex, isIndexed } = require(`${JAVA_DIR}/index`);
  const { walk } = require('./file-search');
  const deadline = Date.now() + timeMs;
  const text = content !== undefined ? content.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n') : safeText(root, file);
  if (text === null) return { definitions: [] };
  const current = `${root}/${file}`;

  let index = null;
  let limited = null;
  let loads = 0;
  const units = new Map();
  const workspace = {
    findTypes: async name => {
      if (!index) {
        index = createPathIndex();
        const found = walk(root, {
          ignored: new Set(['.git', 'node_modules']), deadline: Math.min(deadline, Date.now() + MAX_LISTED_DIRS_MS),
          keep: relative => relative.endsWith('.java') && isIndexed(relative),
        });
        if (found.capped) limited = 'files';
        for (const relative of found.files) index.add(`${root}/${relative}`);
      }
      return index.get(name);
    },
    load: async absolute => {
      if (units.has(absolute)) return units.get(absolute);
      if (loads >= maxLoads) { limited = 'files'; return null; }
      loads += 1;
      const source = safeText(root, absolute.slice(root.length + 1));
      const unit = source === null ? null : parse(source, { bodies: false });
      units.set(absolute, unit);
      return unit;
    },
  };

  const lines = text.split('\n');
  if (line > lines.length) return { definitions: [] };
  let offset = 0;
  for (let i = 0; i < line - 1; i += 1) offset += lines[i].length + 1;
  offset += Math.min(column - 1, lines[line - 1].length);

  let spots;
  try {
    spots = await createResolver(workspace).definition({ path: current, text }, offset, { cancelled: () => Date.now() > deadline });
  } catch (error) {
    if (error instanceof Cancelled) return { definitions: [], limited_by: 'time' };
    throw error;
  }

  const definitions = [];
  const targets = new Map();
  for (const spot of spots) {
    if (!spot.path.startsWith(`${root}/`)) continue;
    const relative = spot.path.slice(root.length + 1);
    if (!targets.has(relative)) {
      const source = relative === file ? text : safeText(root, relative);
      targets.set(relative, source === null ? null : { lines: source.split('\n'), unit: parse(source) });
    }
    const target = targets.get(relative);
    if (!target) continue;
    const { start, end } = spot;
    const written = target.lines[start.line] || '';
    definitions.push({
      path: relative, line: start.line + 1, column: start.character + 1, end_column: end.character + 1,
      kind: kindAt(target.unit, target.unit.lineStarts[start.line] + start.character), name: written.slice(start.character, end.character),
    });
  }
  return { definitions, ...(limited && !definitions.length ? { limited_by: limited } : {}) };
}

const position = value => (Number.isSafeInteger(value) && value >= 1 ? value : null);

async function definition(task, body = {}, { signal } = {}) {
  const { content } = body;
  if (content !== undefined && typeof content !== 'string') throw failure('FILE_CONTENT_REQUIRED', 400);
  if (content !== undefined && Buffer.byteLength(content) > MAX_TEXT_BYTES) throw failure('FILE_TOO_LARGE', 413);
  if (typeof body.path !== 'string') throw failure('FILE_PATH_INVALID', 400);
  // With unsaved content the file may not be on the disk yet; the path rules hold either way.
  const target = resolvePath(task, body.path, { allowMissingLeaf: content !== undefined });
  if (!target.relative.endsWith('.java')) throw failure('DEFINITION_UNSUPPORTED', 400);
  const line = position(body.line);
  const column = position(body.column);
  if (!line || !column) throw failure('FILE_POSITION_INVALID', 400);
  if (content === undefined) inspectText(target);
  const timeMs = Number(process.env.TAGENT_JAVA_DEFINITION_TIME_MS) || TIME_MS;
  const result = await runTool({
    op: 'definition', root: target.root, path: target.relative, line, column, content, timeMs,
    maxLoads: Number(process.env.TAGENT_JAVA_DEFINITION_MAX_LOADS) || undefined,
  }, { timeMs, signal });
  return result.done || { definitions: [], limited_by: 'time' };
}

// The asked file as it is saved must be a text file (the errors of GET /content).
function inspectText(target) {
  if (!target.stat.isFile()) throw failure('FILE_UNSUPPORTED', 415);
  if (target.stat.size > MAX_JAVA_BYTES) throw failure('FILE_TOO_LARGE', 413);
  inspectBuffer(fs.readFileSync(target.absolute), target.relative);
}

module.exports = { MAX_LOADS, MAX_JAVA_BYTES, kindAt, resolveDefinition, definition };
