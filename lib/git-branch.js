'use strict';
// The branch of a working folder, read from its own git data without running git ("Branch" in docs/design/claude-chat.md): `.git/HEAD`, or, where
// `.git` is a file (a linked worktree or a submodule), the HEAD of the git folder it names. Only those files are read. -> the branch's name, the short
// commit of a detached head, or null (no repository, or it cannot be read).
const fs = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 1024;
const MAX_NAME = 200;

// The start of a regular file (never through a link); null for anything else.
function readSmall(file) {
  let descriptor;
  try {
    if (!fs.lstatSync(file).isFile()) return null;
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const buffer = Buffer.alloc(MAX_BYTES);
    const length = fs.readSync(descriptor, buffer, 0, MAX_BYTES, 0);
    return buffer.toString('utf8', 0, length);
  } catch {
    return null;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function gitFolder(dir) {
  const dot = path.join(dir, '.git');
  let stat;
  try { stat = fs.lstatSync(dot); } catch { return null; }
  if (stat.isDirectory()) return dot;
  const match = /^gitdir:[ \t]*(.+?)\s*$/m.exec(readSmall(dot) || '');
  if (!match) return null;
  const target = path.resolve(dir, match[1]);
  // A linked worktree's and a submodule's git folders lie inside a repository's `.git`.
  return target.split(path.sep).includes('.git') ? target : null;
}

function readBranch(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return null;
  const folder = gitFolder(dir);
  const head = folder && readSmall(path.join(folder, 'HEAD'));
  if (!head) return null;
  const line = head.split('\n')[0].trim();
  const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(line);
  // eslint-disable-next-line no-control-regex
  if (ref) return ref[1].length <= MAX_NAME && !/[\u0000-\u001f\u007f]/.test(ref[1]) ? ref[1] : null;
  return /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(line) ? line.slice(0, 7) : null;
}

module.exports = { readBranch };
