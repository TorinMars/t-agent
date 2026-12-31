// scripts/build-vsix.js: the .vsix layout (zip with [Content_Types].xml, extension.vsixmanifest and extension/...), determinism and the refusals.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { buildVsix, crc32, VsixError } = require('../scripts/build-vsix');

const ROOT = path.join(__dirname, '..');
const PLUGIN = path.join(ROOT, 'plugins', 'vscode', 't-agent-vscode');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tvsix-'));
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));

// A reader of the zip, from the central directory: { name -> { data, method, crc, time, date } }. It checks the sizes and the CRC of every entry.
function readZip(buffer) {
  const endAt = buffer.length - 22;
  assert.equal(buffer.readUInt32LE(endAt), 0x06054b50, 'end of central directory');
  const count = buffer.readUInt16LE(endAt + 10);
  let at = buffer.readUInt32LE(endAt + 16);
  const out = new Map();
  for (let i = 0; i < count; i += 1) {
    assert.equal(buffer.readUInt32LE(at), 0x02014b50, 'central entry');
    const method = buffer.readUInt16LE(at + 10);
    const entry = { method, time: buffer.readUInt16LE(at + 12), date: buffer.readUInt16LE(at + 14), crc: buffer.readUInt32LE(at + 16), mode: buffer.readUInt32LE(at + 38) >>> 16, flags: buffer.readUInt16LE(at + 8) };
    const packed = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const offset = buffer.readUInt32LE(at + 42);
    const name = buffer.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    assert.equal(buffer.readUInt32LE(offset), 0x04034b50, 'local header');
    const start = offset + 30 + buffer.readUInt16LE(offset + 26) + buffer.readUInt16LE(offset + 28);
    const body = buffer.subarray(start, start + packed);
    entry.data = method === 8 ? zlib.inflateRawSync(body) : body;
    assert.equal(entry.data.length, size, `${name} size`);
    assert.equal(crc32(entry.data), entry.crc, `${name} crc`);
    out.set(name, entry);
    at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
  }
  return out;
}

test('the t-agent-vscode plugin builds into a .vsix with the standard layout', () => {
  const built = buildVsix(PLUGIN);
  assert.equal(built.id, 't-agent.t-agent-vscode');
  assert.equal(built.fileName, `t-agent-vscode-${JSON.parse(fs.readFileSync(path.join(PLUGIN, 'package.json'), 'utf8')).version}.vsix`);
  const zip = readZip(built.buffer);
  const names = [...zip.keys()];
  assert.equal(names[0], '[Content_Types].xml');
  assert.equal(names[1], 'extension.vsixmanifest');
  for (const name of ['extension/package.json', 'extension/syntaxes/proto.tmLanguage.json', 'extension/language-configuration.json', 'extension/extension.js',
    'extension/git/view.js', 'extension/media/git.js', 'extension/media/git.css', 'extension/media/git.svg', 'extension/README.md', 'extension/CHANGELOG.md', 'extension/LICENSE.md']) {
    assert.ok(zip.has(name), name);
  }
  assert.ok(!zip.has('extension/manifest.json'), "T-Agent's plugin manifest is not part of the extension");
  assert.deepEqual(names.slice(2), names.slice(2).slice().sort(), 'extension files are sorted');
  // The packed files are the files of the folder.
  assert.deepEqual(zip.get('extension/package.json').data, fs.readFileSync(path.join(PLUGIN, 'package.json')));
  assert.deepEqual(zip.get('extension/syntaxes/proto.tmLanguage.json').data, fs.readFileSync(path.join(PLUGIN, 'syntaxes', 'proto.tmLanguage.json')));
  for (const entry of zip.values()) {
    assert.equal(entry.time, 0);
    assert.equal(entry.date, 0x0021, 'fixed time stamp: 1980-01-01');
    assert.equal(entry.flags & 0x0800, 0x0800, 'UTF-8 names');
    assert.equal(entry.mode, 0o100644);
  }
  const types = zip.get('[Content_Types].xml').data.toString('utf8');
  assert.match(types, /<Default Extension="\.json" ContentType="application\/json"\/>/);
  assert.match(types, /<Default Extension="\.vsixmanifest" ContentType="text\/xml"\/>/);
  assert.match(types, /<Default Extension="\.md" /);
  const manifest = zip.get('extension.vsixmanifest').data.toString('utf8');
  assert.match(manifest, /<Identity Language="en-US" Id="t-agent-vscode" Version="0\.3\.0" Publisher="t-agent" \/>/);
  assert.match(manifest, /Microsoft\.VisualStudio\.Code\.Engine" Value="\^1\.60\.0"/);
  assert.match(manifest, /<InstallationTarget Id="Microsoft\.VisualStudio\.Code" \/>/);
  assert.match(manifest, /Type="Microsoft\.VisualStudio\.Code\.Manifest" Path="extension\/package\.json"/);
  assert.match(manifest, /Type="Microsoft\.VisualStudio\.Services\.Content\.Details" Path="extension\/README\.md"/);
});

test('the output is deterministic', () => {
  assert.ok(buildVsix(PLUGIN).buffer.equals(buildVsix(PLUGIN).buffer));
});

function extensionFolder(name, files) {
  const dir = path.join(temp, name);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  return dir;
}
const PACKAGE = { name: 'demo', publisher: 'acme', version: '1.2.3', engines: { vscode: '^1.60.0' } };

test('a folder is packed as it is: only the T-Agent files, links and junk are left out', () => {
  const dir = extensionFolder('plain', {
    'package.json': JSON.stringify({ ...PACKAGE, description: 'A & B <demo>' }), 'manifest.json': '{}', '.install.json': '{}', 'sub/manifest.json': '{"keep":true}',
    'node_modules/x/index.js': '1', '.DS_Store': 'x', 'old.vsix': 'x', 'dir/ünï.txt': 'text',
  });
  const zip = readZip(buildVsix(dir).buffer);
  assert.deepEqual([...zip.keys()].filter(name => name.startsWith('extension/')), ['extension/dir/ünï.txt', 'extension/package.json', 'extension/sub/manifest.json']);
  assert.match(zip.get('extension.vsixmanifest').data.toString('utf8'), /A &amp; B &lt;demo&gt;/);
  fs.symlinkSync(path.join(dir, 'package.json'), path.join(dir, 'link.json'));
  assert.throws(() => buildVsix(dir), error => error instanceof VsixError && error.code === 'VSIX_SYMLINK');
});

test('a folder without a usable package.json is refused', () => {
  assert.throws(() => buildVsix(path.join(temp, 'missing')), error => error.code === 'VSIX_NO_FOLDER');
  assert.throws(() => buildVsix(extensionFolder('empty', { 'readme.md': 'x' })), error => error.code === 'VSIX_NO_PACKAGE');
  assert.throws(() => buildVsix(extensionFolder('badjson', { 'package.json': '{' })), error => error.code === 'VSIX_NO_PACKAGE');
  for (const [name, change] of Object.entries({ name: { name: 'Bad Name!' }, publisher: { publisher: '' }, version: { version: 'one' }, engines: { engines: {} } })) {
    const dir = extensionFolder(`bad-${name}`, { 'package.json': JSON.stringify({ ...PACKAGE, ...change }) });
    assert.throws(() => buildVsix(dir), error => error.code === 'VSIX_BAD_PACKAGE', name);
  }
});

test('the command line writes the file and reports problems with an exit code', () => {
  const run = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build-vsix.js'), ...args], { encoding: 'utf8' });
  const out = path.join(temp, 'out');
  fs.mkdirSync(out);
  const ok = run(PLUGIN, '--out', out);
  assert.equal(ok.status, 0, ok.stderr);
  const written = ok.stdout.trim();
  assert.equal(written, path.join(out, 't-agent-vscode-0.3.0.vsix'));
  assert.ok(readZip(fs.readFileSync(written)).has('extension/package.json'));
  assert.equal(run().status, 2);
  const bad = run(path.join(temp, 'nope'));
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /build-vsix: The extension folder does not exist/);
});
