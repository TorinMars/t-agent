// A VS Code extension folder as a .vsix (a zip with [Content_Types].xml, extension.vsixmanifest and extension/...), with Node built-ins only
// ("Installing into VS Code" in docs/design/attention-cli-and-listener.md). Used by scripts/build-vsix.js and services/vscode-extension-install.js,
// and by the marketplace (services/attention-market.js) to check a plugin of kind vscode. The output is deterministic: files in sorted order, a
// fixed time stamp, fixed attributes, so the same folder always gives the same bytes.
//
// buildVsix(folder) -> { buffer, id, name, publisher, version, fileName, files, package }. The extension is the content of the folder: package.json
// is required; T-Agent's own manifest.json (at the root), .install.json, .git, node_modules, *.vsix and OS files are left out. Links are refused.
// declarativeProblem(pkg, { allowCode }) -> a text when the extension has code (it would run inside VS Code) or dependencies, else null.
// allowCode lets `main` through; only the installer sets it, and only for a plugin that is part of this repository.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const NAME = /^[a-z0-9][a-z0-9-]{0,80}$/i;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const MAX_FILES = 2000;
const MAX_BYTES = 20 * 1024 * 1024;
const SKIP_NAMES = new Set(['.git', '.install.json', 'node_modules', '.DS_Store', 'Thumbs.db']);

class VsixError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'VsixError';
    this.code = code;
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const escapeXml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

// The files of the extension: [{ rel: 'package.json', file: <absolute path>, size }], sorted by their relative path.
function collectFiles(root) {
  const out = [];
  let bytes = 0;
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (SKIP_NAMES.has(entry.name) || entry.name.endsWith('.vsix')) continue;
      if (!prefix && entry.name === 'manifest.json') continue; // T-Agent's own plugin manifest is not part of the extension
      if (entry.isSymbolicLink()) throw new VsixError('VSIX_SYMLINK', `${prefix}${entry.name} is a link; links are not packed`);
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(file, `${prefix}${entry.name}/`); continue; }
      if (!entry.isFile()) throw new VsixError('VSIX_FILE_TYPE', `${prefix}${entry.name} is not a regular file`);
      const size = fs.statSync(file).size;
      bytes += size;
      if (out.length >= MAX_FILES || bytes > MAX_BYTES) throw new VsixError('VSIX_TOO_LARGE', 'The extension has too many files or is too large (at most 2000 files and 20 MiB)');
      out.push({ rel: `${prefix}${entry.name}`, file, size });
    }
  };
  walk(root, '');
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

function readPackage(root) {
  let pkg;
  try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch (error) {
    throw new VsixError('VSIX_NO_PACKAGE', error.code === 'ENOENT' ? 'The extension folder has no package.json' : 'package.json is not valid JSON');
  }
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw new VsixError('VSIX_BAD_PACKAGE', 'package.json is not an object');
  if (typeof pkg.name !== 'string' || !NAME.test(pkg.name)) throw new VsixError('VSIX_BAD_PACKAGE', 'package.json needs a name of letters, digits and -');
  if (typeof pkg.publisher !== 'string' || !NAME.test(pkg.publisher)) throw new VsixError('VSIX_BAD_PACKAGE', 'package.json needs a publisher of letters, digits and -');
  if (typeof pkg.version !== 'string' || !SEMVER.test(pkg.version)) throw new VsixError('VSIX_BAD_PACKAGE', 'package.json needs a version like 1.2.3');
  if (!pkg.engines || typeof pkg.engines.vscode !== 'string' || !pkg.engines.vscode.trim()) throw new VsixError('VSIX_BAD_PACKAGE', 'package.json needs engines.vscode');
  return pkg;
}

function contentTypes(files) {
  const extensions = new Set(['.vsixmanifest', '.json']);
  for (const file of files) {
    const ext = path.extname(file.rel).toLowerCase();
    if (ext) extensions.add(ext);
  }
  const known = { '.json': 'application/json', '.vsixmanifest': 'text/xml', '.md': 'text/markdown', '.txt': 'text/plain', '.png': 'image/png', '.svg': 'image/svg+xml', '.js': 'application/javascript', '.xml': 'text/xml' };
  const defaults = [...extensions].sort().map(ext => `<Default Extension="${escapeXml(ext)}" ContentType="${escapeXml(known[ext] || 'application/octet-stream')}"/>`);
  return `<?xml version="1.0" encoding="utf-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${defaults.join('')}</Types>\n`;
}

function vsixManifest(pkg, files) {
  const has = rel => files.some(file => file.rel.toLowerCase() === rel.toLowerCase());
  const find = names => names.find(has);
  const readme = find(['README.md', 'readme.md']);
  const changelog = find(['CHANGELOG.md', 'changelog.md']);
  const license = find(['LICENSE.md', 'LICENSE.txt', 'LICENSE', 'license.md']);
  const assets = [`<Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />`];
  if (readme) assets.push(`<Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/${escapeXml(readme)}" Addressable="true" />`);
  if (changelog) assets.push(`<Asset Type="Microsoft.VisualStudio.Services.Content.Changelog" Path="extension/${escapeXml(changelog)}" Addressable="true" />`);
  if (license) assets.push(`<Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/${escapeXml(license)}" Addressable="true" />`);
  const tags = [...(Array.isArray(pkg.keywords) ? pkg.keywords : [])].filter(item => typeof item === 'string').slice(0, 30).join(',');
  const categories = (Array.isArray(pkg.categories) ? pkg.categories : ['Other']).filter(item => typeof item === 'string').join(',');
  const dependencies = (Array.isArray(pkg.extensionDependencies) ? pkg.extensionDependencies : []).filter(item => typeof item === 'string').join(',');
  const pack = (Array.isArray(pkg.extensionPack) ? pkg.extensionPack : []).filter(item => typeof item === 'string').join(',');
  // Where VS Code may run it: what package.json says, else both sides.
  const kinds = (Array.isArray(pkg.extensionKind) ? pkg.extensionKind : []).filter(item => item === 'ui' || item === 'workspace').join(',') || 'workspace,ui';
  return `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${escapeXml(pkg.name)}" Version="${escapeXml(pkg.version)}" Publisher="${escapeXml(pkg.publisher)}" />
    <DisplayName>${escapeXml(pkg.displayName || pkg.name)}</DisplayName>
    <Description xml:space="preserve">${escapeXml(pkg.description || '')}</Description>
    <Tags>${escapeXml(tags)}</Tags>
    <Categories>${escapeXml(categories)}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${escapeXml(pkg.engines.vscode)}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="${escapeXml(dependencies)}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="${escapeXml(pack)}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="${kinds}" />
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />
    </Properties>${license ? `\n    <License>extension/${escapeXml(license)}</License>` : ''}
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    ${assets.join('\n    ')}
  </Assets>
</PackageManifest>
`;
}

// A zip with deflate (stored for what does not shrink), UTF-8 names, a fixed DOS time stamp (1980-01-01 00:00) and unix mode 644.
function zip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = entry.data;
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(useDeflate ? 8 : 0, 8);
    local.writeUInt16LE(0, 10); // time 00:00:00
    local.writeUInt16LE(0x0021, 12); // date 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, body);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(0x031e, 4); // made by: unix, 3.0
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(0x0800, 8);
    head.writeUInt16LE(useDeflate ? 8 : 0, 10);
    head.writeUInt16LE(0, 12);
    head.writeUInt16LE(0x0021, 14);
    head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(body.length, 20);
    head.writeUInt32LE(data.length, 24);
    head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE(((0o100644 << 16) >>> 0), 38);
    head.writeUInt32LE(offset, 42);
    central.push(head, name);
    offset += local.length + name.length + body.length;
  }
  const centralBuffer = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuffer, end]);
}

function buildVsix(folder) {
  const root = path.resolve(folder);
  let stat;
  try { stat = fs.lstatSync(root); } catch { throw new VsixError('VSIX_NO_FOLDER', 'The extension folder does not exist'); }
  if (!stat.isDirectory()) throw new VsixError('VSIX_NO_FOLDER', 'The extension folder is not a folder');
  const pkg = readPackage(root);
  const files = collectFiles(root);
  const entries = [
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes(files), 'utf8') },
    { name: 'extension.vsixmanifest', data: Buffer.from(vsixManifest(pkg, files), 'utf8') },
    ...files.map(file => ({ name: `extension/${file.rel}`, data: fs.readFileSync(file.file) })),
  ];
  return {
    buffer: zip(entries), id: `${pkg.publisher}.${pkg.name}`, name: pkg.name, publisher: pkg.publisher, version: pkg.version,
    fileName: `${pkg.name}-${pkg.version}.vsix`, files: entries.map(entry => entry.name), package: pkg,
  };
}


// An extension from anywhere else than this repository has no runtime code: it only contributes declarations (languages, grammars, themes,
// snippets). Dependencies and `browser` are refused for every extension.
function declarativeProblem(pkg, { allowCode = false } = {}) {
  for (const key of allowCode ? ['browser'] : ['main', 'browser']) if (pkg[key] !== undefined) return `package.json has "${key}": the extension has code; only declarative extensions are supported`;
  if (Array.isArray(pkg.extensionDependencies) && pkg.extensionDependencies.length) return 'package.json has extensionDependencies; only extensions without dependencies are supported';
  if (pkg.dependencies && typeof pkg.dependencies === 'object' && Object.keys(pkg.dependencies).length) return 'package.json has dependencies; only extensions without dependencies are supported';
  return null;
}

module.exports = { buildVsix, readPackage, collectFiles, crc32, declarativeProblem, VsixError };
