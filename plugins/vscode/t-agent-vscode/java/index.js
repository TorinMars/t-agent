// The path index of "Go to Definition": the simple name of a .java file -> where such files are. Paths only; no file is read to build it.
'use strict';

const BUILD_DIRS = new Set(['target', 'build', 'out', 'bin']);
const ALWAYS_SKIPPED = new Set(['node_modules', '.git']);

const normalize = file => (file.indexOf('\\') >= 0 ? file.replace(/\\/g, '/') : file);

// Whether a .java file (its path inside a workspace folder) is a source of the project. Build output is left out, except the generated sources of
// the project itself (target/generated-sources/, build/generated/). Below src/<set>/java/ the words build, out, bin and target are package names.
function isIndexed(relative) {
  const parts = normalize(relative).split('/');
  if (!parts[parts.length - 1].endsWith('.java')) return false;
  let sources = false;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i];
    if (ALWAYS_SKIPPED.has(part)) return false;
    if (sources) continue;
    if (part === 'src' && parts[i + 2] === 'java' && i + 2 < parts.length - 1) { sources = true; i += 2; continue; }
    if (!BUILD_DIRS.has(part)) continue;
    if (part === 'target' && parts[i + 1] === 'generated-sources') { sources = true; continue; }
    if (part === 'build' && parts[i + 1] === 'generated') { sources = true; continue; }
    return false;
  }
  return true;
}

function createPathIndex() {
  // name -> path, or an array of paths (most names are unique; this saves memory).
  const byName = new Map();
  let size = 0;
  const nameOf = file => file.slice(file.lastIndexOf('/') + 1, -'.java'.length);

  function add(file) {
    const path = normalize(file);
    if (!path.endsWith('.java')) return;
    const name = nameOf(path);
    const known = byName.get(name);
    if (known === undefined) byName.set(name, path);
    else if (typeof known === 'string') { if (known === path) return; byName.set(name, [known, path]); }
    else { if (known.includes(path)) return; known.push(path); }
    size += 1;
  }

  function remove(file) {
    const path = normalize(file);
    const name = nameOf(path);
    const known = byName.get(name);
    if (known === path) byName.delete(name);
    else if (Array.isArray(known) && known.includes(path)) {
      known.splice(known.indexOf(path), 1);
      if (known.length === 1) byName.set(name, known[0]);
    } else return;
    size -= 1;
  }

  const get = name => {
    const known = byName.get(name);
    return known === undefined ? [] : typeof known === 'string' ? [known] : known.slice();
  };

  return { add, remove, get, size: () => size };
}

// How many leading folders two paths share.
function sharedDepth(a, b) {
  const x = a.split('/');
  const y = b.split('/');
  let n = 0;
  while (n < x.length - 1 && n < y.length - 1 && x[n] === y[n]) n += 1;
  return n;
}

module.exports = { isIndexed, createPathIndex, sharedDepth, normalize };
