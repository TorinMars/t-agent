'use strict';
// The list of installed Chrome extensions (item E.1): `extensions.json` in the app's userData folder, and the extension files in the profile
// folder (`<userData>/Default/Extensions/<key>/`). Pure Node: the file system is injected, so test/browser-app-extensions.test.js runs it on a
// temporary folder. The Electron part (loading an extension into the session) is extensions.js.
// An extension is copied into the profile folder when it is installed (from an unpacked folder or from a .crx file), so it keeps working when
// the source folder moves; install it again to update it. Electron derives an unpacked extension's id from its path, so an entry keeps its
// folder (and so its id and its stored data) when the same extension is installed again.
// "Extension support status (item E.1)" in docs/design/browser-app-extensions.md.
const path = require('node:path');
const nodeCrypto = require('node:crypto');
const { parseCrx, readZip, writeFiles } = require('./crx');

const LIST_FILE = 'extensions.json';
const KEY = /^ext-[0-9a-f]{12}$/;
const MAX_MANIFEST_BYTES = 1024 * 1024;

// Reads and checks <dir>/manifest.json. Returns { name, version, manifestVersion }; throws a message the person can read.
function readManifest(dir, fs) {
  const file = path.join(dir, 'manifest.json');
  if (!fs.existsSync(file)) throw new Error('The folder has no manifest.json');
  const size = fs.statSync(file).size;
  if (size > MAX_MANIFEST_BYTES) throw new Error('manifest.json is too large');
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { throw new Error('manifest.json is not valid JSON'); }
  if (!manifest || typeof manifest !== 'object') throw new Error('manifest.json is not an object');
  if (manifest.manifest_version !== 2 && manifest.manifest_version !== 3) throw new Error('Only extensions with manifest_version 2 or 3 can be installed');
  const name = typeof manifest.name === 'string' ? manifest.name.trim() : '';
  const version = typeof manifest.version === 'string' ? manifest.version.trim() : '';
  if (!name || !version) throw new Error('manifest.json needs a name and a version');
  // A "__MSG_name__" name is a translated one; the plain key is shown until the extension is loaded (Electron reads the real name).
  return { name: name.slice(0, 200), version: version.slice(0, 50), manifestVersion: manifest.manifest_version };
}

class ExtensionStore {
  // fs: node:fs (or a fake with the same methods); file: path of extensions.json; root: the folder that holds the extension folders.
  constructor({ fs, file, root, now = () => Date.now(), randomKey = () => `ext-${nodeCrypto.randomBytes(6).toString('hex')}` }) {
    this.fs = fs;
    this.file = file;
    this.root = root;
    this.now = now;
    this.randomKey = randomKey;
    this.entries = [];
    this.load();
  }

  load() {
    this.entries = [];
    try {
      const parsed = JSON.parse(this.fs.readFileSync(this.file, 'utf8'));
      const list = parsed && Array.isArray(parsed.extensions) ? parsed.extensions : [];
      for (const raw of list) {
        if (!raw || typeof raw.key !== 'string' || !KEY.test(raw.key) || typeof raw.name !== 'string') continue;
        if (this.entries.some(entry => entry.key === raw.key)) continue;
        this.entries.push({
          key: raw.key,
          id: typeof raw.id === 'string' ? raw.id : null,
          name: raw.name,
          packageName: typeof raw.packageName === 'string' ? raw.packageName : raw.name,
          version: typeof raw.version === 'string' ? raw.version : '',
          source: raw.source === 'crx' ? 'crx' : 'folder',
          installedAt: typeof raw.installedAt === 'number' ? raw.installedAt : 0,
          enabled: raw.enabled !== false,
        });
      }
    } catch { /* no list yet, or a damaged one: start empty */ }
    return this.list();
  }

  save() {
    const tmp = `${this.file}.tmp`;
    this.fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, extensions: this.entries }, null, 2)}\n`, { mode: 0o600 });
    this.fs.renameSync(tmp, this.file);
  }

  list() { return this.entries.map(entry => ({ ...entry })); }
  get(key) { const entry = this.entries.find(item => item.key === key); return entry ? { ...entry } : null; }
  // The absolute folder of an entry (the key is checked, so a request cannot name a folder outside the root).
  pathOf(key) {
    if (typeof key !== 'string' || !KEY.test(key)) throw new Error('Unknown extension');
    return path.join(this.root, key);
  }

  // Copies an unpacked extension folder into the profile and records it. Installing an extension with the same name again replaces its files
  // and keeps its key (so its id and stored data stay).
  installFromFolder(source) {
    const meta = readManifest(source, this.fs);
    return this.finish(meta, 'folder', staging => { this.fs.cpSync(source, staging, { recursive: true, dereference: false, filter: from => path.basename(from) !== '.git' }); });
  }

  // Unpacks a .crx (or .zip) file into the profile and records it. The package signature is not checked (see crx.js).
  installFromFile(file) {
    const { zip } = parseCrx(this.fs.readFileSync(file));
    const files = readZip(zip);
    return this.finish(null, 'crx', staging => { writeFiles(files, staging, this.fs); });
  }

  finish(knownMeta, source, fill) {
    this.fs.mkdirSync(this.root, { recursive: true });
    const staging = path.join(this.root, `.staging-${nodeCrypto.randomBytes(6).toString('hex')}`);
    this.fs.mkdirSync(staging, { recursive: true });
    let moved = false;
    try {
      fill(staging);
      const meta = knownMeta || readManifest(staging, this.fs);
      const existing = this.entries.find(entry => entry.packageName === meta.name);
      const key = existing ? existing.key : this.randomKey();
      const folder = this.pathOf(key);
      const old = `${staging}.old`;
      if (existing && this.fs.existsSync(folder)) this.fs.renameSync(folder, old);
      this.fs.renameSync(staging, folder);
      moved = true;
      if (this.fs.existsSync(old)) this.fs.rmSync(old, { recursive: true, force: true });
      const entry = { key, id: existing ? existing.id : null, name: meta.name, packageName: meta.name, version: meta.version, source, installedAt: this.now(), enabled: existing ? existing.enabled : true };
      if (existing) this.entries[this.entries.indexOf(existing)] = entry; else this.entries.push(entry);
      this.save();
      return { ...entry };
    } finally {
      if (!moved) this.fs.rmSync(staging, { recursive: true, force: true });
    }
  }

  setEnabled(key, enabled) {
    const entry = this.entries.find(item => item.key === key);
    if (!entry) throw new Error('Unknown extension');
    entry.enabled = enabled === true;
    this.save();
    return { ...entry };
  }

  remove(key) {
    const entry = this.entries.find(item => item.key === key);
    if (!entry) throw new Error('Unknown extension');
    this.entries.splice(this.entries.indexOf(entry), 1);
    this.save();
    this.fs.rmSync(this.pathOf(key), { recursive: true, force: true });
    return { ...entry };
  }

  // After Electron loaded the extension: remembers its id and its real (translated) name and version.
  recordLoaded(key, { id, name, version }) {
    const entry = this.entries.find(item => item.key === key);
    if (!entry) return null;
    const next = { id: typeof id === 'string' ? id : entry.id, name: typeof name === 'string' && name ? name : entry.name, version: typeof version === 'string' && version ? version : entry.version };
    if (next.id !== entry.id || next.name !== entry.name || next.version !== entry.version) { Object.assign(entry, next); this.save(); }
    return { ...entry };
  }
}

module.exports = { ExtensionStore, readManifest, LIST_FILE, KEY };
