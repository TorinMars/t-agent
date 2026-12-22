'use strict';
// The PATH of a test of the shims (scripts/clipboard-shims): a folder with only the plain tools they and the fake commands need. With /usr/bin
// in PATH, a case without a fake command reaches the real pbcopy, pbpaste, open or osascript of this computer (test/clipboard-isolation.test.js).
const fs = require('node:fs');
const path = require('node:path');

const TOOLS = ['base64', 'cat', 'dash', 'dirname', 'fold', 'head', 'mktemp', 'mv', 'od', 'openssl', 'rm', 'sed', 'tail', 'tr', 'uname', 'wc'];

// Makes `dir` with a link to each tool that this computer has, and returns it.
function shimToolFolder(dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of TOOLS) {
    const real = ['/bin', '/usr/bin'].map(folder => path.join(folder, name)).find(file => fs.existsSync(file));
    if (real) fs.symlinkSync(real, path.join(dir, name));
  }
  return dir;
}

module.exports = { TOOLS, shimToolFolder };
