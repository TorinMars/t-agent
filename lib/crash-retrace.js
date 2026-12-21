'use strict';
// Retrace: turns the stack of an Android crash made by an R8-built app back into the names and line numbers of the source ("Retrace" in
// docs/design/android-crash-reports.md). The input is R8's mapping file (ProGuard format with the R8 extras: `# ...` comment lines, inlined frames written as
// `a:b:type Other.method(args):c:d -> name`, the source file of a class in `# {"id":"sourceFile","fileName":"X.kt"}`) and the text of a stack as the phone
// records it ("Caused by: ..." headers and "  at class.method(File.kt:12)" frames). Pure: no file, no network (services/android-crashes.js finds the mapping).
//
// A mapping is read lazily: one pass over the lines finds where each class starts, and the members of a class are parsed the first time a frame of that class
// is retraced (the mapping of a release build has about 250 000 lines and a crash touches a few classes).

const CLASS_LINE = /^(\S+) -> (\S+):\s*$/;
// [a:b:]type [Class.]name(args)[:c[:d]] -> obfuscated   (a field has no parentheses and is not a frame)
const METHOD_LINE = /^\s+(?:(\d+):(\d+):)?(?:\S+\s+)?([^\s(]+)\(([^)]*)\)(?::(\d+)(?::(\d+))?)?\s+->\s+(\S+)\s*$/;
const SOURCE_FILE = /"id"\s*:\s*"sourceFile"\s*,\s*"fileName"\s*:\s*"([^"]*)"/;
const FRAME = /^(\s*(?:at\s+)?)([A-Za-z_$][\w$.<>-]*)\.([\w$<>-]+)\(([^():]*?)(?::(\d+))?\)\s*$/;
const HEADER = /^((?:Caused by: |Suppressed: )?)([A-Za-z_$][\w$.]*)((?::[ ].*)?)$/;

// A parsed mapping of `text`: { classes: Map(obfuscated -> { name, file, start, end }), origToObf: Map(original -> obfuscated), members(obfClass) }.
function parseMapping(text) {
  const lines = String(text).split('\n');
  const classes = new Map();
  const origToObf = new Map();
  let open = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line || line.charCodeAt(0) === 32 || line.charCodeAt(0) === 9) continue;
    if (line.charCodeAt(0) === 35) {
      // A comment right under a class line: the class's source file.
      const file = open ? SOURCE_FILE.exec(line) : null;
      if (file) open.file = file[1];
      continue;
    }
    const match = CLASS_LINE.exec(line);
    if (!match) continue;
    if (open) open.end = index;
    open = { name: match[1], file: null, start: index + 1, end: lines.length, members: null };
    classes.set(match[2], open);
    if (!origToObf.has(match[1])) origToObf.set(match[1], match[2]);
  }

  // The members of one class by obfuscated name: Map(name -> [{ from, to, name, cls, origFrom, origTo }]) in file order.
  function membersOf(info) {
    if (info.members) return info.members;
    const out = new Map();
    for (let index = info.start; index < info.end; index += 1) {
      const line = lines[index];
      if (!line || line.charCodeAt(0) !== 32) continue;
      const row = METHOD_LINE.exec(line);
      if (!row) continue; // a field, a comment or something this reader does not know
      const qualified = row[3];
      const dot = qualified.lastIndexOf('.');
      const entry = {
        from: row[1] === undefined ? null : Number(row[1]),
        to: row[2] === undefined ? null : Number(row[2]),
        name: dot < 0 ? qualified : qualified.slice(dot + 1),
        cls: dot < 0 ? null : qualified.slice(0, dot),
        origFrom: row[5] === undefined ? null : Number(row[5]),
        origTo: row[6] === undefined ? null : Number(row[6]),
      };
      const obf = row[7];
      if (!out.has(obf)) out.set(obf, []);
      out.get(obf).push(entry);
    }
    info.members = out;
    return out;
  }
  return { classes, origToObf, membersOf };
}

// The original line of an entry for the obfuscated `line`: null when the mapping says there is none (0:0), the line itself when it has no range.
function originalLine(entry, line) {
  if (entry.origFrom === null) return line;
  if (entry.origFrom === 0 && (entry.origTo === 0 || entry.origTo === null)) return null;
  if (entry.origTo !== null && entry.origTo !== entry.origFrom && entry.from !== null) return Math.min(entry.origTo, entry.origFrom + (line - entry.from));
  return entry.origFrom;
}

const simpleName = cls => cls.slice(cls.lastIndexOf('.') + 1).replace(/\$.*$/, '');

// The source file of an original class: the mapping's own, else the outer class's name with the extension of the frame it came from.
function fileOf(mapping, cls, given) {
  const obf = mapping.origToObf.get(cls);
  const info = obf ? mapping.classes.get(obf) : null;
  if (info && info.file && info.file !== 'R8$$SyntheticClass') return info.file;
  if (info && info.file === 'R8$$SyntheticClass') return given || `${simpleName(cls)}.kt`;
  const extension = given && /\.\w+$/.test(given) ? given.slice(given.lastIndexOf('.')) : '.kt';
  return `${simpleName(cls)}${extension}`;
}

// The frames a frame stands for: [{ cls, method, file, line }] (several for a call that was inlined, the innermost first). Unknown class or method: the frame itself.
function retraceFrame(mapping, frame) {
  const info = mapping.classes.get(frame.cls);
  if (!info) return [{ ...frame, retraced: false }];
  const entries = mapping.membersOf(info).get(frame.method) || [];
  const hasLine = Number.isInteger(frame.line);
  let hits = [];
  if (hasLine) hits = entries.filter(entry => entry.from !== null && frame.line >= entry.from && frame.line <= entry.to);
  if (!hits.length) hits = entries.filter(entry => entry.from === null);
  if (!hits.length && entries.length) hits = [entries[0]];
  if (!hits.length) return [{ ...frame, cls: info.name, file: info.file && info.file !== 'R8$$SyntheticClass' ? info.file : frame.file, retraced: true }];
  return hits.map(entry => {
    const cls = entry.cls || info.name;
    const file = entry.cls ? fileOf(mapping, cls, frame.file) : (info.file && info.file !== 'R8$$SyntheticClass' ? info.file : frame.file);
    return { cls, method: entry.name, file, line: hasLine ? originalLine(entry, frame.line) : null, retraced: true };
  });
}

const text = frame => `${frame.cls}.${frame.method}(${frame.file || 'Unknown Source'}${Number.isInteger(frame.line) ? `:${frame.line}` : ''})`;

// The stack text of a crash with its class names and frames put back. Returns { text, frames (the number of frames that were found in the mapping), classes }.
function retraceStack(mapping, stack) {
  let frames = 0;
  let classes = 0;
  const out = [];
  for (const raw of String(stack || '').split('\n')) {
    const frame = FRAME.exec(raw);
    if (frame) {
      const given = { cls: frame[2], method: frame[3], file: frame[4] || null, line: frame[5] === undefined ? null : Number(frame[5]) };
      const found = retraceFrame(mapping, given);
      if (found.some(item => item.retraced)) frames += 1;
      for (const item of found) out.push(`${frame[1]}${text(item)}`);
      continue;
    }
    const header = HEADER.exec(raw);
    if (header) {
      const info = mapping.classes.get(header[2]);
      if (info && info.name !== header[2]) { classes += 1; out.push(`${header[1]}${info.name}${header[3]}`); continue; }
    }
    out.push(raw);
  }
  return { text: out.join('\n'), frames, classes };
}

// The frames of a stack text as { cls, method, file, line }: for signatures (the first frame of the app's own code).
function framesOf(stack) {
  const out = [];
  for (const raw of String(stack || '').split('\n')) {
    const frame = FRAME.exec(raw);
    if (frame) out.push({ cls: frame[2], method: frame[3], file: frame[4] || null, line: frame[5] === undefined ? null : Number(frame[5]) });
  }
  return out;
}

// The first frame of `stack` whose class starts with `prefix` (the app's own code), or null.
function firstAppFrame(stack, prefix = 'local.tagent.') {
  return framesOf(stack).find(frame => frame.cls.startsWith(prefix)) || null;
}

// The class of the last throwable of a stack text (its root cause): the last "Caused by:" header, else the first line's class; null when there is none.
function rootClassOf(stack) {
  let root = null;
  for (const raw of String(stack || '').split('\n')) {
    if (raw.startsWith(' ') || raw.startsWith('\t')) continue;
    if (raw.startsWith('Suppressed: ')) continue;
    const header = HEADER.exec(raw);
    if (header) root = header[2];
  }
  return root;
}

module.exports = { parseMapping, retraceFrame, retraceStack, framesOf, firstAppFrame, rootClassOf, frameText: text };
