// Parsed Java files, read on demand: a bounded least-recently-used cache keyed by the modification time (or the editor's version for an open
// document). Declarations only: method bodies are skipped.
'use strict';
const fs = require('node:fs');
const { parse } = require('./parse');

const MAX_FILE_BYTES = 8 * 1024 * 1024;

// openDocument(path) -> { text, version } | null. onMissing(path) is told about a file that is gone.
function createFileCache({ openDocument = () => null, onMissing = () => {}, maxFiles = 600, maxBytes = 48 * 1024 * 1024 } = {}) {
  const cache = new Map();
  let bytes = 0;

  function drop(path) {
    const known = cache.get(path);
    if (!known) return;
    bytes -= known.size;
    cache.delete(path);
  }

  function keep(path, key, unit, size) {
    drop(path);
    cache.set(path, { key, unit, size });
    bytes += size;
    for (const oldest of cache.keys()) {
      if ((cache.size <= maxFiles && bytes <= maxBytes) || oldest === path) break;
      drop(oldest);
    }
  }

  // -> the parsed unit, or null when the file cannot be read.
  async function load(path) {
    const open = openDocument(path);
    let key;
    let size = 0;
    if (open) key = `open:${open.version}`;
    else {
      try {
        const stat = await fs.promises.stat(path);
        if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
        key = `disk:${stat.mtimeMs}:${stat.size}`;
      } catch (error) {
        if (error.code === 'ENOENT') { drop(path); onMissing(path); }
        return null;
      }
    }
    const known = cache.get(path);
    if (known && known.key === key) {
      cache.delete(path);
      cache.set(path, known);
      return known.unit;
    }
    let text;
    if (open) text = open.text;
    else {
      try { text = await fs.promises.readFile(path, 'utf8'); } catch { return null; }
    }
    size = text.length;
    const unit = parse(text, { bodies: false });
    keep(path, key, unit, size);
    return unit;
  }

  return { load, clear: () => { cache.clear(); bytes = 0; }, stats: () => ({ files: cache.size, bytes }) };
}

module.exports = { createFileCache };
