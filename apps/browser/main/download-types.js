'use strict';
// Which finished downloads "Open" may start. A file of a type that runs code, installs something, changes the system or unpacks to such a thing
// is only shown in the Finder; so is a file without an extension (an executable script has none). Pure, shared with the Downloads page.
// "Downloads" in docs/design/browser-app-data.md.
const NEVER_OPENED = Object.freeze([
  // applications, installers, packages
  'app', 'pkg', 'mpkg', 'exe', 'msi', 'msp', 'apk', 'ipa', 'deb', 'rpm', 'jar', 'dmg', 'iso', 'img', 'cdr', 'sparseimage', 'sparsebundle',
  // scripts and programs
  'command', 'tool', 'sh', 'bash', 'zsh', 'csh', 'tcsh', 'ksh', 'fish', 'scpt', 'scptd', 'applescript', 'workflow', 'action', 'py', 'pyc', 'pyw', 'rb', 'pl', 'php', 'js', 'mjs', 'cjs', 'jse', 'vbs', 'vbe', 'wsf', 'ps1', 'bat', 'cmd', 'com', 'scr', 'hta', 'chm', 'reg', 'lnk', 'jnlp',
  // things macOS loads or acts on
  'terminal', 'term', 'webloc', 'inetloc', 'fileloc', 'url', 'desktop', 'mobileconfig', 'configprofile', 'provisionprofile', 'kext', 'dylib', 'so', 'dll', 'bundle', 'plugin', 'prefpane', 'saver', 'qlgenerator', 'mdimporter', 'osax', 'service', 'wdgt', 'crx', 'xpi', 'shortcut', 'mcworld',
  // documents with macros
  'docm', 'dotm', 'xlsm', 'xltm', 'xlam', 'pptm', 'potm', 'ppam',
  // archives: what is inside is not known
  'zip', 'tar', 'gz', 'tgz', 'bz2', 'tbz', 'tbz2', 'xz', 'txz', 'zst', '7z', 'rar', 'cpio', 'xip', 'sit', 'sitx', 'cab', 'z', 'lz', 'lzma', 'war', 'ear',
]);
const BLOCKED = new Set(NEVER_OPENED);

function mayOpen(filename) {
  const name = String(filename ?? '').replace(/[\s.]+$/, '');
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return false;
  return !BLOCKED.has(name.slice(dot + 1).toLowerCase());
}

module.exports = { NEVER_OPENED, mayOpen };
